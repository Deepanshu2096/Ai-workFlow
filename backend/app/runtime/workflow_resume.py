"""
Shared workflow resume logic for wait_for_webhook and voice_call interrupts.
"""

from __future__ import annotations

import logging
import time
from typing import Any, Dict, Optional

from langgraph.types import Command

from app.eval.store import aggregate_llm_usage_for_run, finish_run_row
from app.logging_context import clear_all_context, set_workflow_context
from app.runtime.runs import compile_for_thread, get_workflow as _get_run_workflow, pop_waiting

logger = logging.getLogger(__name__)


class WorkflowResumeError(Exception):
    def __init__(self, status_code: int, detail: str):
        self.status_code = status_code
        self.detail = detail
        super().__init__(detail)


def resume_waiting_workflow(
    *,
    wait_key: str,
    payload: Dict[str, Any],
    request_id: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Resume a paused workflow and finish the workflow eval run row.
    Returns a dict compatible with RunResponse fields.
    """
    wait_key = (wait_key or "").strip()
    if not wait_key:
        raise WorkflowResumeError(422, "wait_key is required.")

    waiting = pop_waiting(wait_key)
    if waiting is None:
        raise WorkflowResumeError(404, "No waiting run found for wait_key.")

    if waiting.timeout_seconds is not None:
        now_ms = int(time.time() * 1000)
        age_ms = now_ms - waiting.created_at_ms
        if age_ms > int(waiting.timeout_seconds) * 1000:
            raise WorkflowResumeError(410, "Waiting run expired (timeout).")

    run_id = waiting.thread_id
    workflow = _get_run_workflow(run_id) or waiting.workflow
    graph = compile_for_thread(run_id, workflow)

    set_workflow_context(
        request_id=request_id or wait_key,
        run_id=run_id,
        workflow_id=workflow.id,
    )
    start = time.perf_counter()
    try:
        result = graph.invoke(
            Command(resume=payload),
            {"configurable": {"thread_id": run_id}, "recursion_limit": 50},
        )
    except Exception as exc:
        logger.exception("Callback resume failed")
        raise WorkflowResumeError(500, f"Resume failed: {exc}") from exc
    finally:
        clear_all_context()

    elapsed_ms = int((time.perf_counter() - start) * 1000)
    try:
        token_totals, cost_usd = aggregate_llm_usage_for_run(run_id=run_id)
        finish_run_row(
            run_id=run_id,
            status="failed" if result.get("error") else "succeeded",
            duration_ms=elapsed_ms,
            error=result.get("error"),
            output_summary={
                "meta": result.get("meta", {}),
                "output": (result.get("meta", {}) or {}).get("output"),
            },
            token_totals=token_totals,
            cost_usd=cost_usd,
        )
    except Exception:
        logger.exception("finish_run_row failed after workflow resume")

    meta_out = result.get("meta", {}) or {}
    output_only = meta_out.get("output") or {}
    if not isinstance(output_only, dict):
        output_only = {"value": output_only}

    return {
        "run_id": run_id,
        "data": output_only,
        "meta": meta_out,
        "logs": result.get("logs", {}),
        "error": result.get("error"),
    }
