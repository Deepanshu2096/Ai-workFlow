"""
api/routes.py

GET  /workflows           — list saved workflows
GET  /workflows/{id}      — get one saved workflow
POST /workflows           — create saved workflow
PUT  /workflows/{id}      — update saved workflow
DELETE /workflows/{id}    — delete saved workflow
POST /workflows/validate  — lint a workflow DSL without running it
POST /workflows/run       — compile and execute a workflow synchronously
POST /workflows/run/batch — run a workflow over a list of records
"""

from __future__ import annotations

import logging
import time
from datetime import datetime
from typing import Any, Dict, List, Optional
from uuid import UUID, uuid4

from fastapi import APIRouter, BackgroundTasks, Header, HTTPException, Request
from pydantic import BaseModel, Field, model_validator

from app.compiler.compiler import (
    compile_workflow,
    make_initial_state,
    validate_workflow,
)
from app.runtime.runs import (
    compile_for_thread,
    get_workflow as _get_run_workflow,
    get_checkpointer,
    pop_waiting,
    register_waiting,
)
from app.runtime.workflow_resume import WorkflowResumeError, resume_waiting_workflow
from app.db.supabase import get_supabase
from app.logging_context import clear_all_context, set_workflow_context
from app.nodes.validator import WorkflowValidationError
from app.schemas import WorkflowDefinition
from app.openai_batch_catalog import (
    create_catalog_batch_job,
    get_batch_job,
    is_catalog_batch_workflow,
    run_catalog_openai_batch,
    use_openai_batch_catalog_enabled,
)

from app.eval.store import (
    aggregate_llm_usage_for_run,
    create_run_row,
    finish_run_row,
)

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/workflows", tags=["workflows"])


# ---------------------------------------------------------------------------
# Request / Response models
# ---------------------------------------------------------------------------

class ViewState(BaseModel):
    """React Flow nodes and edges for restoring canvas layout."""
    nodes: List[Dict[str, Any]] = Field(default_factory=list)
    edges: List[Dict[str, Any]] = Field(default_factory=list)


class CreateWorkflowRequest(BaseModel):
    name: str
    definition: WorkflowDefinition
    view_state: Optional[ViewState] = None


class UpdateWorkflowRequest(BaseModel):
    name: Optional[str] = None
    definition: Optional[WorkflowDefinition] = None
    view_state: Optional[ViewState] = None


class WorkflowListItem(BaseModel):
    id: str
    name: str
    created_at: str
    updated_at: str


class WorkflowDetail(BaseModel):
    id: str
    name: str
    definition: WorkflowDefinition
    view_state: Optional[Dict[str, Any]] = None
    created_at: str
    updated_at: str


class RunRequest(BaseModel):
    """
    POST body for /workflows/run. Provide either workflow_id (saved in Supabase) or workflow (inline DSL).
    """
    workflow_id: Optional[UUID] = Field(
        default=None,
        description="UUID of a workflow saved in Supabase. When set, the stored definition is used and 'workflow' must be omitted.",
    )
    workflow: Optional[WorkflowDefinition] = Field(
        default=None,
        description="Inline workflow DSL. Use when not running by workflow_id.",
    )
    input: Dict[str, Any] = Field(
        default_factory=dict,
        description="Initial payload. Injected into state['data']; the input node and downstream nodes can read these keys (e.g. {\"p_id\": \"1\"}).",
    )
    workflow_patch: Optional[Dict[str, Any]] = Field(
        default=None,
        description=(
            "Optional workflow config overrides applied at run-time. "
            "Shape: { node_config_by_id: { <node_id>: { ...config_overrides } } }"
        ),
    )

    @model_validator(mode="after")
    def require_workflow_or_id(self):
        if (self.workflow_id is None) == (self.workflow is None):
            raise ValueError("Provide exactly one of 'workflow_id' (saved workflow UUID) or 'workflow' (inline DSL).")
        return self


class BatchRunRequest(BaseModel):
    """Provide either workflow_id (saved in Supabase) or workflow (inline DSL)."""
    workflow_id: Optional[UUID] = Field(default=None, description="UUID of a saved workflow.")
    workflow: Optional[WorkflowDefinition] = Field(default=None, description="Inline workflow DSL.")
    records: List[Dict[str, Any]] = Field(description="One initial state per record.")
    workflow_patch: Optional[Dict[str, Any]] = Field(
        default=None,
        description=(
            "Optional workflow config overrides applied at run-time. "
            "Shape: { node_config_by_id: { <node_id>: { ...config_overrides } } }"
        ),
    )

    @model_validator(mode="after")
    def require_workflow_or_id(self):
        if (self.workflow_id is None) == (self.workflow is None):
            raise ValueError("Provide exactly one of 'workflow_id' or 'workflow'.")
        return self


