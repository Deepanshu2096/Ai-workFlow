"""
voice.py — Voice Studio validate + mock run executor.

v1: server-side mock only. Future: VAPI_API_KEY branch for real outbound calls.
"""

from __future__ import annotations

import re
from collections import deque
from typing import Any, Dict, List, Optional, Set
from uuid import UUID

from fastapi import HTTPException

from app.db.supabase import get_supabase
from app.schemas import VoiceAgentDefinition

_VAR_RE = re.compile(r"\{\{([^}]+)\}\}")


class VoiceValidationError(Exception):
    def __init__(self, errors: List[str]):
        self.errors = errors
        super().__init__("\n".join(errors))


def _nodes_by_type(definition: VoiceAgentDefinition, node_type: str) -> List:
    return [n for n in definition.nodes if n.type == node_type]


def _reachable_from_entry(definition: VoiceAgentDefinition) -> Set[str]:
    adj: Dict[str, List[str]] = {n.id: [] for n in definition.nodes}
    for edge in definition.edges:
        adj.setdefault(edge.source, []).append(edge.target)

    seen: Set[str] = set()
    queue: deque[str] = deque()
    if definition.entry_node in adj:
        queue.append(definition.entry_node)
        seen.add(definition.entry_node)

    while queue:
        cur = queue.popleft()
        for nxt in adj.get(cur, []):
            if nxt not in seen and nxt in adj:
                seen.add(nxt)
                queue.append(nxt)
    return seen


def validate_voice_agent(definition: VoiceAgentDefinition) -> None:
    errors: List[str] = []
    node_ids = {n.id for n in definition.nodes}

    if definition.entry_node not in node_ids:
        errors.append(f"entry_node '{definition.entry_node}' does not match any node id.")

    input_nodes = _nodes_by_type(definition, "caller_input")
    script_nodes = _nodes_by_type(definition, "call_script")
    output_nodes = _nodes_by_type(definition, "call_output")

    if len(input_nodes) == 0:
        errors.append("Voice agent must have a Caller Input node.")
    if len(input_nodes) > 1:
        errors.append("Voice agent can only have one Caller Input node.")
    if len(script_nodes) == 0:
        errors.append("Voice agent must have a Call Script node.")
    if len(output_nodes) == 0:
        errors.append("Voice agent must have a Call Output node.")
    if len(output_nodes) > 1:
        errors.append("Voice agent can only have one Call Output node.")

    if definition.entry_node and input_nodes and definition.entry_node != input_nodes[0].id:
        errors.append("entry_node must be the Caller Input node.")

    for edge in definition.edges:
        if edge.source not in node_ids:
            errors.append(f"Edge references unknown source: {edge.source}")
        if edge.target not in node_ids:
            errors.append(f"Edge references unknown target: {edge.target}")

    reachable = _reachable_from_entry(definition)
    if output_nodes and output_nodes[0].id not in reachable:
        errors.append("Call Output node must be reachable from entry_node.")

    for node in script_nodes:
        steps = node.config.get("steps") or []
        if not steps:
            label = node.label or node.id
            errors.append(f'Call Script "{label}" needs at least one step.')
        for i, step in enumerate(steps):
            prompt = (step.get("prompt_template") or "").strip()
            if not prompt:
                errors.append(f"Call Script step {i + 1} needs a prompt template.")

    if not (definition.agent_settings.language or "").strip():
        errors.append("Agent settings: language is required.")

    if errors:
        raise VoiceValidationError(errors)


def substitute_template(template: str, variables: Dict[str, Any]) -> str:
    def repl(match: re.Match) -> str:
        key = match.group(1).strip()
        val = variables.get(key)
        return "" if val is None else str(val)

    return _VAR_RE.sub(repl, template)


def build_system_prompt(definition: VoiceAgentDefinition, caller_input: Dict[str, Any]) -> str:
    parts: List[str] = []
    for node in definition.nodes:
        if node.type != "call_script":
            continue
        for step in node.config.get("steps") or []:
            prompt = step.get("prompt_template") or ""
            if prompt.strip():
                parts.append(substitute_template(prompt, caller_input))
    return "\n\n".join(parts)


def _build_mock_transcript(caller_input: Dict[str, Any]) -> List[Dict[str, str]]:
    name = caller_input.get("customer_name") or "the customer"
    amount = caller_input.get("outstanding_amount", "—")
    due = caller_input.get("due_date", "—")
    return [
        {"role": "assistant", "text": f"Hello, am I speaking with {name}?"},
        {"role": "user", "text": "Yes, speaking."},
        {
            "role": "assistant",
            "text": f"Your outstanding balance is {amount} rupees, due on {due}. When can you make a payment?",
        },
        {"role": "user", "text": "I can pay by the 20th of this month."},
        {"role": "assistant", "text": "Thank you. I have noted June 20th as your promise-to-pay date."},
    ]


