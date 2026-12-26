"""
nodes/
Each builder accepts a NodeDefinition and returns a callable (state -> state patch).
LangGraph calls these functions; they receive the full WorkflowState and return
a *partial* state update (only the keys they touch).
"""

from __future__ import annotations

import logging
from typing import Any, Callable, Dict

from app.schemas import (
    ConditionNodeConfig,
    LLMNodeConfig,
    NodeDefinition,
    OutputNodeConfig,
    TransformNodeConfig,
    WorkflowState,
)

logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _get(state: WorkflowState, key: str) -> Any:
    """Safely read from state['data']."""
    return state.get("data", {}).get(key)


def _patch(key: str, value: Any) -> Dict:
    """Return a minimal state patch that only touches data[key]."""
    return {"data": {key: value}}


def _log(state: WorkflowState, node_id: str, message: str) -> Dict:
    existing = state.get("logs", {})
    existing[node_id] = message
    return {"logs": existing}


# ---------------------------------------------------------------------------
# 1. Input Node — pass-through, marks entry into the graph
# ---------------------------------------------------------------------------

def build_input_node(node_def: NodeDefinition) -> Callable:
    def input_node(state: WorkflowState) -> Dict:
        logger.debug("[%s] input_node received state keys: %s", node_def.id, list(state.get("data", {}).keys()))
        return {}  # No mutation — initial state flows through unchanged

    return input_node


# ---------------------------------------------------------------------------
# 2. Transform Node — pure Python expression transform
# ---------------------------------------------------------------------------

def build_transform_node(node_def: NodeDefinition) -> Callable:
    config = TransformNodeConfig(**node_def.config)

    def transform_node(state: WorkflowState) -> Dict:
        input_val = _get(state, config.input_key)

        # TODO: replace eval with a safe expression evaluator (e.g. simpleeval)
        try:
            result = eval(config.expression, {"__builtins__": {}}, {"input": input_val})  # noqa: S307
        except Exception as exc:
            logger.error("[%s] transform eval failed: %s", node_def.id, exc)
            return {"error": str(exc)}

        logger.debug("[%s] transform %s -> %s", node_def.id, config.input_key, config.output_key)
        return _patch(config.output_key, result)

    return transform_node


# ---------------------------------------------------------------------------
# 3. LLM Node — calls OpenAI, writes response to state
# ---------------------------------------------------------------------------

def build_llm_node(node_def: NodeDefinition) -> Callable:
    config = LLMNodeConfig(**node_def.config)

    def llm_node(state: WorkflowState) -> Dict:
        from langchain_openai import ChatOpenAI
        from langchain_core.messages import HumanMessage, SystemMessage

        input_val = _get(state, config.input_key)
        if input_val is None:
            logger.warning("[%s] input_key '%s' not found in state", node_def.id, config.input_key)

        # Render prompt template — supports {{input}} placeholder
        prompt = config.prompt_template.replace("{{input}}", str(input_val or ""))

        messages = []
        if config.system_prompt:
            messages.append(SystemMessage(content=config.system_prompt))
        messages.append(HumanMessage(content=prompt))

        llm = ChatOpenAI(
            model=config.model,
            temperature=config.temperature,
            max_tokens=config.max_tokens,
        )

        try:
            response = llm.invoke(messages)
            result = response.content
        except Exception as exc:
            logger.error("[%s] LLM call failed: %s", node_def.id, exc)
            return {"error": str(exc)}

        logger.debug("[%s] LLM wrote to '%s'", node_def.id, config.output_key)
        return _patch(config.output_key, result)

    return llm_node


# ---------------------------------------------------------------------------
# 4. Condition Node — returns a route string for conditional edges
# ---------------------------------------------------------------------------

def build_condition_node(node_def: NodeDefinition) -> Callable:
    config = ConditionNodeConfig(**node_def.config)

    OPERATORS = {
        "gt":       lambda a, b: a > b,
        "lt":       lambda a, b: a < b,
        "eq":       lambda a, b: a == b,
        "neq":      lambda a, b: a != b,
        "contains": lambda a, b: b in a,
    }

    def condition_node(state: WorkflowState) -> str:
        """
        Returns a branch label string.
        LangGraph routes based on this return value via add_conditional_edges.
        """
        value = _get(state, config.input_key)
        op = OPERATORS.get(config.operator)
        if op is None:
            logger.error("[%s] Unknown operator: %s", node_def.id, config.operator)
            return config.false_branch

        result = op(value, config.threshold)
        route = config.true_branch if result else config.false_branch
        logger.debug("[%s] condition '%s %s %s' = %s → %s", node_def.id, value, config.operator, config.threshold, result, route)
        return route

    return condition_node


# ---------------------------------------------------------------------------
# 5. Output Node — collects final keys into state['meta']['output']
# ---------------------------------------------------------------------------

def build_output_node(node_def: NodeDefinition) -> Callable:
    config = OutputNodeConfig(**node_def.config)

    def output_node(state: WorkflowState) -> Dict:
        data = state.get("data", {})

        if config.input_keys:
            output = {k: data[k] for k in config.input_keys if k in data}
        else:
            output = dict(data)  # Export everything

        existing_meta = state.get("meta", {})
        existing_meta["output"] = output

        logger.debug("[%s] output node collected keys: %s", node_def.id, list(output.keys()))
        return {"meta": existing_meta}

    return output_node


# ---------------------------------------------------------------------------
# Node Registry — maps DSL type strings → builder functions
# ---------------------------------------------------------------------------

NODE_REGISTRY: Dict[str, Callable[[NodeDefinition], Callable]] = {
    "input":     build_input_node,
    "transform": build_transform_node,
    "llm":       build_llm_node,
    "condition": build_condition_node,
    "output":    build_output_node,
}