class ValidateResponse(BaseModel):
    valid:  bool
    errors: List[str] = []


class RunResponse(BaseModel):
    run_id: str
    data:   Dict[str, Any]
    meta:   Dict[str, Any]
    logs:   Dict[str, Any]
    error:  str | None = None


class BatchJobSubmitted(BaseModel):
    job_id: str
    status: str = "queued"


class BatchJobStatus(BaseModel):
    job_id: str
    status: str
    phase: int | None = None
    total_rows: int | None = None
    results: List[RunResponse] | None = None
    error: str | None = None


class WorkflowCallbackRequest(BaseModel):
    wait_key: str
    payload: Dict[str, Any] = Field(default_factory=dict)


# ---------------------------------------------------------------------------
# Request models — poller webhook
# ---------------------------------------------------------------------------


class PollerReadyProject(BaseModel):
    project_id: str
    annotated_count: int


class PollerReadyPayload(BaseModel):
    request_id: str
    projects_checked: int
    ready_projects: List[PollerReadyProject] = Field(default_factory=list)


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _get_workflow_definition(workflow_id: UUID) -> WorkflowDefinition:
    """Load a saved workflow definition from Supabase by uuid. Raises HTTP 404 if not found."""
    import time

    last_exc: Exception | None = None
    supabase = get_supabase()
    for attempt in range(1, 4):
        try:
            r = supabase.table("workflows").select("definition").eq("id", str(workflow_id)).execute()
            if not r.data or len(r.data) == 0:
                raise HTTPException(status_code=404, detail="Workflow not found")
            return WorkflowDefinition.model_validate(r.data[0]["definition"])
        except HTTPException:
            raise
        except Exception as exc:
            last_exc = exc
            logger.warning(
                "Failed to load workflow by id (attempt %s/3): %s",
                attempt,
                exc,
            )
            if attempt < 3:
                time.sleep(1.5 * attempt)
    logger.exception("Failed to load workflow by id after retries")
    raise HTTPException(status_code=500, detail=str(last_exc))


def _resolve_workflow(req: "RunRequest | BatchRunRequest") -> WorkflowDefinition:
    """Resolve workflow from either workflow_id (Supabase) or inline workflow."""
    if req.workflow_id is not None:
        return _get_workflow_definition(req.workflow_id)
    assert req.workflow is not None
    return req.workflow


def _deep_merge_dict(base: Dict[str, Any], patch: Dict[str, Any]) -> Dict[str, Any]:
    """
    Merge patch into base recursively for dict values.
    Lists/scalars overwrite. Returns a new dict.
    """
    out: Dict[str, Any] = dict(base or {})
    for k, v in (patch or {}).items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = _deep_merge_dict(out.get(k) or {}, v)  # type: ignore[arg-type]
        else:
            out[k] = v
    return out


def _apply_workflow_patch(workflow: WorkflowDefinition, workflow_patch: Dict[str, Any] | None) -> WorkflowDefinition:
    """
    Apply run-time config overrides to nodes by id.
    Patch shape: { node_config_by_id: { <node_id>: { ... } } }
    """
    if not workflow_patch:
        return workflow

    node_cfg = workflow_patch.get("node_config_by_id")
    if node_cfg is None:
        return workflow
    if not isinstance(node_cfg, dict):
        raise HTTPException(status_code=422, detail="workflow_patch.node_config_by_id must be an object")

    by_id = {str(n.id): n for n in (workflow.nodes or [])}
    unknown: List[str] = []

    for node_id, cfg_patch in node_cfg.items():
        nid = str(node_id)
        node = by_id.get(nid)
        if node is None:
            unknown.append(nid)
            continue
        if not isinstance(cfg_patch, dict):
            raise HTTPException(status_code=422, detail=f"workflow_patch.node_config_by_id.{nid} must be an object")
        base_cfg = node.config or {}
        if not isinstance(base_cfg, dict):
            base_cfg = {}
        node.config = _deep_merge_dict(base_cfg, cfg_patch)

    if unknown:
        raise HTTPException(status_code=422, detail={"unknown_node_ids": unknown})
    return workflow


