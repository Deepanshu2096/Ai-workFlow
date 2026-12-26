"""
logging_context.py

Lightweight context propagation for workflow tracing.

We avoid OpenTelemetry for now and instead use stdlib logging +
contextvars to inject correlation fields into every log line.
"""

from __future__ import annotations

from contextvars import ContextVar


request_id_var: ContextVar[str] = ContextVar("request_id", default="-")
run_id_var: ContextVar[str] = ContextVar("run_id", default="-")
workflow_id_var: ContextVar[str] = ContextVar("workflow_id", default="-")
node_id_var: ContextVar[str] = ContextVar("node_id", default="-")
node_type_var: ContextVar[str] = ContextVar("node_type", default="-")


def set_workflow_context(
    *,
    request_id: str | None = None,
    run_id: str | None = None,
    workflow_id: str | None = None,
) -> None:
    if request_id is not None:
        request_id_var.set(request_id)
    if run_id is not None:
        run_id_var.set(run_id)
    if workflow_id is not None:
        workflow_id_var.set(workflow_id)


def set_node_context(*, node_id: str | None = None, node_type: str | None = None) -> None:
    if node_id is not None:
        node_id_var.set(node_id)
    if node_type is not None:
        node_type_var.set(node_type)


def clear_node_context() -> None:
    node_id_var.set("-")
    node_type_var.set("-")


def clear_all_context() -> None:
    request_id_var.set("-")
    run_id_var.set("-")
    workflow_id_var.set("-")
    clear_node_context()