def run_voice_agent(definition: VoiceAgentDefinition, caller_input: Dict[str, Any]) -> Dict[str, Any]:
    """
    v1 mock executor. Mirrors frontend buildMockTestResult shape.
    Future: if os.getenv("VAPI_API_KEY"): place outbound call via Vapi.
    """
    output_node = next((n for n in definition.nodes if n.type == "call_output"), None)
    cfg = (output_node.config if output_node else {}) or {}

    status_key = cfg.get("call_status_key") or "call_status"
    ptp_key = cfg.get("ptp_date_key") or "ptp_date"
    refusal_key = cfg.get("refusal_reason_key") or "refusal_reason"
    transcript_key = cfg.get("transcript_key") or "transcript"

    transcript = _build_mock_transcript(caller_input)
    result: Dict[str, Any] = {
        status_key: "ptp_captured",
        ptp_key: "2026-06-20",
        refusal_key: None,
        "duration_seconds": 87,
        transcript_key: transcript,
        "mock": True,
        "system_prompt": build_system_prompt(definition, caller_input),
    }
    return result


def get_voice_agent_definition(voice_agent_id: UUID) -> VoiceAgentDefinition:
    try:
        supabase = get_supabase()
        r = (
            supabase.table("voice_agents")
            .select("definition")
            .eq("id", str(voice_agent_id))
            .execute()
        )
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    if not r.data:
        raise HTTPException(status_code=404, detail="Voice agent not found")
    return VoiceAgentDefinition.model_validate(r.data[0]["definition"])


def caller_data_to_variable_values(
    data: Dict[str, Any],
    *,
    language: str = "en-IN",
) -> Dict[str, str]:
    """Map workflow caller input to Vapi assistant variableValues."""
    keys = ("customer_name", "phone", "outstanding_amount", "due_date")
    out: Dict[str, str] = {}
    for key in keys:
        if key in data and data[key] is not None:
            out[key] = str(data[key])
    out["language"] = str(data.get("language") or language or "en-IN")
    return out


def _messages_to_transcript(messages: Any) -> List[Dict[str, str]]:
    if not isinstance(messages, list):
        return []
    lines: List[Dict[str, str]] = []
    for msg in messages:
        if not isinstance(msg, dict):
            continue
        role = str(msg.get("role") or "unknown")
        text = msg.get("message") or msg.get("content") or msg.get("text") or ""
        if str(text).strip():
            lines.append({"role": role, "text": str(text)})
    return lines


def map_vapi_outcome(webhook_body: Dict[str, Any]) -> Dict[str, Any]:
    """Extract BergAuto call outcome from a Vapi server message payload."""
    message = webhook_body.get("message") if isinstance(webhook_body.get("message"), dict) else webhook_body
    if not isinstance(message, dict):
        return {}

    call = message.get("call") if isinstance(message.get("call"), dict) else {}
    artifact = message.get("artifact") if isinstance(message.get("artifact"), dict) else {}
    if not artifact and isinstance(call.get("artifact"), dict):
        artifact = call.get("artifact")

    structured: Dict[str, Any] = {}
    structured_outputs = artifact.get("structuredOutputs") or call.get("structuredOutputs")
    if isinstance(structured_outputs, dict):
        for entry in structured_outputs.values():
            if isinstance(entry, dict) and isinstance(entry.get("result"), dict):
                structured.update(entry["result"])

    analysis = call.get("analysis") if isinstance(call.get("analysis"), dict) else {}
    if not structured and isinstance(analysis.get("structuredData"), dict):
        structured = analysis["structuredData"]

    transcript_raw = artifact.get("messages") or artifact.get("transcript")
    if isinstance(transcript_raw, list):
        transcript = _messages_to_transcript(transcript_raw)
    elif isinstance(transcript_raw, str) and transcript_raw.strip():
        transcript = [{"role": "transcript", "text": transcript_raw}]
    else:
        transcript = []

    duration_seconds: Optional[int] = None
    started = call.get("startedAt") or call.get("createdAt")
    ended = call.get("endedAt")
    if started and ended:
        try:
            from datetime import datetime

            fmt_variants = (
                "%Y-%m-%dT%H:%M:%S.%fZ",
                "%Y-%m-%dT%H:%M:%SZ",
            )
            start_dt = end_dt = None
            for fmt in fmt_variants:
                try:
                    start_dt = datetime.strptime(str(started).replace("+00:00", "Z"), fmt)
                    end_dt = datetime.strptime(str(ended).replace("+00:00", "Z"), fmt)
                    break
                except ValueError:
                    continue
            if start_dt and end_dt:
                duration_seconds = max(0, int((end_dt - start_dt).total_seconds()))
        except Exception:
            pass

    return {
        "call_status": structured.get("call_status"),
        "ptp_date": structured.get("ptp_date"),
        "refusal_reason": structured.get("refusal_reason"),
        "transcript": transcript,
        "duration_seconds": duration_seconds,
        "vapi_call_id": call.get("id"),
        "mock": False,
    }


def resolve_voice_agent(
    *,
    voice_agent_id: Optional[UUID],
    agent: Optional[VoiceAgentDefinition],
) -> VoiceAgentDefinition:
    if voice_agent_id is not None:
        return get_voice_agent_definition(voice_agent_id)
    assert agent is not None
    return agent