# ---------------------------------------------------------------------------
# Routes — persisted workflows (CRUD)
# ---------------------------------------------------------------------------

def _ts_str(v: Any) -> str:
    """Normalize timestamp to ISO string for JSON response."""
    if v is None:
        return ""
    if isinstance(v, datetime):
        return v.isoformat()
    return str(v)

def _looks_like_data_url_image(s: str) -> bool:
    t = (s or "").strip()
    return t.lower().startswith("data:image/")


def _looks_like_http_url(s: str) -> bool:
    t = (s or "").strip().lower()
    return t.startswith("http://") or t.startswith("https://")


def _image_value_metadata(value: Any) -> dict[str, Any] | None:
    """
    Summarize a likely-image payload so eval logging doesn't persist large blobs.
    - If it's a data URL, we capture mime and base64 length (rough size proxy).
    - If it's an http(s) URL, we capture host/path hints without the full blob.
    """
    if not isinstance(value, str):
        return None
    s = value.strip()
    if not s:
        return None

    if _looks_like_data_url_image(s):
        header, _, rest = s.partition(",")
        mime = None
        try:
            # data:image/png;base64,...
            mime_part = header.split(";", 1)[0]
            if ":" in mime_part:
                mime = mime_part.split(":", 1)[1]
        except Exception:
            mime = None
        b64_len = len(rest.strip())
        # rough bytes estimate: 3/4 of base64 chars (ignores padding/whitespace)
        approx_bytes = int(b64_len * 0.75)
        return {
            "_type": "image_data_url",
            "mime": mime,
            "data_url_header": header[:64],
            "base64_chars": b64_len,
            "approx_bytes": approx_bytes,
        }

    if _looks_like_http_url(s):
        try:
            from urllib.parse import urlparse

            u = urlparse(s)
            return {
                "_type": "image_url",
                "scheme": u.scheme,
                "host": u.netloc,
                "path_tail": (u.path or "").split("/")[-1],
                "url_chars": len(s),
            }
        except Exception:
            return {"_type": "image_url", "url_chars": len(s)}

    # Heuristic: large strings are likely raw base64 blobs (frontend sometimes sends base64 without prefix)
    if len(s) > 2000:
        return {
            "_type": "image_base64_like",
            "chars": len(s),
            "approx_bytes": int(len(s) * 0.75),
        }
    return None


def _sanitize_for_eval_input(obj: Any, *, _max_depth: int = 6) -> Any:
    """
    Sanitize input payload before writing to eval tables:
    - Replace likely image blobs with small metadata dicts.
    - Recurse through dicts/lists to catch nested images.
    """
    if _max_depth <= 0:
        return "[TRUNCATED]"

    if isinstance(obj, dict):
        out: dict[str, Any] = {}
        for k, v in obj.items():
            md = _image_value_metadata(v)
            if md is not None:
                out[str(k)] = md
            else:
                out[str(k)] = _sanitize_for_eval_input(v, _max_depth=_max_depth - 1)
        return out

    if isinstance(obj, list):
        return [_sanitize_for_eval_input(v, _max_depth=_max_depth - 1) for v in obj]

    md = _image_value_metadata(obj)
    if md is not None:
        return md
    return obj



@router.get("", response_model=List[WorkflowListItem])
def list_workflows():
    """List all saved workflows (id, name, created_at, updated_at only)."""
    try:
        supabase = get_supabase()
        r = supabase.table("workflows").select("id, name, created_at, updated_at").order("updated_at", desc=True).execute()
    except RuntimeError as exc:
        logger.exception("Supabase not configured")
        raise HTTPException(status_code=503, detail=str(exc))
    except Exception as exc:
        msg = str(exc).lower()
        if "does not exist" in msg or "relation" in msg or "workflows" in msg:
            raise HTTPException(
                status_code=503,
                detail="Workflows table not found. Run supabase/workflows_table.sql in the Supabase SQL Editor.",
            )
        logger.exception("List workflows failed")
        raise HTTPException(status_code=500, detail=str(exc))
    rows = r.data if r.data is not None else []
    return [
        WorkflowListItem(
            id=str(row["id"]),
            name=str(row.get("name", "")),
            created_at=_ts_str(row.get("created_at")),
            updated_at=_ts_str(row.get("updated_at")),
        )
        for row in rows
    ]


