"""
OpenAI Batch API execution for workflow_optimized_catalog Excel batch runs only.

Bypasses LangGraph for catalog batch jobs: phase 1 (planner + description), then
phase 2 (shot image nodes). Other workflows continue to use sync graph.invoke.
"""

from __future__ import annotations

import base64
import io
import json
import logging
import os
import re
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from app.schemas import LLMNodeConfig, NodeDefinition, OutputNodeConfig, WorkflowDefinition

logger = logging.getLogger(__name__)

CATALOG_WORKFLOW_ID = "workflow_optimized_catalog"

PHASE1_NODE_IDS = ("node_planner", "node_description")

# Catalog workflow shot nodes → state output key
SHOT_NODE_OUTPUT_KEYS: Tuple[Tuple[str, str], ...] = (
    ("node_shot1", "shot1"),
    ("node_shot2", "shot2"),
    ("node_shot3", "shot3"),
    ("node_shot4", "shot4"),
    ("node_1777024078783", "shot5"),
)

_BATCH_ENDPOINT = "/v1/responses"
_POLL_INTERVAL_S = 10
_MAX_JSONL_BYTES = 180 * 1024 * 1024  # stay under OpenAI 200 MB limit

_WORKSPACE_ROOT = Path(__file__).resolve().parents[2].parent  # repo root (BergAuto)

_JOBS: Dict[str, Dict[str, Any]] = {}


def use_openai_batch_catalog_enabled() -> bool:
    return os.getenv("USE_OPENAI_BATCH_CATALOG", "true").strip().lower() not in (
        "0",
        "false",
        "no",
        "off",
    )


def is_catalog_batch_workflow(workflow: WorkflowDefinition) -> bool:
    return (workflow.id or "").strip() == CATALOG_WORKFLOW_ID


def get_batch_job(job_id: str) -> Optional[Dict[str, Any]]:
    return _JOBS.get(job_id)


def create_catalog_batch_job(job_id: str, total_rows: int) -> None:
    _JOBS[job_id] = {
        "job_id": job_id,
        "status": "queued",
        "phase": 0,
        "total_rows": total_rows,
        "results": None,
        "error": None,
    }


def _update_job(job_id: str, **kwargs: Any) -> None:
    if job_id in _JOBS:
        _JOBS[job_id].update(kwargs)


def _get_node(workflow: WorkflowDefinition, node_id: str) -> Optional[NodeDefinition]:
    for node in workflow.nodes:
        if node.id == node_id:
            return node
    return None


def _get_state(data: Dict[str, Any], key: str) -> Any:
    return data.get(key)


def _normalize_image_value(value: Any) -> Optional[str]:
    if value is None:
        return None
    if not isinstance(value, str):
        value = str(value)
    s = value.strip()
    if not s:
        return None
    if s.startswith(("http://", "https://", "data:image/")):
        return s
    compact = re.sub(r"\s+", "", s)
    try:
        base64.b64decode(compact, validate=True)
        return f"data:image/png;base64,{compact}"
    except Exception:
        pass
    path = Path(s)
    if not path.is_absolute():
        for base in (_WORKSPACE_ROOT, Path.cwd(), Path(__file__).resolve().parents[2]):
            candidate = (base / path).resolve()
            if candidate.is_file():
                path = candidate
                break
    if path.is_file():
        raw = path.read_bytes()
        ext = path.suffix.lower()
        mime = "image/jpeg" if ext in (".jpg", ".jpeg") else "image/png"
        b64 = base64.b64encode(raw).decode("utf-8")
        return f"data:{mime};base64,{b64}"
    return None


def prepare_record_images(record: Dict[str, Any]) -> Dict[str, Any]:
    out = dict(record or {})
    for key in ("image", "image_2"):
        if key not in out:
            continue
        normalized = _normalize_image_value(out.get(key))
        if normalized:
            out[key] = normalized
    return out


