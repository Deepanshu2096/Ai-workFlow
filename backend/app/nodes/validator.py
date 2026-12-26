"""
compiler/validator.py

Validates a WorkflowDefinition before it reaches the compiler.
Raises WorkflowValidationError with a list of all problems found.
"""

from __future__ import annotations

from typing import List, Set

from app.schemas import NodeDefinition, WorkflowDefinition


_TEXT_MODE_PREFIXES = ("gpt-", "o1", "o3", "o4")
_VISION_MODE_PREFIXES = ("gpt-", "o1", "o3", "o4")
_IMAGE_GEN_MODE_PREFIXES = ("gpt-image-", "gpt-4o", "gemini-", "imagen-")


class WorkflowValidationError(Exception):
    def __init__(self, errors: List[str]):
        self.errors = errors
        super().__init__("\n".join(errors))


def validate_workflow(workflow: WorkflowDefinition) -> None:
    """
    Run all validation checks. Raises WorkflowValidationError if any fail.
    Call this before compile_workflow().
    """
    errors: List[str] = []
    node_ids: Set[str] = {n.id for n in workflow.nodes}

    # 1. Entry node must exist
    if workflow.entry_node not in node_ids:
        errors.append(f"entry_node '{workflow.entry_node}' does not match any node id.")

    # 2. All edge sources and targets must reference valid node IDs (or END)
    valid_targets = node_ids | {"END"}
    for edge in workflow.edges:
        if edge.source not in node_ids:
            errors.append(f"Edge source '{edge.source}' is not a known node id.")
        if edge.target not in valid_targets:
            errors.append(f"Edge target '{edge.target}' is not a known node id or 'END'.")

    # 3. No duplicate node IDs
    seen: Set[str] = set()
    for node in workflow.nodes:
        if node.id in seen:
            errors.append(f"Duplicate node id: '{node.id}'.")
        seen.add(node.id)

    # 4. Condition nodes must have both branch targets defined in config
    for node in workflow.nodes:
        if node.type == "condition":
            tb = node.config.get("true_branch")
            fb = node.config.get("false_branch")
            if not tb:
                errors.append(f"Condition node '{node.id}' missing 'true_branch' in config.")
            elif tb not in valid_targets:
                errors.append(f"Condition node '{node.id}' true_branch '{tb}' is not a valid node id.")
            if not fb:
                errors.append(f"Condition node '{node.id}' missing 'false_branch' in config.")
            elif fb not in valid_targets:
                errors.append(f"Condition node '{node.id}' false_branch '{fb}' is not a valid node id.")

    # 5. LLM nodes must declare at least one input (input_key or input_keys) and an output_key
    for node in workflow.nodes:
        if node.type == "llm":
            has_single = bool(node.config.get("input_key"))
            extra_keys = node.config.get("input_keys") or []
            if not has_single and not extra_keys:
                errors.append(
                    f"Node '{node.id}' (type=llm) must define either 'input_key' or 'input_keys'."
                )
            if not node.config.get("output_key"):
                errors.append(f"Node '{node.id}' (type=llm) is missing 'output_key'.")
            mode = (node.config.get("mode") or "text").strip()
            if mode not in ("text", "vision", "image_generation"):
                errors.append(
                    f"Node '{node.id}' (type=llm) has invalid mode '{mode}'. "
                    "Expected one of: text, vision, image_generation."
                )
                continue
            image_keys = node.config.get("image_input_keys") or []
            vision_batch_size = node.config.get("vision_batch_size")
            vision_images_key = (node.config.get("vision_images_key") or "").strip()
            has_batched_vision = bool(vision_batch_size) and bool(vision_images_key)
            if mode == "vision" and not image_keys and not has_batched_vision:
                errors.append(
                    f"Node '{node.id}' (type=llm) mode=vision must define 'image_input_keys' "
                    "or batched vision via 'vision_batch_size' + 'vision_images_key'."
                )

            model = _resolve_model_for_mode(node.config, mode)
            if not _model_supports_mode(model, mode):
                errors.append(
                    f"Node '{node.id}' (type=llm) mode={mode} uses unsupported model '{model}'. "
                    "Update model/model_by_mode for this mode."
                )

    # 6. Transform nodes must declare aligned input_keys / output_keys
    for node in workflow.nodes:
        if node.type == "transform":
            input_keys = node.config.get("input_keys") or []
            output_keys = node.config.get("output_keys") or []

            if not input_keys:
                errors.append(f"Transform node '{node.id}' is missing 'input_keys'.")
            if not output_keys:
                errors.append(f"Transform node '{node.id}' is missing 'output_keys'.")
            if input_keys and output_keys and len(input_keys) != len(output_keys):
                errors.append(
                    f"Transform node '{node.id}' must have the same number of input_keys and output_keys "
                    f"(got {len(input_keys)} vs {len(output_keys)})."
                )

    # 7. LLM nodes must have a prompt_template
    for node in workflow.nodes:
        if node.type == "llm" and not node.config.get("prompt_template"):
            errors.append(f"LLM node '{node.id}' is missing 'prompt_template'.")

    # 8. Database nodes must be minimally configured
    for node in workflow.nodes:
        if node.type == "database":
            table = node.config.get("table") or ""
            operation = (node.config.get("operation") or "select").strip() or "select"
            output_key = node.config.get("output_key") or ""
            if not output_key:
                errors.append(f"Database node '{node.id}' is missing 'output_key' in config.")
            if not table:
                errors.append(f"Database node '{node.id}' must have a 'table' configured.")
            if operation not in ("select", "upsert"):
                errors.append(
                    f"Database node '{node.id}' has invalid operation '{operation}'. "
                    "Expected 'select' or 'upsert'."
                )
            if operation == "select":
                filter_columns = node.config.get("filter_columns") or []
                filter_input_keys = node.config.get("filter_input_keys") or []
                if filter_columns and filter_input_keys and len(filter_columns) != len(filter_input_keys):
                    errors.append(
                        f"Database node '{node.id}' must have the same number of filter_columns and filter_input_keys "
                        f"(got {len(filter_columns)} vs {len(filter_input_keys)})."
                    )
            elif operation == "upsert":
                value_columns = node.config.get("value_columns") or []
                value_input_keys = node.config.get("value_input_keys") or []
                if not value_columns or not value_input_keys:
                    errors.append(
                        f"Database node '{node.id}' (upsert) must have value_columns and value_input_keys configured."
                    )
                elif len(value_columns) != len(value_input_keys):
                    errors.append(
                        f"Database node '{node.id}' (upsert) must have the same number of value_columns and value_input_keys "
                        f"(got {len(value_columns)} vs {len(value_input_keys)})."
                    )

    # 9. API nodes must have url and output_key
    for node in workflow.nodes:
        if node.type == "api":
            if not (node.config.get("url") or "").strip():
                errors.append(f"API node '{node.id}' is missing 'url' in config.")
            if not node.config.get("output_key"):
                errors.append(f"API node '{node.id}' is missing 'output_key' in config.")

    # 9b. wait_for_webhook nodes must have wait_key and output_key
    for node in workflow.nodes:
        if node.type == "wait_for_webhook":
            has_key = bool((node.config.get("wait_key") or "").strip())
            has_tmpl = bool((node.config.get("wait_key_template") or "").strip())
            if not has_key and not has_tmpl:
                errors.append(
                    f"wait_for_webhook node '{node.id}' must define either 'wait_key' or 'wait_key_template' in config."
                )
            if not (node.config.get("output_key") or "").strip():
                errors.append(f"wait_for_webhook node '{node.id}' is missing 'output_key' in config.")

    # 9c. voice_call nodes must reference a voice agent and output_key
    for node in workflow.nodes:
        if node.type == "voice_call":
            if not (node.config.get("voice_agent_id") or "").strip():
                errors.append(f"voice_call node '{node.id}' is missing 'voice_agent_id' in config.")
            if not (node.config.get("output_key") or "").strip():
                errors.append(f"voice_call node '{node.id}' is missing 'output_key' in config.")

    # 10. Detect unguarded cycles (allow loops through condition nodes)
    if _has_unguarded_cycle(workflow, node_ids):
        errors.append(
            "Workflow graph contains an unguarded cycle (no condition node in the loop). "
            "Add a condition node to control loop exit."
        )

    if errors:
        raise WorkflowValidationError(errors)


