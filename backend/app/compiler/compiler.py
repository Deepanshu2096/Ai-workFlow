"""
compiler/compiler.py

Converts a validated WorkflowDefinition into a compiled LangGraph CompiledGraph.

Usage:
    workflow = WorkflowDefinition(**json_payload)
    validate_workflow(workflow)
    graph = compile_workflow(workflow)
    result = graph.invoke(initial_state)
"""

from __future__ import annotations

import logging
import time
from typing import Any, Dict

from langgraph.graph import END, StateGraph

from app.nodes.validator import validate_workflow
from app.nodes import NODE_REGISTRY
from app.logging_context import clear_node_context, set_node_context
from app.schemas import WorkflowDefinition, WorkflowState
from app.eval.store import insert_event, insert_log_event

logger = logging.getLogger(__name__)


def _safe_state_keys(state: WorkflowState) -> list[str]:
    try:
        data = state.get("data", {}) or {}
        if isinstance(data, dict):
            return sorted([str(k) for k in data.keys()])
    except Exception:
        pass
    return []


def _wrap_node(node_id: str, node_type: str, label: str | None, fn):
    def wrapped(state: WorkflowState):
        set_node_context(node_id=node_id, node_type=node_type)
        start = time.perf_counter()
        logger.info("node_start data_keys=%s", _safe_state_keys(state))
        run_id = None
        out: Any = None
        raised: Exception | None = None
        try:
            meta = state.get("meta", {}) or {}
            run_id = meta.get("run_id")
        except Exception:
            run_id = None
        if run_id:
            try:
                insert_event(
                    run_id=str(run_id),
                    event_type="node_start",
                    node_id=node_id,
                    node_type=node_type,
                    payload={"label": label, "data_keys": _safe_state_keys(state)},
                )
            except Exception:
                pass
            try:
                insert_log_event(
                    run_id=str(run_id),
                    level="info",
                    message=f"node_start data_keys={_safe_state_keys(state)}",
                    node_id=node_id,
                    node_type=node_type,
                )
            except Exception:
                pass
        try:
            out = fn(state)
            return out
        except Exception as exc:  # pragma: no cover (defensive)
            raised = exc
            raise
        finally:
            duration_ms = int((time.perf_counter() - start) * 1000)
            logger.info("node_end duration_ms=%d", duration_ms)
            if run_id:
                ok = True
                err: str | None = None
                if raised is not None:
                    ok = False
                    err = str(raised)
                elif isinstance(out, dict) and out.get("error"):
                    ok = False
                    err = str(out.get("error"))
                try:
                    insert_event(
                        run_id=str(run_id),
                        event_type="node_end",
                        node_id=node_id,
                        node_type=node_type,
                        ok=ok,
                        error=err,
                        duration_ms=duration_ms,
                        payload={"label": label},
                    )
                except Exception:
                    pass
                try:
                    insert_log_event(
                        run_id=str(run_id),
                        level="info" if raised is None else "error",
                        message=f"node_end duration_ms={duration_ms}",
                        node_id=node_id,
                        node_type=node_type,
                    )
                except Exception:
                    pass
            clear_node_context()

    return wrapped


def compile_workflow(
    workflow: WorkflowDefinition,
    skip_validation: bool = False,
    *,
    checkpointer=None,
):
    """
    Compile a WorkflowDefinition into an executable LangGraph CompiledGraph.

    Args:
        workflow:         Parsed WorkflowDefinition (from JSON DSL).
        skip_validation:  Set True only in tests where you've pre-validated.

    Returns:
        A LangGraph CompiledGraph ready to invoke.
    """
    if not skip_validation:
        validate_workflow(workflow)

    builder = StateGraph(WorkflowState)

    # -----------------------------------------------------------------------
    # 1. Register all nodes
    # -----------------------------------------------------------------------
    condition_nodes = {}

    for node_def in workflow.nodes:
        node_type = node_def.type

        if node_type not in NODE_REGISTRY:
            raise ValueError(f"Unknown node type '{node_type}' for node '{node_def.id}'. "
                             f"Registered types: {list(NODE_REGISTRY.keys())}")

        node_callable = NODE_REGISTRY[node_type](node_def)

        if node_type == "condition":
            # Condition nodes are NOT added as graph nodes — they're used as
            # router functions in add_conditional_edges below
            condition_nodes[node_def.id] = {
                "router": node_callable,
                "true_branch":  node_def.config.get("true_branch"),
                "false_branch": node_def.config.get("false_branch"),
            }
            logger.debug("Registered condition router: %s", node_def.id)
        else:
            builder.add_node(node_def.id, _wrap_node(node_def.id, node_type, node_def.label, node_callable))
            logger.debug("Registered node: %s (%s)", node_def.id, node_type)

    # -----------------------------------------------------------------------
    # 2. Set entry point
    # -----------------------------------------------------------------------
    builder.set_entry_point(workflow.entry_node)

    # -----------------------------------------------------------------------
    # 3. Wire edges
    #    - Regular edges:     add_edge(source, target)
    #    - Condition sources: add_conditional_edges(source, router, branch_map)
    # -----------------------------------------------------------------------
    condition_sources = set(condition_nodes.keys())

    # Group edges by source so we can handle conditional routing
    edges_by_source: Dict[str, list] = {}
    for edge in workflow.edges:
        edges_by_source.setdefault(edge.source, []).append(edge)

    for source, edges in edges_by_source.items():

        if source in condition_sources:
            # This is a conditional edge — the source node is a router
            info = condition_nodes[source]
            true_target  = info["true_branch"]
            false_target = info["false_branch"]

            branch_map = {
                true_target:  true_target  if true_target  != "END" else END,
                false_target: false_target if false_target != "END" else END,
            }

            # Find which node the condition node itself is connected *from*
            # (the condition node's incoming edge source)
            incoming = [
                e.source for e in workflow.edges if e.target == source
            ]
            if not incoming:
                raise ValueError(f"Condition node '{source}' has no incoming edges.")

            for parent in incoming:
                builder.add_conditional_edges(
                    parent,
                    info["router"],
                    branch_map,
                )
                logger.debug("Conditional edges from '%s' via router '%s': %s", parent, source, branch_map)

        else:
            for edge in edges:
                # Skip edges that target a condition node — those are wired
                # via add_conditional_edges (the condition logic above looks
                # up incoming parents of condition nodes automatically).
                if edge.target in condition_sources:
                    continue
                target = END if edge.target == "END" else edge.target
                builder.add_edge(source, target)
                logger.debug("Edge: %s → %s", source, target)

    if checkpointer is not None:
        return builder.compile(checkpointer=checkpointer)
    return builder.compile()


# ---------------------------------------------------------------------------
# Convenience: build initial state from a raw data dict
# ---------------------------------------------------------------------------

def make_initial_state(data: Dict[str, Any]) -> WorkflowState:
    return WorkflowState(
        data=data,
        meta={},
        logs={},
        error=None,
    )