def _collect_image_urls(config: LLMNodeConfig, data: Dict[str, Any]) -> List[str]:
    urls: List[str] = []
    seen: set[str] = set()
    for key in config.image_input_keys or []:
        val = _get_state(data, key)
        if val is None:
            continue
        items = val if isinstance(val, (list, tuple)) else [val]
        for item in items:
            normalized = _normalize_image_value(item)
            if normalized and normalized not in seen:
                urls.append(normalized)
                seen.add(normalized)
    return urls


def _vision_content_part(ref: str, image_detail: str) -> Dict[str, Any]:
    return {"type": "input_image", "image_url": ref, "detail": image_detail}


def render_prompt(config: LLMNodeConfig, data: Dict[str, Any]) -> str:
    input_val = _get_state(data, config.input_key) if config.input_key else None
    prompt = config.prompt_template or ""
    if config.input_key:
        prompt = prompt.replace("{{input}}", str(input_val or ""))
    for key in config.input_keys or []:
        value = _get_state(data, key)
        prompt = prompt.replace("{{" + key + "}}", "" if value is None else str(value))
    return prompt


def _selected_model(config: LLMNodeConfig) -> str:
    by_mode = config.model_by_mode or {}
    if config.mode == "vision":
        return by_mode.get("vision_model") or config.model
    if config.mode == "image_generation":
        return by_mode.get("image_generation_model") or config.model
    return by_mode.get("text_model") or config.model


def build_responses_body(node: NodeDefinition, data: Dict[str, Any]) -> Dict[str, Any]:
    config = LLMNodeConfig(**node.config)
    model_name = _selected_model(config)
    prompt = render_prompt(config, data)
    image_urls = _collect_image_urls(config, data)

    if config.mode == "vision":
        content: List[Dict[str, Any]] = [{"type": "input_text", "text": prompt}]
        for image_url in image_urls:
            content.append(_vision_content_part(image_url, config.image_detail))
        response_input: List[Dict[str, Any]] = []
        if config.system_prompt:
            response_input.append({
                "role": "system",
                "content": [{"type": "input_text", "text": config.system_prompt}],
            })
        response_input.append({"role": "user", "content": content})
        body: Dict[str, Any] = {"model": model_name, "input": response_input}
        if config.max_tokens:
            body["max_output_tokens"] = config.max_tokens
        return body

    if config.mode == "image_generation":
        response_input = []
        if config.system_prompt:
            response_input.append({
                "role": "system",
                "content": [{"type": "input_text", "text": config.system_prompt}],
            })
        user_content: List[Dict[str, Any]] = []
        for image_url in image_urls:
            user_content.append({
                "type": "input_image",
                "image_url": image_url,
                "detail": config.image_detail,
            })
        user_content.append({"type": "input_text", "text": prompt})
        response_input.append({"role": "user", "content": user_content})
        tool_cfg: Dict[str, Any] = {"type": "image_generation"}
        if config.image_quality:
            tool_cfg["quality"] = config.image_quality
        if config.image_size:
            tool_cfg["size"] = config.image_size
        if config.image_background:
            tool_cfg["background"] = config.image_background
        return {
            "model": model_name,
            "input": response_input,
            "tools": [tool_cfg],
        }

    raise ValueError(f"Unsupported LLM mode for batch: {config.mode}")


def _jsonl_line(custom_id: str, body: Dict[str, Any]) -> str:
    return json.dumps({
        "custom_id": custom_id,
        "method": "POST",
        "url": _BATCH_ENDPOINT,
        "body": body,
    }, ensure_ascii=False)


def _submit_batch_jsonl(lines: List[str]) -> str:
    from openai import OpenAI

    client = OpenAI()
    content = "\n".join(lines) + "\n"
    bio = io.BytesIO(content.encode("utf-8"))
    bio.name = "batch_input.jsonl"  # type: ignore[attr-defined]
    batch_file = client.files.create(file=bio, purpose="batch")
    batch = client.batches.create(
        input_file_id=batch_file.id,
        endpoint=_BATCH_ENDPOINT,
        completion_window="24h",
    )
    logger.info("openai_batch_submitted batch_id=%s lines=%d", batch.id, len(lines))
    return batch.id