@router.get("/{id}", response_model=WorkflowDetail)
def get_workflow(id: UUID):
    """Get one saved workflow by uuid."""
    try:
        supabase = get_supabase()
        r = supabase.table("workflows").select("*").eq("id", str(id)).execute()
    except Exception as exc:
        logger.exception("Get workflow failed")
        raise HTTPException(status_code=500, detail=str(exc))
    if not r.data or len(r.data) == 0:
        raise HTTPException(status_code=404, detail="Workflow not found")
    row = r.data[0]
    return WorkflowDetail(
        id=str(row["id"]),
        name=row["name"],
        definition=WorkflowDefinition.model_validate(row["definition"]),
        view_state=row.get("view_state"),
        created_at=row["created_at"],
        updated_at=row["updated_at"],
    )


@router.post("", response_model=WorkflowDetail, status_code=201)
def create_workflow(req: CreateWorkflowRequest):
    """Create a new saved workflow."""
    try:
        supabase = get_supabase()
        payload = {
            "name": req.name,
            "definition": req.definition.model_dump(),
            "view_state": req.view_state.model_dump() if req.view_state else None,
        }
        r = supabase.table("workflows").insert(payload).execute()
    except Exception as exc:
        logger.exception("Create workflow failed")
        raise HTTPException(status_code=500, detail=str(exc))
    if not r.data or len(r.data) == 0:
        raise HTTPException(status_code=500, detail="Insert did not return row")
    row = r.data[0]
    return WorkflowDetail(
        id=str(row["id"]),
        name=row["name"],
        definition=req.definition,
        view_state=row.get("view_state"),
        created_at=row["created_at"],
        updated_at=row["updated_at"],
    )


@router.put("/{id}", response_model=WorkflowDetail)
def update_workflow(id: UUID, req: UpdateWorkflowRequest):
    """Update an existing saved workflow."""
    try:
        supabase = get_supabase()
        payload = {}
        if req.name is not None:
            payload["name"] = req.name
        if req.definition is not None:
            payload["definition"] = req.definition.model_dump()
        if req.view_state is not None:
            payload["view_state"] = req.view_state.model_dump()
        if not payload:
            # Just fetch and return current
            r = supabase.table("workflows").select("*").eq("id", str(id)).execute()
            if not r.data or len(r.data) == 0:
                raise HTTPException(status_code=404, detail="Workflow not found")
            row = r.data[0]
            return WorkflowDetail(
                id=str(row["id"]),
                name=row["name"],
                definition=WorkflowDefinition.model_validate(row["definition"]),
                view_state=row.get("view_state"),
                created_at=row["created_at"],
                updated_at=row["updated_at"],
            )
        r = supabase.table("workflows").update(payload).eq("id", str(id)).execute()
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("Update workflow failed")
        raise HTTPException(status_code=500, detail=str(exc))
    if not r.data or len(r.data) == 0:
        raise HTTPException(status_code=404, detail="Workflow not found")
    row = r.data[0]
    return WorkflowDetail(
        id=str(row["id"]),
        name=row["name"],
        definition=WorkflowDefinition.model_validate(row["definition"]),
        view_state=row.get("view_state"),
        created_at=row["created_at"],
        updated_at=row["updated_at"],
    )


@router.delete("/{id}", status_code=204)
def delete_workflow(id: UUID):
    """Delete a saved workflow."""
    try:
        supabase = get_supabase()
        r = supabase.table("workflows").delete().eq("id", str(id)).execute()
    except Exception as exc:
        logger.exception("Delete workflow failed")
        raise HTTPException(status_code=500, detail=str(exc))
    if r.data is not None and len(r.data) == 0:
        raise HTTPException(status_code=404, detail="Workflow not found")
    return None


# ---------------------------------------------------------------------------
# Routes — validate / run
# ---------------------------------------------------------------------------

@router.post("/validate", response_model=ValidateResponse)
def validate(workflow: WorkflowDefinition):
    """
    Lint a workflow DSL without compiling or running it.
    Returns a list of validation errors (empty = valid).
    """
    try:
        validate_workflow(workflow)
        return ValidateResponse(valid=True)
    except WorkflowValidationError as exc:
        return ValidateResponse(valid=False, errors=exc.errors)


