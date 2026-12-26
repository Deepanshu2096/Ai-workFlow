"""
nodes/
Each builder accepts a NodeDefinition and returns a callable (state -> state patch).
LangGraph calls these functions; they receive the full WorkflowState and return
a *partial* state update (only the keys they touch).
"""

from __future__ import annotations

import json
import logging
from typing import Any, Callable, Dict
import io
import os
import time
import base64
import re
import uuid

import requests
from urllib.parse import urlparse

from app.eval.store import insert_llm_usage_event, insert_log_event
from app.schemas import (
    ApiNodeConfig,
    ConditionNodeConfig,
    DatabaseNodeConfig,
    LLMNodeConfig,
    NodeDefinition,
    OutputNodeConfig,
    TransformNodeConfig,
    WaitForWebhookNodeConfig,
    WorkflowState,
)

logger = logging.getLogger(__name__)

# Responses API: images use input_image; PDF/Word use input_file (see OpenAI file inputs guide).
_VISION_FILE_DATA_PREFIXES = (
    "data:application/pdf",
    "data:application/msword",
    "data:application/vnd.openxmlformats-officedocument.wordprocessingml.document",
)
_VISION_FILE_URL_SUFFIXES = (".pdf", ".doc", ".docx")


def _vision_input_is_file(ref: str) -> bool:
    s = (ref or "").strip()
    if not s:
        return False
    lower = s.lower()
    if any(lower.startswith(p) for p in _VISION_FILE_DATA_PREFIXES):
        return True
    if lower.startswith("http://") or lower.startswith("https://"):
        path = (urlparse(s).path or "").lower()
        return any(path.endswith(ext) for ext in _VISION_FILE_URL_SUFFIXES)
    return False


def _vision_default_filename(ref: str) -> str:
    lower = (ref or "").strip().lower()
    if "application/pdf" in lower or lower.endswith(".pdf"):
        return "document.pdf"
    if "wordprocessingml" in lower or lower.endswith(".docx"):
        return "document.docx"
    if "msword" in lower or lower.endswith(".doc"):
        return "document.doc"
    if lower.startswith(("http://", "https://")):
        name = (urlparse(ref).path or "").rsplit("/", 1)[-1]
        if name:
            return name
    return "document.pdf"


def _vision_content_part(ref: str, image_detail: str) -> dict[str, Any]:
    if _vision_input_is_file(ref):
        part: dict[str, Any] = {"type": "input_file"}
        s = ref.strip()
        if s.lower().startswith(("http://", "https://")):
            part["file_url"] = s
        else:
            part["file_data"] = s
            part["filename"] = _vision_default_filename(s)
        return part
    return {"type": "input_image", "image_url": ref, "detail": image_detail}

# Whitelist for transform node eval(); empty __builtins__ breaks int/str/len/etc.
_TRANSFORM_EVAL_BUILTINS: Dict[str, Any] = {
    "abs": abs,
    "all": all,
    "any": any,
    "bool": bool,
    "chr": chr,
    "dict": dict,
    "divmod": divmod,
    "enumerate": enumerate,
    "filter": filter,
    "float": float,
    "frozenset": frozenset,
    "int": int,
    "isinstance": isinstance,
    "issubclass": issubclass,
    "len": len,
    "list": list,
    "map": map,
    "max": max,
    "min": min,
    "ord": ord,
    "pow": pow,
    "range": range,
    "repr": repr,
    "reversed": reversed,
    "round": round,
    "set": set,
    "slice": slice,
    "sorted": sorted,
    "str": str,
    "sum": sum,
    "tuple": tuple,
    "zip": zip,
    "json": json,
}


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
    # Prefix messages so downstream UI exports have consistent node context.
    existing[node_id] = f"[{node_id}] {message}"
    return {"logs": existing}


def _db_credentials(db_source: str | None):
    """Resolve Supabase URL, API key, and direct DB URL from .env. db_source is 'ai' | 'eng' | None."""
    if db_source == "ai":
        return (
            os.getenv("AI_SUPABASE_URL") or os.getenv("SUPABASE_URL"),
            os.getenv("AI_SUPABASE_API_KEY") or os.getenv("SUPABASE_API_KEY"),
            os.getenv("AI_DATABASE_URL") or os.getenv("AI_SUPABASE_DB_URL") or os.getenv("DATABASE_URL") or os.getenv("SUPABASE_DB_URL"),
        )
    if db_source == "eng":
        return (
            os.getenv("ENG_SUPABASE_URL"),
            os.getenv("ENG_SUPABASE_API_KEY"),
            os.getenv("ENG_DATABASE_URL") or os.getenv("ENG_SUPABASE_DB_URL"),
        )
    return (
        os.getenv("SUPABASE_URL"),
        os.getenv("SUPABASE_API_KEY"),
        os.getenv("DATABASE_URL") or os.getenv("SUPABASE_DB_URL"),
    )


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
        if not config.input_keys or not config.output_keys:
            msg = "Transform node requires at least one input_key and output_key."
            logger.error("[%s] %s", node_def.id, msg)
            return {"error": msg}

        if len(config.input_keys) != len(config.output_keys):
            msg = "Transform node input_keys and output_keys must have the same length."
            logger.error("[%s] %s", node_def.id, msg)
            return {"error": msg}

        patch: Dict[str, Dict[str, Any]] = {"data": {}}

        for src_key, dst_key in zip(config.input_keys, config.output_keys):
            input_val = _get(state, src_key)

            # TODO: replace eval with a safe expression evaluator (e.g. simpleeval)
            # Put `input` in globals: list/dict/set comprehensions and generator
            # expressions look up free variables in the global namespace under eval(),
            # so locals-only {"input": ...} raises NameError: name 'input' is not defined.
            try:
                result = eval(  # noqa: S307
                    config.expression,
                    {"__builtins__": _TRANSFORM_EVAL_BUILTINS, "input": input_val},
                    {},
                )
            except Exception as exc:
                logger.error("[%s] transform eval failed for key '%s': %s", node_def.id, src_key, exc)
                return {"error": str(exc)}

            logger.debug("[%s] transform %s -> %s", node_def.id, src_key, dst_key)
            patch["data"][dst_key] = result

        return patch

    return transform_node


# ---------------------------------------------------------------------------
# 3. LLM Node — calls OpenAI, writes response to state
# ---------------------------------------------------------------------------