def _wait_batch(batch_id: str, poll_s: int = _POLL_INTERVAL_S) -> str:
    from openai import OpenAI

    client = OpenAI()
    terminal = {"completed", "failed", "expired", "cancelled"}
    while True:
        batch = client.batches.retrieve(batch_id)
        status = getattr(batch, "status", None) or ""
        logger.info("openai_batch_poll batch_id=%s status=%s", batch_id, status)
        if status in terminal:
            if status != "completed":
                errs = getattr(batch, "errors", None)
                raise RuntimeError(f"OpenAI batch {batch_id} ended with status={status} errors={errs}")
            output_file_id = getattr(batch, "output_file_id", None)
            if not output_file_id:
                raise RuntimeError(f"OpenAI batch {batch_id} completed but has no output_file_id")
            file_resp = client.files.content(output_file_id)
            return file_resp.text
        time.sleep(poll_s)


def _parse_batch_output(text: str) -> Dict[str, Dict[str, Any]]:
    """Map custom_id -> parsed response body or error."""
    out: Dict[str, Dict[str, Any]] = {}
    for line in text.splitlines():
        line = line.strip()
        if not line:
            continue
        row = json.loads(line)
        cid = row.get("custom_id")
        if not cid:
            continue
        err = row.get("error")
        if err:
            out[cid] = {"error": err}
            continue
        resp = row.get("response") or {}
        if resp.get("status_code") != 200:
            out[cid] = {"error": resp}
            continue
        body = resp.get("body") or {}
        out[cid] = {"body": body}
    return out


def _extract_output_text(body: Dict[str, Any]) -> str:
    if not body:
        return ""
    if body.get("output_text"):
        return str(body["output_text"])
    for item in body.get("output") or []:
        if not isinstance(item, dict):
            continue
        if item.get("type") == "message":
            for part in item.get("content") or []:
                if isinstance(part, dict) and part.get("type") == "output_text":
                    return str(part.get("text") or "")
    return ""


def _extract_images_from_body(body: Dict[str, Any]) -> List[str]:
    images: List[str] = []
    for item in body.get("output") or []:
        if not isinstance(item, dict):
            continue
        if item.get("type") != "image_generation_call":
            continue
        result = item.get("result")
        if isinstance(result, str) and result:
            images.append(f"data:image/png;base64,{result}")
        elif isinstance(result, list):
            for value in result:
                if isinstance(value, str) and value:
                    images.append(f"data:image/png;base64,{value}")
    return images


def _chunk_lines_by_size(lines: List[str]) -> List[List[str]]:
    chunks: List[List[str]] = []
    current: List[str] = []
    size = 0
    for line in lines:
        line_bytes = len((line + "\n").encode("utf-8"))
        if current and size + line_bytes > _MAX_JSONL_BYTES:
            chunks.append(current)
            current = []
            size = 0
        current.append(line)
        size += line_bytes
    if current:
        chunks.append(current)
    return chunks


def _run_batch_lines(lines: List[str]) -> Dict[str, Dict[str, Any]]:
    merged: Dict[str, Dict[str, Any]] = {}
    for chunk in _chunk_lines_by_size(lines):
        batch_id = _submit_batch_jsonl(chunk)
        output_text = _wait_batch(batch_id)
        merged.update(_parse_batch_output(output_text))
    return merged


def _apply_phase1_results(
    workflow: WorkflowDefinition,
    row_states: List[Dict[str, Any]],
    parsed: Dict[str, Dict[str, Any]],
) -> None:
    for row_index, data in enumerate(row_states):
        for node_id in PHASE1_NODE_IDS:
            node = _get_node(workflow, node_id)
            if not node:
                continue
            config = LLMNodeConfig(**node.config)
            cid = f"{row_index}__{node_id}"
            entry = parsed.get(cid) or {}
            if entry.get("error"):
                data.setdefault("_errors", []).append(f"{node_id}: {entry['error']}")
                continue
            text = _extract_output_text(entry.get("body") or {})
            data[config.output_key] = text