def _resolve_model_for_mode(config: dict, mode: str) -> str:
    by_mode = config.get("model_by_mode") or {}
    if mode == "text":
        return (by_mode.get("text_model") or config.get("model") or "").strip()
    if mode == "vision":
        return (by_mode.get("vision_model") or config.get("model") or "").strip()
    return (by_mode.get("image_generation_model") or config.get("model") or "").strip()


def _model_supports_mode(model_name: str, mode: str) -> bool:
    if not model_name:
        return False
    m = model_name.strip().lower()
    if mode == "text":
        return m.startswith(_TEXT_MODE_PREFIXES)
    if mode == "vision":
        return m.startswith(_VISION_MODE_PREFIXES)
    return m.startswith(_IMAGE_GEN_MODE_PREFIXES)


# ---------------------------------------------------------------------------
# Cycle detection — allows condition-guarded loops
# ---------------------------------------------------------------------------

def _has_unguarded_cycle(workflow: WorkflowDefinition, node_ids: Set[str]) -> bool:
    """
    Return True only if the graph contains a cycle that does NOT pass through
    any condition node.  Condition-guarded loops are intentional and allowed.

    Uses Tarjan's algorithm to find strongly connected components (SCCs).
    Each SCC with > 1 node is a cycle; we check whether *at least one* node
    in that SCC is a condition node.
    """
    from collections import defaultdict

    condition_ids: Set[str] = {
        n.id for n in workflow.nodes if n.type == "condition"
    }

    adjacency: dict[str, list[str]] = defaultdict(list)
    for edge in workflow.edges:
        if edge.source in node_ids and edge.target in node_ids:
            adjacency[edge.source].append(edge.target)

    # --- Tarjan's SCC ---
    index_counter = [0]
    stack: list[str] = []
    on_stack: Set[str] = set()
    index_map: dict[str, int] = {}
    lowlink: dict[str, int] = {}
    sccs: list[list[str]] = []

    def strongconnect(v: str) -> None:
        index_map[v] = lowlink[v] = index_counter[0]
        index_counter[0] += 1
        stack.append(v)
        on_stack.add(v)

        for w in adjacency[v]:
            if w not in index_map:
                strongconnect(w)
                lowlink[v] = min(lowlink[v], lowlink[w])
            elif w in on_stack:
                lowlink[v] = min(lowlink[v], index_map[w])

        if lowlink[v] == index_map[v]:
            component: list[str] = []
            while True:
                w = stack.pop()
                on_stack.remove(w)
                component.append(w)
                if w == v:
                    break
            sccs.append(component)

    for node_id in node_ids:
        if node_id not in index_map:
            strongconnect(node_id)

    # Any SCC with > 1 node is a cycle.
    # Reject it only if it has NO condition node (unguarded).
    for scc in sccs:
        if len(scc) > 1:
            if not any(nid in condition_ids for nid in scc):
                return True

    return False