@router.post("/run", response_model=RunResponse)
def run(req: RunRequest):
    """
    Compile and execute a workflow synchronously.

    Request body (either form):
    - By saved workflow: { "workflow_id": "<uuid>", "input": { ... } }
    - Inline DSL:        { "workflow": WorkflowDefinition, "input": { ... } }

    Provide exactly one of workflow_id or workflow. The input object is set as
    state["data"] so the input node and every downstream node can read it
    (e.g. {"p_id": "1", "text": "hello"}).

    Returns the final state (data, meta, logs, error).
    """
    workflow = _resolve_workflow(req)
    workflow = _apply_workflow_patch(workflow, req.workflow_patch)
    run_id = str(uuid4())
    request_id = run_id

    set_workflow_context(request_id=request_id, run_id=run_id, workflow_id=workflow.id)
    start = time.perf_counter()
    logger.info(
        "workflow_run_start entry_node=%s input_keys=%s",
        workflow.entry_node,
        sorted(list((req.input or {}).keys())),
    )

    try:
        create_run_row(
            run_id=run_id,
            kind="workflow",
            workflow_id=workflow.id,
            workflow_uuid=str(req.workflow_id) if req.workflow_id else None,
            agent_id=None,
            status="running",
            request_id=request_id,
            env=None,
            # Store only metadata for large image-like inputs to avoid OOM and bloated eval rows.
            input_payload=_sanitize_for_eval_input(req.input or {}),
        )
    except Exception:
        pass

    try:
        try:
            # Memory optimization: only enable the in-memory checkpointer when a workflow
            # can actually interrupt (wait_for_webhook). Otherwise we avoid holding large
            # intermediate states (e.g. base64 images) in the checkpointer.
            requires_checkpoint = any(
                (n.type in ("wait_for_webhook", "voice_call")) for n in (workflow.nodes or [])
            )
            graph = compile_for_thread(run_id, workflow) if requires_checkpoint else compile_workflow(workflow)
        except WorkflowValidationError as exc:
            raise HTTPException(status_code=422, detail=str(exc))
            # logger.info(f"Validation error: {exc.errors}")
        except Exception as exc:
            logger.exception("Compilation error")
            raise HTTPException(status_code=500, detail=str(exc))

        initial_state = make_initial_state(req.input)
        # Ensure run_id is available in state.meta for debugging/correlation.
        initial_state["meta"] = {"run_id": run_id, "workflow_id": workflow.id}

        try:
            result = graph.invoke(
                initial_state,
                {
                    "recursion_limit": 50,
                    "configurable": {"thread_id": run_id},
                },
            )
        except Exception as exc:
            logger.exception("Execution error")
            raise HTTPException(status_code=500, detail=f"Execution failed: {exc}")

        # If the run hit an interrupt (e.g. wait_for_webhook), return a waiting response.
        interrupts = result.get("__interrupt__") or []
        if interrupts:
            # We only support a single interrupt at a time in this engine.
            first = interrupts[0]
            interrupt_value = getattr(first, "value", None) or {}
            if not isinstance(interrupt_value, dict):
                interrupt_value = {"value": interrupt_value}

            wait_key = str(interrupt_value.get("wait_key", "")).strip()
            if not wait_key:
                raise HTTPException(status_code=500, detail="Workflow interrupted without a wait_key.")

            register_waiting(
                wait_key=wait_key,
                thread_id=run_id,
                workflow=workflow,
                node_id=str(interrupt_value.get("node_id", "")),
                output_key=str(interrupt_value.get("output_key", "")),
                timeout_seconds=interrupt_value.get("timeout_seconds"),
            )

            meta = result.get("meta", {}) or {}
            meta.update(
                {
                    "status": "waiting",
                    "wait_key": wait_key,
                    "resume_via": "/workflows/callback",
                }
            )
            if interrupt_value.get("voice_session"):
                meta["voice_session"] = interrupt_value["voice_session"]
            elapsed_ms = int((time.perf_counter() - start) * 1000)
            try:
                token_totals, cost_usd = aggregate_llm_usage_for_run(run_id=run_id)
                finish_run_row(
                    run_id=run_id,
                    status="waiting",
                    duration_ms=elapsed_ms,
                    error=result.get("error"),
                    output_summary={"meta": meta},
                    token_totals=token_totals,
                    cost_usd=cost_usd,
                )
            except Exception:
                pass
            output_only = (meta or {}).get("output") or {}
            if not isinstance(output_only, dict):
                output_only = {"value": output_only}
            return RunResponse(
                run_id=run_id,
                data=output_only,
                meta=meta,
                logs=result.get("logs", {}),
                error=result.get("error"),
            )

        elapsed_ms = int((time.perf_counter() - start) * 1000)
        try:
            token_totals, cost_usd = aggregate_llm_usage_for_run(run_id=run_id)
            finish_run_row(
                run_id=run_id,
                status="failed" if result.get("error") else "succeeded",
                duration_ms=elapsed_ms,
                error=result.get("error"),
                output_summary={"meta": result.get("meta", {}), "output": (result.get("meta", {}) or {}).get("output")},
                token_totals=token_totals,
                cost_usd=cost_usd,
            )
        except Exception:
            pass

        meta_out = result.get("meta", {}) or {}
        output_only = meta_out.get("output") or {}
        if not isinstance(output_only, dict):
            output_only = {"value": output_only}
        return RunResponse(
            run_id=run_id,
            data=output_only,
            meta=meta_out,
            logs=result.get("logs", {}),
            error=result.get("error"),
        )
    finally:
        elapsed_ms = int((time.perf_counter() - start) * 1000)
        logger.info("workflow_run_end duration_ms=%d", elapsed_ms)
        clear_all_context()