def _apply_phase2_results(
    workflow: WorkflowDefinition,
    row_states: List[Dict[str, Any]],
    parsed: Dict[str, Dict[str, Any]],
) -> None:
    for row_index, data in enumerate(row_states):
        for node_id, output_key in SHOT_NODE_OUTPUT_KEYS:
            node = _get_node(workflow, node_id)
            if not node:
                continue
            config = LLMNodeConfig(**node.config)
            key = (config.image_output_key or "").strip() or config.output_key or output_key
            cid = f"{row_index}__{node_id}"
            entry = parsed.get(cid) or {}
            if entry.get("error"):
                data.setdefault("_errors", []).append(f"{node_id}: {entry['error']}")
                data[key] = []
                continue
            images = _extract_images_from_body(entry.get("body") or {})
            data[key] = images


def _collect_output_payload(data: Dict[str, Any], workflow: WorkflowDefinition) -> Dict[str, Any]:
    output_node = next((n for n in workflow.nodes if n.type == "output"), None)
    if not output_node:
        return {k: v for k, v in data.items() if not k.startswith("_")}
    config = OutputNodeConfig(**output_node.config)
    clean = {k: v for k, v in data.items() if not k.startswith("_")}
    if config.input_keys:
        return {k: clean[k] for k in config.input_keys if k in clean}
    return dict(clean)


def build_run_response_dicts(
    job_id: str,
    records: List[Dict[str, Any]],
    row_states: List[Dict[str, Any]],
    workflow: WorkflowDefinition,
) -> List[Dict[str, Any]]:
    results: List[Dict[str, Any]] = []
    for i, (record, data) in enumerate(zip(records, row_states)):
        record_run_id = f"{job_id}__record_{i}"
        errors = data.pop("_errors", None)
        error_str = "; ".join(errors) if errors else None
        output = _collect_output_payload(data, workflow)
        results.append({
            "run_id": record_run_id,
            "data": output,
            "meta": {"run_id": record_run_id, "workflow_id": workflow.id, "output": output},
            "logs": {},
            "error": error_str,
        })
    return results


def run_catalog_openai_batch(
    job_id: str,
    workflow: WorkflowDefinition,
    records: List[Dict[str, Any]],
) -> None:
    _update_job(job_id, status="running", phase=1)
    try:
        row_states: List[Dict[str, Any]] = []
        for record in records:
            prepared = prepare_record_images(record or {})
            row_states.append(dict(prepared))

        phase1_lines: List[str] = []
        for row_index, data in enumerate(row_states):
            for node_id in PHASE1_NODE_IDS:
                node = _get_node(workflow, node_id)
                if not node or node.type != "llm":
                    continue
                body = build_responses_body(node, data)
                phase1_lines.append(_jsonl_line(f"{row_index}__{node_id}", body))

        if not phase1_lines:
            raise RuntimeError("No phase-1 batch lines generated for catalog workflow")

        logger.info("catalog_batch_phase1 job_id=%s lines=%d", job_id, len(phase1_lines))
        phase1_parsed = _run_batch_lines(phase1_lines)
        _apply_phase1_results(workflow, row_states, phase1_parsed)

        _update_job(job_id, phase=2)

        phase2_lines: List[str] = []
        for row_index, data in enumerate(row_states):
            for node_id, _out_key in SHOT_NODE_OUTPUT_KEYS:
                node = _get_node(workflow, node_id)
                if not node or node.type != "llm":
                    continue
                body = build_responses_body(node, data)
                phase2_lines.append(_jsonl_line(f"{row_index}__{node_id}", body))

        if not phase2_lines:
            raise RuntimeError("No phase-2 batch lines generated for catalog workflow")

        logger.info("catalog_batch_phase2 job_id=%s lines=%d", job_id, len(phase2_lines))
        phase2_parsed = _run_batch_lines(phase2_lines)
        _apply_phase2_results(workflow, row_states, phase2_parsed)

        results = build_run_response_dicts(job_id, records, row_states, workflow)
        _update_job(job_id, status="completed", phase=2, results=results, error=None)
        logger.info("catalog_batch_complete job_id=%s rows=%d", job_id, len(records))
    except Exception as exc:
        logger.exception("catalog_batch_failed job_id=%s", job_id)
        _update_job(job_id, status="failed", error=str(exc))
