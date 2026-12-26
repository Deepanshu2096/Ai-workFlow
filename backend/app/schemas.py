"""
schemas.py — Core DSL types for the workflow engine.

WorkflowState is the shared mutable object passed between all nodes.
WorkflowDefinition is the JSON DSL that the frontend/API submits.
"""

from typing import Any, Dict, List, Literal, Optional
from typing import Annotated
from pydantic import BaseModel, Field
from typing_extensions import TypedDict


# ---------------------------------------------------------------------------
# LangGraph State
# ---------------------------------------------------------------------------

def _merge_dicts(left: Dict[str, Any], right: Dict[str, Any]) -> Dict[str, Any]:
    """Shallow-merge right into left so node patches don't erase prior keys."""
    merged = dict(left)
    merged.update(right)
    return merged


class WorkflowState(TypedDict, total=False):
    """
    Generic state object threaded through every node in the graph.

    - data:  primary payload — nodes read from and write to this dict
    - meta:  runtime metadata (run_id, timestamps, node trace, etc.)
    - logs:  per-node execution logs for debugging / UI streaming
    - error: populated if a node raises; downstream nodes can inspect it
    """
    data:  Annotated[Dict[str, Any], _merge_dicts]
    meta:  Annotated[Dict[str, Any], _merge_dicts]
    logs:  Annotated[Dict[str, Any], _merge_dicts]
    error: Optional[str]


# ---------------------------------------------------------------------------
# DSL Node Config — each node type has its own config model
# ---------------------------------------------------------------------------

class InputNodeConfig(BaseModel):
    pass  # Input node is a pure pass-through; no config needed


class TransformNodeConfig(BaseModel):
    """
    Apply the same expression over one or more input keys.

    - input_keys / output_keys are parallel lists.
    - For each pair (input_keys[i], output_keys[i]) we evaluate the expression
      with `input` bound to the source value and write the result to the
      corresponding output key.
    """

    input_keys: List[str]
    output_keys: List[str]
    expression: str  # Python expression string — replace with safe eval later


class LLMNodeConfig(BaseModel):
    """
    LLM node configuration.

    - input_key: single primary input value (available as {{input}})
    - input_keys: optional list of extra keys; each is available in the prompt
      as {{<key_name>}}, e.g. {{title}}, {{description}}.
    """

    input_key:       Optional[str] = None
    input_keys:      List[str] = Field(default_factory=list)
    mode:            Literal["text", "vision", "image_generation"] = "text"
    image_input_keys: List[str] = Field(default_factory=list)
    image_detail:    Literal["auto", "low", "high", "original"] = "auto"
    response_format: Literal["text", "json", "images", "text_and_images"] = "text"
    image_output_key: Optional[str] = None
    # For mode=image_generation: choose how images are returned in state.
    # - data_url:            "data:image/png;base64,..." (largest; convenient for frontends)
    # - supabase_signed_url: upload bytes to Supabase Storage and return short-lived signed URLs
    # - supabase_public_url: upload bytes to Supabase Storage and return public URLs (bucket must be public)
    image_output_format: Optional[Literal["data_url", "supabase_signed_url", "supabase_public_url"]] = None
    supabase_bucket: Optional[str] = None
    supabase_prefix: Optional[str] = None
    model_by_mode:   Dict[str, str] = Field(default_factory=dict)
    output_key:      str
    prompt_template: str           # Supports {{input}} and {{key}} placeholders
    model:           str = "gpt-4o-mini"
    temperature:     float = 0.0
    max_tokens:      int = 1024
    system_prompt:   Optional[str] = None
    # For mode=image_generation with gpt-image-* (Images API): how many images to return (1–10).
    # When unset, defaults to 1 at runtime for backward compatibility.
    image_generation_n: Optional[int] = Field(default=None, ge=1, le=10)
    # OpenAI image-generation tunables (Responses API `image_generation` tool +
    # Images API generate/edit). Applied when the selected model routes to
    # gpt-image-* or to the Responses API image_generation tool. Ignored for
    # Gemini paths (Gemini uses aspect_ratio in state instead).
    image_quality: Optional[Literal["auto", "low", "medium", "high"]] = None
    image_size: Optional[Literal["auto", "1024x1024", "1536x1024", "1024x1536"]] = None
    image_background: Optional[Literal["auto", "transparent", "opaque"]] = None


class ConditionNodeConfig(BaseModel):
    input_key:    str
    operator:     Literal["gt", "lt", "eq", "neq", "contains"] = "gt"
    threshold:    Any
    true_branch:  str  # node ID to route to when condition is True
    false_branch: str  # node ID to route to when condition is False


class OutputNodeConfig(BaseModel):
    input_keys: List[str] = Field(default_factory=list)
    # If empty, the full data dict is treated as output