@router.post("/callback", response_model=RunResponse)
def workflow_callback(
    req: WorkflowCallbackRequest,
    request: Request,
    x_webhook_secret: str | None = Header(default=None, alias="X-Webhook-Secret"),
):
    """
    Resume a workflow paused by a wait_for_webhook or voice_call interrupt.

    This is intentionally lightweight and in-memory (dev). For production:
    - persist waiting runs + checkpoints durably
    - validate signatures / replay protection
    """
    import os

    expected = (os.getenv("WORKFLOW_CALLBACK_SECRET") or "").strip()
    if expected and (not x_webhook_secret or x_webhook_secret != expected):
        raise HTTPException(status_code=401, detail="Invalid webhook secret.")

    try:
        result = resume_waiting_workflow(
            wait_key=req.wait_key,
            payload=req.payload or {},
            request_id=(req.wait_key or "").strip(),
        )
    except WorkflowResumeError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc

    return RunResponse(**result)


@router.get("/run/batch/{job_id}", response_model=BatchJobStatus)
def get_batch_job_status(job_id: str):
    """Poll status for catalog OpenAI Batch jobs started via POST /run/batch."""
    job = get_batch_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Batch job not found")
    raw_results = job.get("results")
    results: List[RunResponse] | None = None
    if raw_results is not None:
        results = [RunResponse(**r) for r in raw_results]
    return BatchJobStatus(
        job_id=job_id,
        status=job.get("status", "unknown"),
        phase=job.get("phase"),
        total_rows=job.get("total_rows"),
        results=results,
        error=job.get("error"),
    )


