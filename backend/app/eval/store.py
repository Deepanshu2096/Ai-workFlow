from __future__ import annotations

import re
from datetime import datetime, timezone
from typing import Any, Dict

from app.db.supabase import get_supabase
from app.eval.pricing import (
    estimate_gemini_cost_usd,
    estimate_openai_cost_usd,
    estimate_openai_token_cost_usd,
)


_SECRET_VALUE_PATTERNS = [
    re.compile(r"\bsk-[A-Za-z0-9_\-]{10,}\b"),
    re.compile(r"\bsb_(?:publishable|secret)_[A-Za-z0-9_\-]{10,}\b"),
    re.compile(r"(?i)\bBearer\s+[A-Za-z0-9_\-\.=]{10,}\b"),
]

_SECRET_KEY_HINTS = {
    "authorization",
    "api_key",
    "apikey",
    "access_token",
    "refresh_token",
    "token",
    "secret",
    "password",
}


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _redact_value(v: Any) -> Any:
    if isinstance(v, str):
        s = v
        for pat in _SECRET_VALUE_PATTERNS:
            s = pat.sub("[REDACTED]", s)
        return s
    return v


def _redact_obj(obj: Any) -> Any:
    if isinstance(obj, dict):
        out: dict[str, Any] = {}
        for k, v in obj.items():
            ks = str(k)
            if ks.strip().lower() in _SECRET_KEY_HINTS:
                out[ks] = "[REDACTED]"
            else:
                out[ks] = _redact_obj(v)
        return out
    if isinstance(obj, list):
        return [_redact_obj(v) for v in obj]
    return _redact_value(obj)


def create_run_row(
    *,
    run_id: str,
    kind: str,
    workflow_id: str | None,
    workflow_uuid: str | None,
    agent_id: str | None,
    status: str,
    request_id: str | None,
    env: str | None,
    input_payload: Dict[str, Any] | None,
) -> None:
    supabase = get_supabase()
    payload = {
        "run_id": run_id,
        "kind": kind,
        "created_at": _utc_now().isoformat(),
        "workflow_id": workflow_id,
        "workflow_uuid": workflow_uuid,
        "agent_id": agent_id,
        "status": status,
        "request_id": request_id,
        "env": env,
        "input": _redact_obj(input_payload or {}),
    }
    supabase.table("eval_runs").insert(payload).execute()


def insert_event(
    *,
    run_id: str,
    event_type: str,
    created_at: datetime | None = None,
    node_id: str | None = None,
    node_type: str | None = None,
    ok: bool | None = None,
    error: str | None = None,
    duration_ms: int | None = None,
    provider: str | None = None,
    model: str | None = None,
    prompt_tokens: int | None = None,
    completion_tokens: int | None = None,
    total_tokens: int | None = None,
    cached_tokens: int | None = None,
    cost_usd: float | None = None,
    message: str | None = None,
    payload: dict[str, Any] | None = None,
) -> None:
    supabase = get_supabase()
    ts = (created_at or _utc_now()).isoformat()
    row: dict[str, Any] = {
        "run_id": run_id,
        "created_at": ts,
        "event_type": event_type,
        "node_id": node_id,
        "node_type": node_type,
        "ok": ok,
        "error": _redact_value(error) if error else None,
        "duration_ms": duration_ms,
        "provider": provider,
        "model": model,
        "prompt_tokens": prompt_tokens,
        "completion_tokens": completion_tokens,
        "total_tokens": total_tokens,
        "cached_tokens": cached_tokens,
        "cost_usd": cost_usd,
        "message": _redact_value(message) if message else None,
        "payload": _redact_obj(payload or {}),
    }
    supabase.table("eval_events").insert(row).execute()


def finish_run_row(
    *,
    run_id: str,
    status: str,
    duration_ms: int | None,
    error: str | None,
    output_summary: Dict[str, Any] | None,
    token_totals: dict[str, int | None] | None = None,
    cost_usd: float | None = None,
) -> None:
    supabase = get_supabase()
    payload: dict[str, Any] = {
        "finished_at": _utc_now().isoformat(),
        "status": status,
        "duration_ms": duration_ms,
        "error": error,
        "output_summary": _redact_obj(output_summary or {}),
    }
    if token_totals:
        payload.update(
            {
                "total_tokens": token_totals.get("total_tokens"),
                "prompt_tokens": token_totals.get("prompt_tokens"),
                "completion_tokens": token_totals.get("completion_tokens"),
            }
        )
    if cost_usd is not None:
        payload["cost_usd"] = cost_usd
    supabase.table("eval_runs").update(payload).eq("run_id", run_id).execute()