class DatabaseNodeConfig(BaseModel):
    """
    Database node configuration for querying Supabase.

    Table mode only (operation = "select" | "upsert"):
    - "select": use table, schema, select_columns, filter_columns, filter_input_keys, limit.
      Run input keys (e.g. p_id from input {"p_id": "1"}) go in filter_input_keys; values are
      read from state.data and applied as filters on filter_columns.
    - "upsert": use table, value_columns, value_input_keys, and optional on_conflict_columns.
      Values come from state.data[value_input_keys[i]] and are written into value_columns[i].

    - operation:       "select" (read rows) or "upsert" (insert/update)
    - table:           table name
    - schema:          Postgres schema (defaults to 'public')
    - select_columns:  optional list of columns to select; empty means '*'
    - filter_columns:  columns to filter on (select)
    - filter_input_keys: state keys for filter values—same keys as in the /run input payload
    - value_columns:   columns to write values into (upsert)
    - value_input_keys: state keys whose values are written into value_columns (upsert)
    - on_conflict_columns: columns to use for upsert conflict target (on_conflict)
    - output_key:      key in state.data to write the result rows into
    - limit:           optional maximum number of rows to return (select)
    - db_source:       "ai" | "eng" to use AI_DATABASE_URL/ENG_* or default credentials from .env
    """

    operation: Literal["select", "upsert"] = "select"
    table: str = ""
    schema: str = "public"
    select_columns: List[str] = Field(default_factory=list)
    filter_columns: List[str] = Field(default_factory=list)
    filter_input_keys: List[str] = Field(default_factory=list)
    value_columns: List[str] = Field(default_factory=list)
    value_input_keys: List[str] = Field(default_factory=list)
    on_conflict_columns: List[str] = Field(default_factory=list)
    output_key: str = ""
    limit: int | None = None
    db_source: Optional[Literal["ai", "eng"]] = None


class ApiNodeConfig(BaseModel):
    """
    API node configuration for HTTP requests.

    - url:        target URL (GET or POST).
    - method:     "GET" or "POST".
    - sync:       if True, workflow waits for the response; if False, request is fired and workflow continues immediately (response not available).
    - output_key: key in state.data to write the response into (sync: full response; async: e.g. {"status": "sent"}).
    - payload:    optional JSON string body for POST requests (ignored for GET).
    - payload_mode: how to build the body when payload is empty:
        * "full_input" (default): send the full state.data dict
        * "empty": send an empty JSON object {}.
    """

    url: str = ""
    method: Literal["GET", "POST"] = "GET"
    sync: bool = True
    output_key: str = ""
    payload: Optional[str] = None
    payload_mode: Literal["full_input", "empty"] | None = None


# ---------------------------------------------------------------------------
# Wait Node — pauses execution until resumed (webhook callback)
# ---------------------------------------------------------------------------

class VoiceCallNodeConfig(BaseModel):
    """
    Pause workflow, start a Vapi web call from the frontend, resume on webhook callback.

    - voice_agent_id: UUID of a row in Supabase voice_agents
    - output_key: state.data key to store call outcome when resumed
    - caller_input_key: optional state.data key holding caller dict; defaults to full state.data
    """

    voice_agent_id: str = ""
    output_key: str = "voice_result"
    caller_input_key: str = ""


class WaitForWebhookNodeConfig(BaseModel):
    """
    Pause graph execution and wait for an external callback to resume.

    - wait_key: stable correlation key expected on the callback payload
    - output_key: state.data key to store the callback payload into when resumed
    - timeout_seconds: optional runtime hint (handled by the API layer, not LangGraph)
    """

    wait_key: str = ""
    wait_key_template: Optional[str] = None
    output_key: str
    timeout_seconds: Optional[int] = None


# ---------------------------------------------------------------------------
# DSL Node
# ---------------------------------------------------------------------------

NodeType = Literal[
    "input",
    "transform",
    "llm",
    "condition",
    "output",
    "database",
    "api",
    "wait_for_webhook",
    "voice_call",
]

class NodeDefinition(BaseModel):
    id:     str
    type:   NodeType
    label:  Optional[str] = None          # Human-readable label for UI
    config: Dict[str, Any] = Field(default_factory=dict)


# ---------------------------------------------------------------------------
# DSL Edge
# ---------------------------------------------------------------------------

class EdgeDefinition(BaseModel):
    source:    str
    target:    str
    condition: Optional[str] = None  # branch label (e.g. "true_branch")


# ---------------------------------------------------------------------------
# Top-level Workflow DSL
# ---------------------------------------------------------------------------

class WorkflowDefinition(BaseModel):
    id:           str
    version:      str = "1.0"
    entry_node:   str
    nodes:        List[NodeDefinition]
    edges:        List[EdgeDefinition]
    description:  Optional[str] = None

    def node_by_id(self, node_id: str) -> Optional[NodeDefinition]:
        return next((n for n in self.nodes if n.id == node_id), None)


# ---------------------------------------------------------------------------
# Voice Studio DSL (separate from workflow LangGraph types)
# ---------------------------------------------------------------------------

VoiceNodeType = Literal["caller_input", "call_script", "call_output"]


class VoiceAgentSettings(BaseModel):
    provider: str = "vapi"
    vapi_assistant_id: str = ""
    voice_id: str = ""
    language: str = "en-IN"
    speaking_rate: float = 1.0
    max_duration_seconds: int = 120
    retry_count: int = 0
    no_answer_action: str = "flag_for_human"


class VoiceNodeDefinition(BaseModel):
    id: str
    type: VoiceNodeType
    label: Optional[str] = None
    config: Dict[str, Any] = Field(default_factory=dict)


class VoiceAgentDefinition(BaseModel):
    id: str
    version: str = "1.0"
    entry_node: str
    agent_settings: VoiceAgentSettings
    nodes: List[VoiceNodeDefinition]
    edges: List[EdgeDefinition]

    def node_by_id(self, node_id: str) -> Optional[VoiceNodeDefinition]:
        return next((n for n in self.nodes if n.id == node_id), None)