@router.post("/run/batch")
def run_batch(req: BatchRunRequest, background_tasks: BackgroundTasks):
    """
    Compile once, run over multiple records. Provide workflow_id (saved) or workflow (inline).
    Each record gets its own isolated initial state. Errors per-record are captured.

    For workflow_optimized_catalog with USE_OPENAI_BATCH_CATALOG enabled, returns
    { job_id, status } and runs via OpenAI Batch API (poll GET /run/batch/{job_id}).
    All other workflows return List[RunResponse] synchronously (unchanged).
    """
    workflow = _resolve_workflow(req)
    workflow = _apply_workflow_patch(workflow, req.workflow_patch)

    if is_catalog_batch_workflow(workflow) and use_openai_batch_catalog_enabled():
        job_id = str(uuid4())
        create_catalog_batch_job(job_id, len(req.records))
        background_tasks.add_task(run_catalog_openai_batch, job_id, workflow, req.records)
        logger.info(
            "catalog_batch_queued job_id=%s records=%d",
            job_id,
            len(req.records),
        )
        return BatchJobSubmitted(job_id=job_id, status="queued")

    batch_run_id = str(uuid4())
    request_id = batch_run_id

    set_workflow_context(request_id=request_id, run_id=batch_run_id, workflow_id=workflow.id)
    start = time.perf_counter()
    logger.info(
        "workflow_batch_start entry_node=%s records=%d",
        workflow.entry_node,
        len(req.records),
    )

    try:
        create_run_row(
            run_id=batch_run_id,
            kind="workflow",
            workflow_id=workflow.id,
            workflow_uuid=str(req.workflow_id) if req.workflow_id else None,
            agent_id=None,
            status="running",
            request_id=request_id,
            env=None,
            input_payload={"records": len(req.records)},
        )
    except Exception:
        pass

    try:
        try:
            graph = compile_workflow(workflow)
        except WorkflowValidationError as exc:
            raise HTTPException(status_code=422, detail=str(exc))
        except Exception as exc:
            raise HTTPException(status_code=500, detail=str(exc))

        results: List[RunResponse] = []

        for i, record in enumerate(req.records):
            record_run_id = f"{batch_run_id}__record_{i}"
            set_workflow_context(run_id=record_run_id)
            logger.info("workflow_record_start record_index=%d input_keys=%s", i, sorted(list((record or {}).keys())))

            rec_start = time.perf_counter()
            initial_state = make_initial_state(record)
            initial_state["meta"] = {"run_id": record_run_id, "workflow_id": workflow.id}
            try:
                create_run_row(
                    run_id=record_run_id,
                    kind="batch_record",
                    workflow_id=workflow.id,
                    workflow_uuid=str(req.workflow_id) if req.workflow_id else None,
                    agent_id=None,
                    status="running",
                    request_id=request_id,
                    env=None,
                    # Avoid storing base64 images in eval tables for batch records.
                    input_payload=_sanitize_for_eval_input(record or {}),
                )
            except Exception:
                pass
            try:
                result = graph.invoke(initial_state, {"recursion_limit": 50})
                meta_out = result.get("meta", {}) or {}
                output_only = meta_out.get("output") or {}
                if not isinstance(output_only, dict):
                    output_only = {"value": output_only}
                results.append(
                    RunResponse(
                        run_id=record_run_id,
                        data=output_only,
                        meta=meta_out,
                        logs=result.get("logs", {}),
                        error=result.get("error"),
                    )
                )
            except Exception as exc:
                logger.warning("workflow_record_error record_index=%d err=%s", i, exc)
                results.append(
                    RunResponse(
                        run_id=record_run_id,
                        data=record,
                        meta={},
                        logs={},
                        error=str(exc),
                    )
                )
            finally:
                rec_elapsed_ms = int((time.perf_counter() - rec_start) * 1000)
                logger.info("workflow_record_end record_index=%d duration_ms=%d", i, rec_elapsed_ms)
                try:
                    token_totals, cost_usd = aggregate_llm_usage_for_run(run_id=record_run_id)
                    finish_run_row(
                        run_id=record_run_id,
                        status="failed" if results[-1].error else "succeeded",
                        duration_ms=rec_elapsed_ms,
                        error=results[-1].error,
                        output_summary={"meta": results[-1].meta},
                        token_totals=token_totals,
                        cost_usd=cost_usd,
                    )
                except Exception:
                    pass

        return results
    finally:
        elapsed_ms = int((time.perf_counter() - start) * 1000)
        logger.info("workflow_batch_end duration_ms=%d", elapsed_ms)
        try:
            token_totals, cost_usd = aggregate_llm_usage_for_run(run_id=batch_run_id)
            finish_run_row(
                run_id=batch_run_id,
                status="succeeded",
                duration_ms=elapsed_ms,
                error=None,
                output_summary={"records": len(req.records)},
                token_totals=token_totals,
                cost_usd=cost_usd,
            )
        except Exception:
            pass
        clear_all_context()


@router.post("/webhooks/poller-ready")
def poller_ready(
    payload: PollerReadyPayload,
    request: Request,
    x_webhook_secret: str | None = Header(default=None, alias="X-Webhook-Secret"),
):
    """
    Lightweight poller webhook endpoint primarily for tracing.

    If you want to enforce auth, set POLLER_WEBHOOK_SECRET and the caller must
    send it in X-Webhook-Secret. If unset, we accept the call (dev-friendly).
    """
    import os

    expected = (os.getenv("POLLER_WEBHOOK_SECRET") or "").strip()
    if expected and (not x_webhook_secret or x_webhook_secret != expected):
        raise HTTPException(status_code=401, detail="Invalid webhook secret.")

    # Correlate with the poller request_id.
    set_workflow_context(
        request_id=payload.request_id,
        run_id=payload.request_id,
        workflow_id=os.getenv("POLLER_WORKFLOW_ID") or "-",
    )
    logger.info(
        "poller_webhook_received client=%s projects_checked=%d ready=%d",
        request.client.host if request.client else "-",
        payload.projects_checked,
        len(payload.ready_projects),
    )
    clear_all_context()
    return {"status": "ok"}