def insert_llm_usage_event(
    *,
    run_id: str,
    provider: str,
    model: str,
    prompt_tokens: int | None,
    completion_tokens: int | None,
    total_tokens: int | None,
    cached_tokens: int | None = None,
    # New optional breakdown fields. When set, these supersede the flat
    # prompt/completion counters for cost computation. They are persisted
    # to the event's `payload` jsonb so callers can audit the split.
    text_input_tokens: int | None = None,
    text_output_tokens: int | None = None,
    image_input_tokens: int | None = None,
    image_output_tokens: int | None = None,
    image_count: int | None = None,
    # Optional explicit override; when provided, pricing tables are bypassed.
    cost_usd: float | None = None,
) -> float | None:
    """
    Persist a single LLM/image-generation usage event with cost.

    Cost resolution order:
      1. Explicit `cost_usd` (caller has already priced the call).
      2. Provider-specific estimator using the breakdown fields if any of
         text_input/text_output/image_input/image_output are set.
      3. Legacy flat estimator (prompt_tokens + completion_tokens) — only
         covers text models; under-reports image generation.
    """

    if cost_usd is None:
        has_breakdown = any(
            v is not None
            for v in (
                text_input_tokens,
                text_output_tokens,
                image_input_tokens,
                image_output_tokens,
            )
        )
        if provider == "openai":
            if has_breakdown:
                cost_usd = estimate_openai_cost_usd(
                    model=model,
                    text_input_tokens=text_input_tokens or 0,
                    cached_input_tokens=cached_tokens or 0,
                    text_output_tokens=text_output_tokens or 0,
                    image_input_tokens=image_input_tokens or 0,
                    image_output_tokens=image_output_tokens or 0,
                )
            else:
                cost_usd = estimate_openai_token_cost_usd(
                    model=model,
                    prompt_tokens=prompt_tokens,
                    completion_tokens=completion_tokens,
                )
        elif provider == "google":
            cost_usd = estimate_gemini_cost_usd(
                model=model,
                text_input_tokens=text_input_tokens
                if text_input_tokens is not None
                else prompt_tokens,
                cached_input_tokens=cached_tokens or 0,
                text_output_tokens=text_output_tokens
                if text_output_tokens is not None
                else completion_tokens,
                image_output_tokens=image_output_tokens or 0,
            )

    # Persist breakdown to payload so downstream auditing can reconstruct
    # how cost was computed without re-fetching provider responses.
    payload: dict[str, Any] = {}
    breakdown: dict[str, Any] = {}
    for k, v in (
        ("text_input_tokens", text_input_tokens),
        ("text_output_tokens", text_output_tokens),
        ("image_input_tokens", image_input_tokens),
        ("image_output_tokens", image_output_tokens),
        ("image_count", image_count),
    ):
        if v is not None:
            breakdown[k] = int(v)
    if breakdown:
        payload["usage_breakdown"] = breakdown

    insert_event(
        run_id=run_id,
        event_type="llm_usage",
        provider=provider,
        model=model,
        prompt_tokens=prompt_tokens,
        completion_tokens=completion_tokens,
        total_tokens=total_tokens,
        cached_tokens=cached_tokens,
        cost_usd=cost_usd,
        payload=payload or None,
    )
    return cost_usd


def insert_log_event(
    *,
    run_id: str,
    level: str,
    message: str,
    node_id: str | None = None,
    node_type: str | None = None,
    payload: dict[str, Any] | None = None,
) -> None:
    merged_payload: dict[str, Any] = {"level": level}
    if payload:
        # Allow callers to attach structured data (e.g. prompts) for the eval UI.
        merged_payload.update(payload)
    insert_event(
        run_id=run_id,
        event_type="log",
        node_id=node_id,
        node_type=node_type,
        message=f"[{level}] {message}",
        payload=merged_payload,
    )


def aggregate_llm_usage_for_run(*, run_id: str) -> tuple[dict[str, int], float | None]:
    supabase = get_supabase()
    r = (
        supabase.table("eval_events")
        .select("prompt_tokens,completion_tokens,total_tokens,cost_usd")
        .eq("run_id", run_id)
        .eq("event_type", "llm_usage")
        .execute()
    )
    pt = 0
    ct = 0
    tt = 0
    cost: float | None = 0.0
    any_cost = False
    rows = r.data or []
    for row in rows:
        pt += int(row.get("prompt_tokens") or 0)
        ct += int(row.get("completion_tokens") or 0)
        tt += int(row.get("total_tokens") or 0)
        c = row.get("cost_usd")
        if c is not None:
            any_cost = True
            try:
                cost = (cost or 0.0) + float(c)
            except Exception:
                pass
    return (
        {"prompt_tokens": pt, "completion_tokens": ct, "total_tokens": tt},
        cost if any_cost else None,
    )

