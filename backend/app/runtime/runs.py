from __future__ import annotations

import time
from dataclasses import dataclass
from typing import Any, Dict, Optional

from langgraph.checkpoint.memory import MemorySaver

from app.compiler.compiler import compile_workflow
from app.schemas import WorkflowDefinition


@dataclass
class WaitingRun:
    workflow: WorkflowDefinition
    wait_key: str
    thread_id: str
    node_id: str
    output_key: str
    created_at_ms: int
    timeout_seconds: Optional[int] = None


# NOTE: in-memory only. Replace with durable persistence in production.
_checkpointer = MemorySaver()
_waiting_by_wait_key: Dict[str, WaitingRun] = {}
_workflow_by_thread_id: Dict[str, WorkflowDefinition] = {}
_last_touch_ms_by_wait_key: Dict[str, int] = {}


def get_checkpointer():
    return _checkpointer


def remember_workflow(thread_id: str, workflow: WorkflowDefinition) -> None:
    _workflow_by_thread_id[thread_id] = workflow


def get_workflow(thread_id: str) -> WorkflowDefinition | None:
    return _workflow_by_thread_id.get(thread_id)


def register_waiting(
    *,
    wait_key: str,
    thread_id: str,
    workflow: WorkflowDefinition,
    node_id: str,
    output_key: str,
    timeout_seconds: Optional[int],
) -> None:
    remember_workflow(thread_id, workflow)
    _waiting_by_wait_key[wait_key] = WaitingRun(
        workflow=workflow,
        wait_key=wait_key,
        thread_id=thread_id,
        node_id=node_id,
        output_key=output_key,
        created_at_ms=int(time.time() * 1000),
        timeout_seconds=timeout_seconds,
    )
    _last_touch_ms_by_wait_key[wait_key] = int(time.time() * 1000)


def pop_waiting(wait_key: str) -> WaitingRun | None:
    _last_touch_ms_by_wait_key.pop(wait_key, None)
    return _waiting_by_wait_key.pop(wait_key, None)


def touch_waiting(wait_key: str) -> None:
    if wait_key in _waiting_by_wait_key:
        _last_touch_ms_by_wait_key[wait_key] = int(time.time() * 1000)


def compile_for_thread(thread_id: str, workflow: WorkflowDefinition):
    remember_workflow(thread_id, workflow)
    return compile_workflow(workflow, checkpointer=_checkpointer)