def build_llm_node(node_def: NodeDefinition) -> Callable:
    config = LLMNodeConfig(**node_def.config)

    def llm_node(state: WorkflowState) -> Dict:
        def _truncate(s: str | None, limit: int) -> str:
            if not s or limit <= 0:
                return ""
            s = str(s)
            return s if len(s) <= limit else (s[:limit] + "…")

        def _selected_model() -> str:
            by_mode = config.model_by_mode or {}
            if config.mode == "text":
                return by_mode.get("text_model") or config.model
            if config.mode == "vision":
                return by_mode.get("vision_model") or config.model
            return by_mode.get("image_generation_model") or config.model

        def _model_supports_mode(model_name: str, mode: str) -> bool:
            m = (model_name or "").strip().lower()
            if not m:
                return False
            if mode == "image_generation":
                return m.startswith(("gpt-image-", "gpt-4o", "gemini-", "imagen-"))
            return m.startswith(("gpt-", "o1", "o3", "o4"))

        def _parse_json_object(text: str) -> dict[str, Any]:
            raw = (text or "").strip()
            if not raw:
                return {}
            try:
                parsed = json.loads(raw)
                return parsed if isinstance(parsed, dict) else {}
            except json.JSONDecodeError:
                pass
            fence = re.search(r"```(?:json)?\s*([\s\S]*?)\s*```", raw, flags=re.IGNORECASE)
            if fence:
                try:
                    parsed = json.loads(fence.group(1))
                    return parsed if isinstance(parsed, dict) else {}
                except json.JSONDecodeError:
                    return {}
            return {}

        def _vision_batch_image_groups(images_raw: list[Any]) -> list[list[dict[str, Any]]]:
            """Group images for batched vision; each group is chunked separately."""
            dicts = [img for img in images_raw if isinstance(img, dict)]
            group_key = (config.vision_batch_group_key or "").strip()
            if not group_key:
                return [dicts] if dicts else []

            buckets: dict[str, list[dict[str, Any]]] = {}
            for img in dicts:
                bucket_key = str(img.get(group_key, "")).strip().lower()
                buckets.setdefault(bucket_key, []).append(img)

            group_order = config.vision_batch_group_order or []
            ordered_groups: list[list[dict[str, Any]]] = []
            seen: set[str] = set()
            for raw_key in group_order:
                bucket_key = str(raw_key).strip().lower()
                if bucket_key in buckets:
                    ordered_groups.append(buckets[bucket_key])
                    seen.add(bucket_key)
            for bucket_key, group_images in buckets.items():
                if bucket_key not in seen:
                    ordered_groups.append(group_images)
            return ordered_groups

        def _vision_http_ref_reachable(url: str) -> bool:
            """
            Cheap preflight so one dead CMS URL (OpenAI 404 download) does not
            fail the entire hotel vision batch. Data URLs / files are not checked.
            """
            try:
                with requests.get(url, timeout=30, stream=True) as resp:
                    if resp.status_code != 200:
                        return False
                    ctype = (resp.headers.get("content-type") or "").split(";")[0].strip().lower()
                    # Many CDNs serve images as octet-stream; only reject obvious non-media HTML errors.
                    if ctype.startswith("text/html"):
                        return False
                    return True
            except Exception:
                return False

        def _run_batched_vision(prompt_template: str, model_name: str) -> tuple[str, int, dict[str, Any] | None]:
            images_raw = _get(state, config.vision_images_key or "")
            if not isinstance(images_raw, list) or not images_raw:
                raise ValueError(
                    f"LLM node '{node_def.id}' vision batching requires a non-empty list at '{config.vision_images_key}'."
                )

            batch_size = int(config.vision_batch_size or 20)
            all_analyses: list[dict[str, Any]] = []
            total_duration = 0
            agg_usage: dict[str, Any] | None = None
            image_groups = _vision_batch_image_groups(images_raw)
            group_key = (config.vision_batch_group_key or "").strip()
            skipped_unreachable = 0

            for group_images in image_groups:
                group_label = ""
                if group_key and group_images:
                    group_label = str(group_images[0].get(group_key, "")).strip().lower()

                for batch_start in range(0, len(group_images), batch_size):
                    batch = group_images[batch_start : batch_start + batch_size]
                    if not batch:
                        continue

                    # Drop unreachable http(s) refs before calling OpenAI — a single
                    # Upstream 404 aborts the whole Responses API call (tokens=0).
                    usable: list[tuple[dict[str, Any], str]] = []
                    for img in batch:
                        normalized = _normalize_image_value(img.get("image_url"))
                        if not normalized:
                            continue
                        if (
                            (normalized.startswith("http://") or normalized.startswith("https://"))
                            and not _vision_input_is_file(normalized)
                            and not _vision_http_ref_reachable(normalized)
                        ):
                            skipped_unreachable += 1
                            logger.warning(
                                "[%s] skipping unreachable vision image (%s): %s",
                                node_def.id,
                                group_label or "-",
                                normalized[:200],
                            )
                            continue
                        usable.append((img, normalized))

                    if not usable:
                        continue

                    batch_indexed = json.dumps(
                        [
                            {
                                **img,
                                "key": f"img_{i}",
                            }
                            for i, (img, _) in enumerate(usable)
                        ],
                        indent=2,
                    )
                    batch_urls = [url for _, url in usable]

                    batch_prompt = prompt_template
                    if "{{images_indexed}}" in batch_prompt:
                        batch_prompt = batch_prompt.replace("{{images_indexed}}", batch_indexed)
                    if config.input_key:
                        input_val = _get(state, config.input_key)
                        batch_prompt = batch_prompt.replace("{{input}}", str(input_val or ""))
                    for key in config.input_keys:
                        if key == "images_indexed":
                            continue
                        value = _get(state, key)
                        batch_prompt = batch_prompt.replace("{{" + key + "}}", "" if value is None else str(value))

                    result, duration_ms, usage = _run_with_responses_api_vision(batch_prompt, model_name, batch_urls)
                    total_duration += duration_ms
                    if usage is not None:
                        if agg_usage is None:
                            agg_usage = {}
                        for field in ("input_tokens", "output_tokens", "total_tokens"):
                            val = _read_usage_field(usage, field)
                            if val is not None:
                                agg_usage[field] = int(agg_usage.get(field, 0) or 0) + int(val)

                    parsed = _parse_json_object(result)
                    analyses = parsed.get("analyses", [])
                    if isinstance(analyses, list):
                        all_analyses.extend([a for a in analyses if isinstance(a, dict)])

                    logger.info(
                        "[%s] vision_batch group=%s batch_start=%d batch_size=%d usable=%d analyses=%d duration_ms=%d",
                        node_def.id,
                        group_label or "-",
                        batch_start,
                        len(batch),
                        len(usable),
                        len(analyses) if isinstance(analyses, list) else 0,
                        duration_ms,
                    )

            if skipped_unreachable:
                logger.warning(
                    "[%s] skipped %d unreachable vision image(s) before OpenAI",
                    node_def.id,
                    skipped_unreachable,
                )

            if not all_analyses:
                raise ValueError(
                    f"LLM node '{node_def.id}' vision batching returned no analyses"
                    + (
                        f" ({skipped_unreachable} image URL(s) unreachable / 404)."
                        if skipped_unreachable
                        else "."
                    )
                )

            merged = json.dumps({"analyses": all_analyses})
            return merged, total_duration, agg_usage

        def _render_prompt() -> str:
            input_val = _get(state, config.input_key) if config.input_key else None
            if config.input_key and input_val is None:
                logger.warning("[%s] input_key '%s' not found in state", node_def.id, config.input_key)

            prompt = config.prompt_template
            if config.input_key:
                prompt = prompt.replace("{{input}}", str(input_val or ""))
            for key in config.input_keys:
                value = _get(state, key)
                placeholder = "{{" + key + "}}"
                prompt = prompt.replace(placeholder, "" if value is None else str(value))
            return prompt

        def _normalize_image_value(value: Any) -> str | None:
            if value is None:
                return None
            if not isinstance(value, str):
                value = str(value)
            s = value.strip()
            if not s:
                return None
            if (
                s.startswith("http://")
                or s.startswith("https://")
                or s.startswith("data:image/")
                or s.startswith("data:application/pdf")
                or s.startswith("data:application/msword")
                or s.startswith(
                    "data:application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                )
            ):
                return s
            # Accept raw base64 payloads and convert to data URL.
            compact = re.sub(r"\s+", "", s)
            try:
                base64.b64decode(compact, validate=True)
                return f"data:image/png;base64,{compact}"
            except Exception:
                return None

        def _normalize_image_values(value: Any) -> list[str]:
            """
            Normalize an image input into a list of usable image references.
            Accepts:
            - single string (http(s), data URL, or raw base64)
            - list/tuple of strings (or mixed values convertible to strings)
            """
            if value is None:
                return []
            if isinstance(value, (list, tuple)):
                out: list[str] = []
                for item in value:
                    normalized = _normalize_image_value(item)
                    if normalized:
                        out.append(normalized)
                return out
            normalized = _normalize_image_value(value)
            return [normalized] if normalized else []

        def _collect_image_urls() -> list[str]:
            urls: list[str] = []
            seen: set[str] = set()
            for key in config.image_input_keys:
                for normalized in _normalize_image_values(_get(state, key)):
                    if normalized not in seen:
                        urls.append(normalized)
                        seen.add(normalized)
            return urls

        def _normalize_image_value_to_uploadable(normalized: str) -> io.BytesIO:
            """Build a file-like object for OpenAI Images API edits from a data URL or http(s) URL."""
            if normalized.startswith("data:"):
                try:
                    header, b64part = normalized.split(",", 1)
                    raw = base64.b64decode(re.sub(r"\s+", "", b64part))
                except Exception as exc:
                    raise ValueError(f"Invalid data URL image: {exc}") from exc
                if "image/jpeg" in header.lower():
                    ext = "jpg"
                elif "image/webp" in header.lower():
                    ext = "webp"
                else:
                    ext = "png"
                bio = io.BytesIO(raw)
                bio.name = f"input.{ext}"  # type: ignore[attr-defined]
                bio.seek(0)
                return bio
            if normalized.startswith("http://") or normalized.startswith("https://"):
                r = requests.get(normalized, timeout=120)
                r.raise_for_status()
                bio = io.BytesIO(r.content)
                bio.name = "input.png"  # type: ignore[attr-defined]
                bio.seek(0)
                return bio
            raise ValueError("Unsupported image reference for images.edit (need data URL or http(s))")

        def _normalize_image_value_to_bytes(normalized: str) -> tuple[bytes, str]:
            """
            Convert a normalized image reference into raw bytes + mime_type.
            Supports:
            - data URLs: data:image/<type>;base64,...
            - http(s) URLs
            """
            if normalized.startswith("data:"):
                try:
                    header, b64part = normalized.split(",", 1)
                    raw = base64.b64decode(re.sub(r"\s+", "", b64part))
                except Exception as exc:
                    raise ValueError(f"Invalid data URL image: {exc}") from exc
                mime = "image/png"
                m = re.search(r"^data:([^;]+);base64$", header.strip(), flags=re.IGNORECASE)
                if m and m.group(1):
                    mime = m.group(1).strip().lower()
                return raw, mime
            if normalized.startswith("http://") or normalized.startswith("https://"):
                r = requests.get(normalized, timeout=120)
                r.raise_for_status()
                mime = (r.headers.get("content-type") or "image/png").split(";")[0].strip().lower()
                return r.content, (mime or "image/png")
            raise ValueError("Unsupported image reference (need data URL or http(s))")

        def _run_text_with_chatopenai(prompt: str, model_name: str) -> tuple[Any, int, dict[str, Any] | None]:
            from langchain_openai import ChatOpenAI
            from langchain_core.messages import HumanMessage, SystemMessage

            messages = []
            if config.system_prompt:
                messages.append(SystemMessage(content=config.system_prompt))
            messages.append(HumanMessage(content=prompt))

            llm = ChatOpenAI(
                model=model_name,
                temperature=config.temperature,
                max_tokens=config.max_tokens,
            )
            t0 = time.perf_counter()
            response = llm.invoke(messages)
            duration = int((time.perf_counter() - t0) * 1000)
            usage: dict[str, Any] | None = None
            try:
                usage = getattr(response, "usage_metadata", None)
            except Exception:
                usage = None
            return response.content, duration, usage

        def _run_with_responses_api_vision(prompt: str, model_name: str, image_urls: list[str]) -> tuple[str, int, dict[str, Any] | None]:
            from openai import OpenAI

            client = OpenAI()
            content: list[dict[str, Any]] = [{"type": "input_text", "text": prompt}]
            for image_url in image_urls:
                content.append(_vision_content_part(image_url, config.image_detail))
            response_input: list[dict[str, Any]] = []
            if config.system_prompt:
                response_input.append({
                    "role": "system",
                    "content": [{"type": "input_text", "text": config.system_prompt}],
                })
            response_input.append({"role": "user", "content": content})

            kwargs: Dict[str, Any] = {"model": model_name, "input": response_input}
            if config.max_tokens:
                kwargs["max_output_tokens"] = config.max_tokens
            t0 = time.perf_counter()
            response = client.responses.create(**kwargs)
            duration_ms = int((time.perf_counter() - t0) * 1000)
            text_out = getattr(response, "output_text", "") or ""
            usage = getattr(response, "usage", None)
            return text_out, duration_ms, usage

        def _run_with_gemini_image_generation(
            prompt: str,
            model_name: str,
            n: int,
            image_urls: list[str] | None = None,
        ) -> tuple[list[str], int, dict[str, Any] | None]:
            """
            Generate images using Google GenAI (Gemini) and return as data URLs.
            - Requires GEMINI_API_KEY or GOOGLE_API_KEY in env.
            - The SDK does not reliably support "number_of_images" for gemini-2.5-flash-image,
              so we loop n times.
            """
            from google import genai  # type: ignore
            from google.genai import types  # type: ignore

            api_key = (os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY") or "").strip()
            if not api_key:
                raise ValueError("Missing GEMINI_API_KEY (or GOOGLE_API_KEY) for Gemini image generation.")

            client = genai.Client(api_key=api_key)

            # Best-effort aspect ratio support if provided in state under common keys.
            # (We keep this conservative; prompt text still includes the user's preference.)
            aspect_ratio = None
            try:
                ar = _get(state, "aspect_ratio")
                if isinstance(ar, str) and ar.strip():
                    aspect_ratio = ar.strip()
            except Exception:
                aspect_ratio = None

            cfg_kwargs: dict[str, Any] = {
                "response_modalities": ["IMAGE"],
            }
            if aspect_ratio:
                try:
                    cfg_kwargs["image_config"] = types.ImageConfig(aspect_ratio=aspect_ratio)
                except Exception:
                    pass

            gen_config = types.GenerateContentConfig(**cfg_kwargs)

            # Prepare multimodal inputs (optional reference images).
            # Gemini doesn't have an explicit "system" role in this path; fold system_prompt
            # into the user prompt so art direction/compliance isn't dropped.
            effective_prompt = _prompt_for_images_api(prompt)
            parts: list[Any] = [effective_prompt]
            if image_urls:
                for u in image_urls:
                    try:
                        raw, mime = _normalize_image_value_to_bytes(u)
                        parts.append(types.Part.from_bytes(data=raw, mime_type=mime))
                    except Exception:
                        # If an image is malformed, skip it rather than failing the whole node.
                        continue

            t0 = time.perf_counter()
            out_images: list[str] = []
            # Accumulate per-call usage_metadata across the n iterations so the
            # caller can record a single combined usage event for the node.
            agg_usage: dict[str, Any] = {
                "prompt_token_count": 0,
                "candidates_token_count": 0,
                "total_token_count": 0,
                "cached_content_token_count": 0,
                "prompt_tokens_details": [],
                "candidates_tokens_details": [],
            }
            for _ in range(max(1, min(10, int(n)))):
                resp = client.models.generate_content(
                    model=model_name,
                    contents=parts,
                    config=gen_config,
                )

                # Aggregate token usage if the SDK surfaces it.
                try:
                    um = getattr(resp, "usage_metadata", None)
                    if um is not None:
                        for k in (
                            "prompt_token_count",
                            "candidates_token_count",
                            "total_token_count",
                            "cached_content_token_count",
                        ):
                            v = getattr(um, k, None)
                            if v is not None:
                                agg_usage[k] += int(v)
                        for k in ("prompt_tokens_details", "candidates_tokens_details"):
                            v = getattr(um, k, None)
                            if v:
                                try:
                                    agg_usage[k].extend(list(v))
                                except Exception:
                                    pass
                except Exception:
                    pass

                # Extract inline image bytes from response parts.
                found = False
                for cand in getattr(resp, "candidates", []) or []:
                    content = getattr(cand, "content", None)
                    cand_parts = getattr(content, "parts", None) if content is not None else None
                    for part in cand_parts or []:
                        inline = getattr(part, "inline_data", None)
                        if not inline:
                            continue
                        data = getattr(inline, "data", None)
                        mime = getattr(inline, "mime_type", None) or "image/png"
                        if isinstance(data, (bytes, bytearray)):
                            b64 = base64.b64encode(bytes(data)).decode("utf-8")
                            out_images.append(f"data:{mime};base64,{b64}")
                            found = True
                            break
                        if isinstance(data, str) and data:
                            # Some SDK versions may return base64 as str already.
                            out_images.append(f"data:{mime};base64,{data}")
                            found = True
                            break
                    if found:
                        break

                if not found:
                    # Fallback: try resp.parts (some SDK variants expose top-level parts)
                    for part in getattr(resp, "parts", []) or []:
                        inline = getattr(part, "inline_data", None)
                        if not inline:
                            continue
                        data = getattr(inline, "data", None)
                        mime = getattr(inline, "mime_type", None) or "image/png"
                        if isinstance(data, (bytes, bytearray)):
                            b64 = base64.b64encode(bytes(data)).decode("utf-8")
                            out_images.append(f"data:{mime};base64,{b64}")
                            found = True
                            break
                        if isinstance(data, str) and data:
                            out_images.append(f"data:{mime};base64,{data}")
                            found = True
                            break

                if not found:
                    raise ValueError("Gemini image generation returned no image data.")

            duration_ms = int((time.perf_counter() - t0) * 1000)
            return out_images, duration_ms, agg_usage

        def _run_with_responses_api_image_generation(
            prompt: str,
            model_name: str,
            image_urls: list[str] | None = None,
        ) -> tuple[list[str], int, dict[str, Any] | None]:
            from openai import OpenAI

            client = OpenAI()
            response_input: list[dict[str, Any]] = []
            if config.system_prompt:
                response_input.append({
                    "role": "system",
                    "content": [{"type": "input_text", "text": config.system_prompt}],
                })
            user_content: list[dict[str, Any]] = []
            if image_urls:
                for image_url in image_urls:
                    user_content.append({
                        "type": "input_image",
                        "image_url": image_url,
                        "detail": config.image_detail,
                    })
            user_content.append({"type": "input_text", "text": prompt})
            response_input.append({"role": "user", "content": user_content})

            # Build the image_generation tool config. Only forward keys the
            # caller actually set, so we don't override the API's "auto"
            # defaults with stale values from older saved workflows.
            tool_cfg: dict[str, Any] = {"type": "image_generation"}
            if config.image_quality:
                tool_cfg["quality"] = config.image_quality
            if config.image_size:
                tool_cfg["size"] = config.image_size
            if config.image_background:
                tool_cfg["background"] = config.image_background

            t0 = time.perf_counter()
            response = client.responses.create(
                model=model_name,
                input=response_input,
                tools=[tool_cfg],
            )
            duration_ms = int((time.perf_counter() - t0) * 1000)
            usage = getattr(response, "usage", None)

            images: list[str] = []
            for item in getattr(response, "output", []) or []:
                if getattr(item, "type", None) != "image_generation_call":
                    continue
                result = getattr(item, "result", None)
                if isinstance(result, str) and result:
                    images.append(f"data:image/png;base64,{result}")
                elif isinstance(result, list):
                    for value in result:
                        if isinstance(value, str) and value:
                            images.append(f"data:image/png;base64,{value}")
            return images, duration_ms, usage

        def _prompt_for_images_api(rendered_user_prompt: str) -> str:
            """
            OpenAI Images API (edit/generate) accepts a single prompt string only.
            Fold optional system_prompt into that prompt so art direction is not dropped.
            """
            sys_part = (config.system_prompt or "").strip()
            user_part = (rendered_user_prompt or "").strip()
            if sys_part and user_part:
                return f"{sys_part}\n\n{user_part}"
            return sys_part or user_part

        def _run_with_images_api_generation(
            prompt: str,
            model_name: str,
            n: int,
            reference_image: io.BytesIO | None = None,
            *,
            want_raw_base64: bool = False,
        ) -> tuple[list[str], int, dict[str, Any] | None]:
            from openai import OpenAI

            client = OpenAI()
            n = max(1, min(10, int(n)))

            # Build kwargs from optional config to avoid overriding API defaults
            # when the caller left a field unset. "auto" is a legal SDK value
            # for size/quality/background, so we forward it directly when set.
            extra_kwargs: dict[str, Any] = {}
            size_val = (config.image_size or "1024x1024").strip() or "1024x1024"
            extra_kwargs["size"] = size_val
            if config.image_quality:
                extra_kwargs["quality"] = config.image_quality
            if config.image_background:
                extra_kwargs["background"] = config.image_background

            t0 = time.perf_counter()
            if reference_image is not None:
                reference_image.seek(0)
                response = client.images.edit(
                    model=model_name,
                    image=reference_image,
                    prompt=prompt,
                    n=n,
                    **extra_kwargs,
                )
            else:
                response = client.images.generate(
                    model=model_name,
                    prompt=prompt,
                    n=n,
                    **extra_kwargs,
                )
            duration_ms = int((time.perf_counter() - t0) * 1000)
            images: list[str] = []
            for item in getattr(response, "data", []) or []:
                b64 = getattr(item, "b64_json", None)
                if isinstance(b64, str) and b64:
                    images.append(b64 if want_raw_base64 else f"data:image/png;base64,{b64}")
            usage = getattr(response, "usage", None)
            return images, duration_ms, usage

        def _maybe_upload_images_to_supabase(images_data_urls: list[str]) -> list[str]:
            """
            If configured, upload generated PNGs to Supabase Storage and return URLs.
            Falls back to returning the original data URLs on any config/dependency error.
            """
            # Default to URLs when Supabase is configured, to avoid holding large base64 blobs in memory/state.
            default_fmt = "data_url"
            if (
                (os.getenv("SUPABASE_URL") and os.getenv("SUPABASE_API_KEY"))
                or (os.getenv("AI_SUPABASE_URL") and os.getenv("AI_SUPABASE_API_KEY"))
            ):
                default_fmt = "supabase_signed_url"
            fmt = (config.image_output_format or default_fmt).strip().lower()
            if fmt == "data_url":
                return images_data_urls

            # Backend already uses AI_* env vars for Supabase; fall back to non-AI names if present.
            supabase_url = os.getenv("AI_SUPABASE_URL") or os.getenv("SUPABASE_URL")
            supabase_key = os.getenv("AI_SUPABASE_API_KEY") or os.getenv("SUPABASE_API_KEY")
            if not supabase_url or not supabase_key:
                logger.warning("[%s] image_upload skipped (missing SUPABASE_URL/SUPABASE_API_KEY)", node_def.id)
                return images_data_urls

            bucket = (config.supabase_bucket or os.getenv("SUPABASE_STORAGE_BUCKET") or "bergauto_generated_assets").strip()
            prefix = (config.supabase_prefix or os.getenv("SUPABASE_STORAGE_PREFIX") or "generated").strip().strip("/")
            expires_in = int(os.getenv("SUPABASE_SIGNED_URL_EXPIRES_IN", "3600"))

            try:
                from supabase import create_client  # type: ignore
            except Exception as exc:
                logger.warning("[%s] image_upload skipped (supabase client missing): %s", node_def.id, exc)
                return images_data_urls

            try:
                sb = create_client(supabase_url, supabase_key)
                storage = sb.storage.from_(bucket)
            except Exception as exc:
                logger.warning("[%s] image_upload skipped (supabase init failed): %s", node_def.id, exc)
                return images_data_urls

            run_id = ""
            try:
                run_id = str((state.get("meta", {}) or {}).get("run_id") or "")
            except Exception:
                run_id = ""

            uploaded: list[str] = []
            for i, data_url in enumerate(images_data_urls):
                try:
                    if not isinstance(data_url, str) or not data_url:
                        uploaded.append(data_url)
                        continue

                    # Accept either:
                    # - data:image/...;base64,<b64>
                    # - raw base64 string (preferred internally to avoid allocating "data:image/..." prefixes)
                    # - already-URL values (pass through)
                    header = ""
                    b64part = ""
                    if data_url.startswith("data:"):
                        header, b64part = data_url.split(",", 1)
                        if "base64" not in header.lower():
                            uploaded.append(data_url)
                            continue
                    elif data_url.startswith("http://") or data_url.startswith("https://"):
                        uploaded.append(data_url)
                        continue
                    else:
                        b64part = data_url

                    raw = base64.b64decode(re.sub(r"\s+", "", b64part))

                    # Unique-ish object name; avoid user-provided strings.
                    ts = int(time.time() * 1000)
                    rid = run_id if run_id else "run"
                    obj_name = f"{prefix}/{rid}/{node_def.id}/{ts}_{i}_{uuid.uuid4().hex}.png"
                    storage.upload(
                        obj_name,
                        raw,
                        # Some supabase storage clients serialize file_options into HTTP headers,
                        # which require str/bytes values (not bool).
                        file_options={"content-type": "image/png", "upsert": "true"},
                    )

                    if fmt == "supabase_public_url":
                        url = storage.get_public_url(obj_name)
                        uploaded.append(url)
                    else:
                        signed = storage.create_signed_url(obj_name, expires_in=expires_in)
                        url = signed.get("signedURL") or signed.get("signedUrl") or signed.get("signed_url")
                        if not url:
                            # Worst-case: return object path so caller can debug.
                            uploaded.append(obj_name)
                        else:
                            uploaded.append(url)
                except Exception as exc:
                    logger.warning("[%s] image_upload failed for index=%d: %s", node_def.id, i, exc)
                    uploaded.append(data_url)
            return uploaded

        def _wants_url_outputs() -> bool:
            fmt = (config.image_output_format or "").strip().lower()
            return fmt in ("supabase_signed_url", "supabase_public_url")

        prompt = _render_prompt()
        model_name = _selected_model()
        limit = 5000
        logger.debug(
            "llm_prompt mode=%s model=%s prompt_len=%d system_len=%d template_len=%d "
            "input_key=%s input_keys=%s image_input_keys=%s system_prompt=%r prompt_template=%r user_prompt=%r",
            config.mode,
            model_name,
            len(prompt or ""),
            len(config.system_prompt or ""),
            len(config.prompt_template or ""),
            config.input_key,
            list(config.input_keys or []),
            list(config.image_input_keys or []),
            _truncate(config.system_prompt, limit),
            _truncate(config.prompt_template, limit),
            _truncate(prompt, limit),
        )
        # Persist prompts to eval logs so the UI can display them per run.
        try:
            meta = state.get("meta", {}) or {}
            run_id = meta.get("run_id")
            if run_id:
                insert_log_event(
                    run_id=str(run_id),
                    level="info",
                    message=f"llm_prompt mode={config.mode} model={model_name}",
                    node_id=meta.get("node_id") or node_def.id,
                    node_type=meta.get("node_type") or "llm",
                    payload={
                        "kind": "llm_prompt",
                        "mode": config.mode,
                        "model": model_name,
                        "prompt_template": _truncate(config.prompt_template, limit),
                        "user_prompt": _truncate(prompt, limit),
                        "system_prompt": _truncate(config.system_prompt, limit) if config.system_prompt else None,
                        "input_key": config.input_key,
                        "input_keys": list(config.input_keys or []),
                        "image_input_keys": list(config.image_input_keys or []),
                    },
                )
        except Exception:
            pass
        if not _model_supports_mode(model_name, config.mode):
            return {
                "error": (
                    f"LLM node '{node_def.id}' mode={config.mode} has unsupported model '{model_name}'. "
                    "Adjust model or model_by_mode."
                )
            }
        try:
            if config.mode == "text":
                result, duration_ms, usage = _run_text_with_chatopenai(prompt, model_name)
                _record_usage(state, model_name, usage)
                logger.info(
                    "llm_call mode=%s model=%s duration_ms=%d output_key=%s",
                    config.mode,
                    model_name,
                    duration_ms,
                    config.output_key,
                )
                return _patch(config.output_key, result)

            if config.mode == "vision":
                if config.vision_batch_size and config.vision_images_key:
                    result, duration_ms, usage = _run_batched_vision(config.prompt_template, model_name)
                    _record_usage(state, model_name, usage)
                    logger.info(
                        "llm_call mode=%s model=%s duration_ms=%d batched_vision=1 batch_size=%d output_key=%s",
                        config.mode,
                        model_name,
                        duration_ms,
                        config.vision_batch_size,
                        config.output_key,
                    )
                    return _patch(config.output_key, result)

                image_urls = _collect_image_urls()
                if not image_urls:
                    return {"error": f"LLM node '{node_def.id}' mode=vision requires at least one valid image_input_key value."}
                result, duration_ms, usage = _run_with_responses_api_vision(prompt, model_name, image_urls)
                _record_usage(state, model_name, usage)
                logger.info(
                    "llm_call mode=%s model=%s duration_ms=%d images=%d output_key=%s",
                    config.mode,
                    model_name,
                    duration_ms,
                    len(image_urls),
                    config.output_key,
                )
                return _patch(config.output_key, result)

            n_raw = config.image_generation_n
            n_requested = max(1, min(10, int(n_raw))) if n_raw is not None else 1

            ref_urls = _collect_image_urls()
            reference_file: io.BytesIO | None = None
            if ref_urls and model_name.strip().lower().startswith("gpt-image-"):
                try:
                    reference_file = _normalize_image_value_to_uploadable(ref_urls[0])
                except Exception as exc:
                    logger.warning(
                        "[%s] image_generation: could not load reference image for edits, falling back to generate: %s",
                        node_def.id,
                        exc,
                    )

            if model_name.strip().lower().startswith("gpt-image-"):
                images_prompt = _prompt_for_images_api(prompt)
                logger.info(
                    "[%s] image_generation images API: n=%d reference=%s",
                    node_def.id,
                    n_requested,
                    bool(reference_file),
                )
                images, duration_ms, usage = _run_with_images_api_generation(
                    images_prompt,
                    model_name,
                    n_requested,
                    reference_file,
                    want_raw_base64=_wants_url_outputs() or (config.image_output_format is None),
                )
                _record_usage(state, model_name, usage, image_count=len(images))
            elif model_name.strip().lower().startswith("gemini-"):
                images, duration_ms, usage = _run_with_gemini_image_generation(
                    prompt,
                    model_name,
                    n_requested,
                    image_urls=ref_urls if ref_urls else None,
                )
                _record_usage(state, model_name, usage, provider="google", image_count=len(images))
            else:
                images, duration_ms, usage = _run_with_responses_api_image_generation(
                    prompt,
                    model_name,
                    image_urls=ref_urls if ref_urls else None,
                )
                _record_usage(state, model_name, usage, image_count=len(images))
            image_key = (config.image_output_key or "").strip() or config.output_key
            images = _maybe_upload_images_to_supabase(images)
            logger.info(
                "llm_call mode=%s model=%s duration_ms=%d generated_images=%d output_key=%s",
                config.mode,
                model_name,
                duration_ms,
                len(images),
                image_key,
            )
            return _patch(image_key, images)
        except Exception as exc:
            logger.error("[%s] LLM call failed: %s", node_def.id, exc)
            return {"error": str(exc)}

    return llm_node


def _read_usage_field(usage: Any, *names: str) -> Any:
    """Read the first present attribute/key from `usage` for either object or dict shapes."""
    if usage is None:
        return None
    if isinstance(usage, dict):
        for n in names:
            if n in usage and usage[n] is not None:
                return usage[n]
        return None
    for n in names:
        v = getattr(usage, n, None)
        if v is not None:
            return v
    return None


def _extract_token_breakdown(usage: Any, *, provider: str) -> dict[str, int | None]:
    """
    Normalize a provider usage object into a flat token breakdown.

    Returns dict with keys:
      prompt_tokens, completion_tokens, total_tokens, cached_tokens,
      text_input_tokens, text_output_tokens,
      image_input_tokens, image_output_tokens.

    Handles:
      - OpenAI Responses API:  input_tokens, output_tokens,
        input_tokens_details.{image_tokens,cached_tokens,text_tokens},
        output_tokens_details.{image_tokens,text_tokens}
      - OpenAI Chat Completions: prompt_tokens, completion_tokens,
        prompt_tokens_details, completion_tokens_details
      - Google GenAI: prompt_token_count, candidates_token_count,
        total_token_count, cached_content_token_count,
        prompt_tokens_details / candidates_tokens_details lists.
    """

    out: dict[str, int | None] = {
        "prompt_tokens": None,
        "completion_tokens": None,
        "total_tokens": None,
        "cached_tokens": None,
        "text_input_tokens": None,
        "text_output_tokens": None,
        "image_input_tokens": None,
        "image_output_tokens": None,
    }
    if usage is None:
        return out

    if provider == "google":
        pt = _read_usage_field(usage, "prompt_token_count", "input_tokens", "prompt_tokens")
        ct = _read_usage_field(usage, "candidates_token_count", "output_tokens", "completion_tokens")
        tt = _read_usage_field(usage, "total_token_count", "total_tokens")
        cached = _read_usage_field(usage, "cached_content_token_count", "cached_tokens")
        # Gemini image models bill image output at a separate rate. The SDK
        # surfaces per-modality counts via *_tokens_details lists, e.g.
        # [{"modality": "IMAGE", "token_count": 1290}].
        img_out = _sum_modality_tokens(
            _read_usage_field(usage, "candidates_tokens_details", "output_tokens_details"),
            "IMAGE",
        )
        img_in = _sum_modality_tokens(
            _read_usage_field(usage, "prompt_tokens_details", "input_tokens_details"),
            "IMAGE",
        )
        out["prompt_tokens"] = _to_int(pt)
        out["completion_tokens"] = _to_int(ct)
        out["total_tokens"] = _to_int(tt)
        out["cached_tokens"] = _to_int(cached)
        out["image_output_tokens"] = img_out
        out["image_input_tokens"] = img_in
        if out["prompt_tokens"] is not None:
            out["text_input_tokens"] = max(
                0,
                out["prompt_tokens"] - (img_in or 0) - (out["cached_tokens"] or 0),
            )
        if out["completion_tokens"] is not None:
            out["text_output_tokens"] = max(
                0,
                out["completion_tokens"] - (img_out or 0),
            )
        return out

    # OpenAI (chat completions or responses API)
    pt = _read_usage_field(usage, "input_tokens", "prompt_tokens")
    ct = _read_usage_field(usage, "output_tokens", "completion_tokens")
    tt = _read_usage_field(usage, "total_tokens")
    in_details = _read_usage_field(usage, "input_tokens_details", "prompt_tokens_details")
    out_details = _read_usage_field(usage, "output_tokens_details", "completion_tokens_details")

    cached = _read_usage_field(in_details, "cached_tokens") if in_details is not None else None
    if cached is None:
        cached = _read_usage_field(usage, "cached_tokens")

    img_in = _read_usage_field(in_details, "image_tokens") if in_details is not None else None
    img_out = _read_usage_field(out_details, "image_tokens") if out_details is not None else None

    # Some SDKs expose `text_tokens` directly on details; otherwise infer.
    text_in_detail = _read_usage_field(in_details, "text_tokens") if in_details is not None else None
    text_out_detail = _read_usage_field(out_details, "text_tokens") if out_details is not None else None

    out["prompt_tokens"] = _to_int(pt)
    out["completion_tokens"] = _to_int(ct)
    out["total_tokens"] = _to_int(tt)
    out["cached_tokens"] = _to_int(cached)
    out["image_input_tokens"] = _to_int(img_in)
    out["image_output_tokens"] = _to_int(img_out)

    if text_in_detail is not None:
        out["text_input_tokens"] = _to_int(text_in_detail)
    elif out["prompt_tokens"] is not None:
        out["text_input_tokens"] = max(
            0,
            out["prompt_tokens"] - (out["image_input_tokens"] or 0) - (out["cached_tokens"] or 0),
        )

    if text_out_detail is not None:
        out["text_output_tokens"] = _to_int(text_out_detail)
    elif out["completion_tokens"] is not None:
        out["text_output_tokens"] = max(
            0,
            out["completion_tokens"] - (out["image_output_tokens"] or 0),
        )

    return out


def _to_int(v: Any) -> int | None:
    if v is None:
        return None
    try:
        return int(v)
    except Exception:
        return None


def _sum_modality_tokens(details: Any, modality: str) -> int | None:
    """Sum token_count fields from a list of modality detail entries (Gemini)."""
    if details is None:
        return None
    items: list[Any] = []
    if isinstance(details, list):
        items = details
    else:
        # Some SDKs return iterables of pydantic models.
        try:
            items = list(details)
        except Exception:
            return None
    total = 0
    matched = False
    for it in items:
        m = _read_usage_field(it, "modality")
        if m is None:
            continue
        mstr = str(getattr(m, "name", m)).upper()
        if mstr != modality.upper():
            continue
        cnt = _read_usage_field(it, "token_count", "tokens")
        if cnt is None:
            continue
        try:
            total += int(cnt)
            matched = True
        except Exception:
            continue
    return total if matched else None


def _record_usage(
    state: WorkflowState,
    model_name: str,
    usage: Any,
    *,
    provider: str = "openai",
    image_count: int | None = None,
) -> None:
    try:
        meta = state.get("meta", {}) or {}
        run_id = meta.get("run_id")
        if not run_id:
            return

        b = _extract_token_breakdown(usage, provider=provider)

        # Best-effort total when not provided explicitly.
        total = b["total_tokens"]
        if total is None and (b["prompt_tokens"] is not None or b["completion_tokens"] is not None):
            total = (b["prompt_tokens"] or 0) + (b["completion_tokens"] or 0)

        cost = insert_llm_usage_event(
            run_id=str(run_id),
            provider=provider,
            model=model_name,
            prompt_tokens=b["prompt_tokens"],
            completion_tokens=b["completion_tokens"],
            total_tokens=total,
            cached_tokens=b["cached_tokens"],
            text_input_tokens=b["text_input_tokens"],
            text_output_tokens=b["text_output_tokens"],
            image_input_tokens=b["image_input_tokens"],
            image_output_tokens=b["image_output_tokens"],
            image_count=image_count,
        )
        try:
            insert_log_event(
                run_id=str(run_id),
                level="info",
                message=(
                    f"llm_usage provider={provider} model={model_name} "
                    f"prompt_tokens={b['prompt_tokens']} completion_tokens={b['completion_tokens']} "
                    f"image_in={b['image_input_tokens']} image_out={b['image_output_tokens']} "
                    f"image_count={image_count} cost_usd={cost}"
                ),
                node_id=meta.get("node_id"),
                node_type=meta.get("node_type"),
            )
        except Exception:
            pass
    except Exception:
        return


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

    def _maybe_number(x: Any) -> Any:
        """
        Coerce numeric-looking values to float for comparisons.
        - Keeps non-numeric strings as-is (useful for 'contains').
        - Accepts comma decimal separators (e.g. "0,5").
        """
        if x is None:
            return None
        if isinstance(x, (int, float)):
            return x
        if isinstance(x, str):
            s = x.strip()
            if not s:
                return x
            s = s.replace(",", ".")
            try:
                return float(s)
            except Exception:
                return x
        return x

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

        a = value
        b = config.threshold
        if config.operator in ("gt", "lt", "eq", "neq"):
            a = _maybe_number(a)
            b = _maybe_number(b)
        result = op(a, b)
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


def build_database_node(node_def: NodeDefinition) -> Callable:
    config = DatabaseNodeConfig(**node_def.config)

    try:
        from supabase import create_client  # type: ignore
    except Exception:  # pragma: no cover
        create_client = None  # type: ignore

    def database_node(state: WorkflowState) -> Dict:
        supabase_url, supabase_key, _database_url = _db_credentials(config.db_source)

        if not config.output_key:
            msg = "Database node is missing 'output_key' in config."
            logger.error("[%s] %s", node_def.id, msg)
            return {"error": msg}

        # ── Table mode: Supabase client ──
        if not supabase_url or not supabase_key:
            msg = (
                "Supabase configuration missing. Set SUPABASE_URL and SUPABASE_API_KEY in .env, "
                "or for this node set AI DB/Eng DB and set AI_SUPABASE_URL/AI_SUPABASE_API_KEY or ENG_SUPABASE_URL/ENG_SUPABASE_API_KEY."
            )
            logger.error("[%s] %s", node_def.id, msg)
            return {"error": msg}

        if create_client is None:
            msg = "Supabase client library is not installed. Add 'supabase' to backend requirements."
            logger.error("[%s] %s", node_def.id, msg)
            return {"error": msg}

        if not config.table:
            msg = "Database node is missing 'table' in config when not using Query mode."
            logger.error("[%s] %s", node_def.id, msg)
            return {"error": msg}

        try:
            supabase = create_client(supabase_url, supabase_key)
        except Exception as exc:  # pragma: no cover - defensive
            logger.error("[%s] Failed to create Supabase client: %s", node_def.id, exc)
            return {"error": str(exc)}

        try:
            operation = config.operation or "select"
            query = supabase.table(config.table)

            if operation == "upsert":
                # Build row from value_columns/value_input_keys
                row: Dict[str, Any] = {}
                for col, key in zip(config.value_columns, config.value_input_keys):
                    if not col:
                        continue
                    row[col] = _get(state, key)
                if not row:
                    msg = (
                        "Database node upsert has no values to write. "
                        "Check value_columns and value_input_keys."
                    )
                    logger.error("[%s] %s", node_def.id, msg)
                    return {"error": msg}

                if config.on_conflict_columns:
                    on_conflict = ", ".join(config.on_conflict_columns)
                    query = query.upsert(row, on_conflict=on_conflict)
                else:
                    query = query.upsert(row)
            else:
                # Default: select/read rows
                if config.select_columns:
                    query = query.select(", ".join(config.select_columns))
                else:
                    query = query.select("*")

                for col, key in zip(config.filter_columns, config.filter_input_keys):
                    value = _get(state, key)
                    if value is not None:
                        query = query.eq(col, value)

                if config.limit is not None:
                    query = query.limit(config.limit)

            t0 = time.perf_counter()
            response = query.execute()
            duration_ms = int((time.perf_counter() - t0) * 1000)
        except Exception as exc:
            logger.error("[%s] Supabase query failed: %s", node_def.id, exc)
            return {"error": str(exc)}

        data = getattr(response, "data", None)
        if data is None:
            logger.warning("[%s] Supabase response missing 'data'; raw response: %s", node_def.id, response)
            return _patch(config.output_key, [])

        row_count = len(data) if isinstance(data, list) else 1
        logger.info(
            "db_query table=%s operation=%s duration_ms=%d rows=%d output_key=%s",
            config.table,
            operation,
            duration_ms,
            row_count,
            config.output_key,
        )
        return _patch(config.output_key, data)

    return database_node


# ---------------------------------------------------------------------------
# 7. API Node — HTTP GET/POST, sync (wait for response) or async (fire and continue)
# ---------------------------------------------------------------------------

def build_api_node(node_def: NodeDefinition) -> Callable:
    config = ApiNodeConfig(**node_def.config)

    def _render_template(template: str, data: Dict[str, Any]) -> str:
        """
        Very small helper to replace {{key}} placeholders with values from data.
        - Only supports flat keys (no dot paths).
        - Missing keys become empty strings.
        """
        rendered = template or ""
        for key, value in (data or {}).items():
            placeholder = "{{" + str(key) + "}}"
            if placeholder in rendered:
                rendered = rendered.replace(placeholder, "" if value is None else str(value))
        return rendered

    def _build_json_body_from_config(state: WorkflowState) -> Dict[str, Any]:
        """
        Build the JSON body for a POST request based on:
        - config.payload (template string, optional)
        - config.payload_mode (fallback when payload is empty)
        """
        import json

        # If an explicit payload template is provided, render and parse it.
        payload_str = (config.payload or "").strip()
        if payload_str:
            rendered = _render_template(payload_str, state.get("data", {}) or {})
            try:
                return json.loads(rendered)
            except Exception as exc:
                msg = f"API node payload is not valid JSON after template expansion: {exc}"
                logger.error("[%s] %s", node_def.id, msg)
                # Surface a hard error so the workflow run clearly fails.
                raise ValueError(msg)

        # No explicit payload: fall back based on payload_mode.
        mode = config.payload_mode or "full_input"
        if mode == "empty":
            return {}

        # Default / legacy behavior: send the current state.data dict.
        data = state.get("data", {}) or {}
        if not isinstance(data, dict):
            # Defensive: ensure we always send an object, never a scalar/array.
            logger.warning(
                "[%s] state.data is not a dict when building API payload; got %s",
                node_def.id,
                type(data),
            )
            return {}
        return data

    def _do_request(url: str, method: str, json_body: Dict[str, Any] | None = None) -> Dict[str, Any]:
        import requests
        t0 = time.perf_counter()
        if method.upper() == "GET":
            resp = requests.get(url, timeout=30)
        else:
            resp = requests.post(url, json=json_body or {}, timeout=30)
        try:
            body = resp.json()
        except Exception:
            body = resp.text
        duration_ms = int((time.perf_counter() - t0) * 1000)
        return {"status_code": resp.status_code, "body": body, "duration_ms": duration_ms}

    def api_node(state: WorkflowState) -> Dict:
        if not config.output_key:
            msg = "API node is missing 'output_key' in config."
            logger.error("[%s] %s", node_def.id, msg)
            return {"error": msg}
        if not config.url or not config.url.strip():
            msg = "API node is missing 'url' in config."
            logger.error("[%s] %s", node_def.id, msg)
            return {"error": msg}

        url = config.url.strip()
        method = config.method or "GET"
        if method.upper() == "POST":
            try:
                json_body = _build_json_body_from_config(state)
            except ValueError as exc:
                # Bubble up as a workflow error instead of crashing the process.
                return {"error": str(exc)}
        else:
            json_body = None

        if config.sync:
            try:
                result = _do_request(url, method, json_body)
                # Do not log request body (may contain sensitive data).
                logger.info(
                    "api_call method=%s url=%s status_code=%s duration_ms=%s output_key=%s",
                    method.upper(),
                    url,
                    result.get("status_code"),
                    result.get("duration_ms"),
                    config.output_key,
                )
                return _patch(config.output_key, result)
            except Exception as exc:
                logger.error("[%s] API request failed: %s", node_def.id, exc)
                return {"error": str(exc)}

        # Async: fire request in background, return immediately
        import threading
        def _fire():
            try:
                _do_request(url, method, json_body)
            except Exception as exc:
                logger.warning("[%s] API async request failed: %s", node_def.id, exc)

        threading.Thread(target=_fire, daemon=True).start()
        logger.debug("[%s] API node (async) sent request, workflow continuing", node_def.id)
        return _patch(config.output_key, {"status": "sent", "async": True})

    return api_node


# ---------------------------------------------------------------------------
# 8. wait_for_webhook Node — pause until resumed via callback
# ---------------------------------------------------------------------------

def build_wait_for_webhook_node(node_def: NodeDefinition) -> Callable:
    from langgraph.types import interrupt

    config = WaitForWebhookNodeConfig(**node_def.config)

    def wait_node(state: WorkflowState) -> Dict:
        def _render(template: str) -> str:
            data = state.get("data", {}) or {}
            meta = state.get("meta", {}) or {}
            rendered = template or ""
            for k, v in {**meta, **data}.items():
                placeholder = "{{" + str(k) + "}}"
                if placeholder in rendered:
                    rendered = rendered.replace(placeholder, "" if v is None else str(v))
            return rendered

        wait_key = config.wait_key
        if config.wait_key_template:
            wait_key = _render(config.wait_key_template).strip()
        wait_key = (wait_key or "").strip()

        # Pause execution; API layer resumes by invoking the graph with Command(resume=<payload>)
        payload = {
            "wait_key": wait_key,
            "node_id": node_def.id,
            "output_key": config.output_key,
        }
        if config.timeout_seconds is not None:
            payload["timeout_seconds"] = config.timeout_seconds

        resumed_value = interrupt(payload)
        return _patch(config.output_key, resumed_value)

    return wait_node


# ---------------------------------------------------------------------------
# 9. voice_call Node — pause for Vapi web call, resume via webhook callback
# ---------------------------------------------------------------------------

def build_voice_call_node(node_def: NodeDefinition) -> Callable:
    from uuid import UUID

    from langgraph.types import interrupt

    from app.eval.store import create_run_row
    from app.schemas import VoiceCallNodeConfig
    from app.voice import caller_data_to_variable_values, get_voice_agent_definition

    config = VoiceCallNodeConfig(**node_def.config)

    def voice_call_node(state: WorkflowState) -> Dict:
        meta = state.get("meta", {}) or {}
        run_id = str(meta.get("run_id", "")).strip()
        data = state.get("data", {}) or {}

        voice_agent_id = (config.voice_agent_id or "").strip()
        if not voice_agent_id:
            return {"error": f"voice_call node '{node_def.id}' missing voice_agent_id"}

        try:
            agent_uuid = UUID(voice_agent_id)
        except ValueError:
            return {"error": f"voice_call node '{node_def.id}' has invalid voice_agent_id"}

        try:
            definition = get_voice_agent_definition(agent_uuid)
        except Exception as exc:
            detail = getattr(exc, "detail", None) or str(exc)
            return {"error": f"voice_call node '{node_def.id}': {detail}"}

        vapi_assistant_id = (definition.agent_settings.vapi_assistant_id or "").strip()
        if not vapi_assistant_id:
            return {
                "error": (
                    f"Voice agent '{voice_agent_id}' missing vapi_assistant_id in agent_settings"
                )
            }

        caller_key = (config.caller_input_key or "").strip()
        if caller_key and caller_key in data and isinstance(data.get(caller_key), dict):
            caller_data = data[caller_key]
        else:
            caller_data = data

        variable_values = caller_data_to_variable_values(
            caller_data,
            language=definition.agent_settings.language,
        )

        wait_key = f"voice:{run_id}:{node_def.id}" if run_id else f"voice:{node_def.id}"
        voice_eval_run_id = f"{run_id}:voice" if run_id else f"voice:{node_def.id}"

        try:
            create_run_row(
                run_id=voice_eval_run_id,
                kind="voice_call",
                workflow_id=definition.id,
                workflow_uuid=None,
                agent_id=voice_agent_id,
                status="running",
                request_id=run_id or voice_eval_run_id,
                env=None,
                input_payload=dict(caller_data),
            )
        except Exception:
            logger.exception("create_run_row failed for workflow voice_call")

        interrupt_payload = {
            "wait_key": wait_key,
            "node_id": node_def.id,
            "output_key": config.output_key,
            "timeout_seconds": 600,
            "voice_session": {
                "vapi_assistant_id": vapi_assistant_id,
                "variable_values": variable_values,
                "voice_agent_id": voice_agent_id,
                "voice_eval_run_id": voice_eval_run_id,
            },
        }

        resumed_value = interrupt(interrupt_payload)
        return _patch(config.output_key, resumed_value)

    return voice_call_node


# ---------------------------------------------------------------------------
# Node Registry — maps DSL type strings → builder functions
# ---------------------------------------------------------------------------

NODE_REGISTRY: Dict[str, Callable[[NodeDefinition], Callable]] = {
    "input":     build_input_node,
    "transform": build_transform_node,
    "llm":       build_llm_node,
    "condition": build_condition_node,
    "output":    build_output_node,
    "database":  build_database_node,
    "api":       build_api_node,
    "wait_for_webhook": build_wait_for_webhook_node,
    "voice_call": build_voice_call_node,
}