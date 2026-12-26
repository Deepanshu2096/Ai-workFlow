"""
Pricing tables and cost estimators for LLM / image-generation usage.

All rates are USD per 1,000,000 tokens unless otherwise noted. Rates are
hard-coded snapshots of public provider pricing; update as providers change.

Supported breakdowns:
  - Chat / text models (gpt-4o-mini, gpt-4o)               → text in/out + cached
  - OpenAI image model (gpt-image-1)                       → text in + image in + image out
  - OpenAI Responses API w/ image_generation tool          → wrapper-model text cost
                                                             + gpt-image-1 image-out cost
  - Google Gemini image models (gemini-2.5-flash-image)    → text in/out + image out + cached
"""

from __future__ import annotations

from dataclasses import dataclass


# ---------------------------------------------------------------------------
# Rate tables (USD per 1M tokens)
# ---------------------------------------------------------------------------

@dataclass(frozen=True)
class TokenPricesPer1M:
    """Plain text-only chat model rates."""

    input_usd: float
    output_usd: float
    cached_input_usd: float | None = None  # Optional; falls back to 50% of input.


@dataclass(frozen=True)
class ImageModelPricesPer1M:
    """OpenAI image-model rates (gpt-image-1 style billing)."""

    text_input_usd: float
    image_input_usd: float
    image_output_usd: float
    cached_input_usd: float | None = None


@dataclass(frozen=True)
class GeminiPricesPer1M:
    """Google Gemini rates (image-generation models included)."""

    text_input_usd: float
    text_output_usd: float
    image_output_usd: float
    cached_input_usd: float | None = None


# Per OpenAI public pricing.
_OPENAI_CHAT_PRICES_PER_1M: dict[str, TokenPricesPer1M] = {
    "gpt-4o-mini": TokenPricesPer1M(input_usd=0.15, output_usd=0.60, cached_input_usd=0.075),
    "gpt-4o": TokenPricesPer1M(input_usd=5.00, output_usd=15.00, cached_input_usd=2.50),
}

# Per OpenAI gpt-image-1 pricing.
_OPENAI_IMAGE_PRICES_PER_1M: dict[str, ImageModelPricesPer1M] = {
    "gpt-image-1": ImageModelPricesPer1M(
        text_input_usd=5.00,
        image_input_usd=10.00,
        image_output_usd=40.00,
    ),
}

# Per Google Gemini Developer API pricing.
_GEMINI_PRICES_PER_1M: dict[str, GeminiPricesPer1M] = {
    # 2.5 Flash text rates apply to text I/O; image output is $30/1M tokens
    # (~1290 tokens per 1024×1024 image ≈ $0.039/image).
    "gemini-2.5-flash-image": GeminiPricesPer1M(
        text_input_usd=0.30,
        text_output_usd=2.50,
        image_output_usd=30.00,
        cached_input_usd=0.030,
    ),
}


# Models that DO NOT bill images themselves but route image generation
# through OpenAI's gpt-image-1 when the `image_generation` tool is used on
# the Responses API. Any image_output_tokens reported on these calls are
# billed at gpt-image-1's image-output rate.
_OPENAI_RESPONSES_IMAGE_TOOL_MODEL = "gpt-image-1"


# ---------------------------------------------------------------------------
# Estimators
# ---------------------------------------------------------------------------

def _safe_int(n: int | float | None) -> int:
    try:
        return int(n or 0)
    except Exception:
        return 0


def estimate_openai_cost_usd(
    *,
    model: str,
    text_input_tokens: int | None = 0,
    cached_input_tokens: int | None = 0,
    text_output_tokens: int | None = 0,
    image_input_tokens: int | None = 0,
    image_output_tokens: int | None = 0,
) -> float | None:
    """
    OpenAI cost estimate with optional image-token breakdown.

    - If `model` is a known text/chat model, text tokens are priced at that
      model's rates. Any non-zero image tokens are additionally priced at
      gpt-image-1's image rates (this matches the Responses API
      `image_generation` tool, which dispatches image rendering to gpt-image-1
      while billing text tokens at the wrapper model's rate).
    - If `model` is itself an image model (e.g. "gpt-image-1"), all tokens
      are priced under that model's rate table.
    - Returns None if no pricing rule matched.
    """

    model_key = (model or "").strip()
    if not model_key:
        return None

    text_in = _safe_int(text_input_tokens)
    cached_in = _safe_int(cached_input_tokens)
    text_out = _safe_int(text_output_tokens)
    img_in = _safe_int(image_input_tokens)
    img_out = _safe_int(image_output_tokens)

    total = 0.0
    matched = False

    # 1. Chat/text pricing for the wrapper model.
    chat = _OPENAI_CHAT_PRICES_PER_1M.get(model_key)
    if chat is not None:
        total += text_in * chat.input_usd / 1_000_000.0
        total += text_out * chat.output_usd / 1_000_000.0
        cached_rate = (
            chat.cached_input_usd
            if chat.cached_input_usd is not None
            else chat.input_usd / 2.0
        )
        total += cached_in * cached_rate / 1_000_000.0
        matched = True

    # 2. Image pricing. Either the model itself is an image model, or it's a
    #    chat model that produced image tokens via the Responses-API image
    #    generation tool (billed at gpt-image-1 rates).
    image_model_key: str | None = None
    if model_key in _OPENAI_IMAGE_PRICES_PER_1M:
        image_model_key = model_key
    elif (img_in or img_out) and chat is not None:
        image_model_key = _OPENAI_RESPONSES_IMAGE_TOOL_MODEL

    if image_model_key is not None:
        img = _OPENAI_IMAGE_PRICES_PER_1M.get(image_model_key)
        if img is not None:
            # Text input is only charged at image-model rates if THIS call
            # was made directly against the image model. When the image
            # model is reached via a wrapper, text tokens were already
            # charged above at the wrapper rate.
            if model_key == image_model_key:
                total += text_in * img.text_input_usd / 1_000_000.0
                cached_rate = (
                    img.cached_input_usd
                    if img.cached_input_usd is not None
                    else img.text_input_usd / 2.0
                )
                total += cached_in * cached_rate / 1_000_000.0
            total += img_in * img.image_input_usd / 1_000_000.0
            total += img_out * img.image_output_usd / 1_000_000.0
            matched = True

    return total if matched else None


def estimate_gemini_cost_usd(
    *,
    model: str,
    text_input_tokens: int | None = 0,
    cached_input_tokens: int | None = 0,
    text_output_tokens: int | None = 0,
    image_output_tokens: int | None = 0,
) -> float | None:
    """Gemini cost estimate with image-output token support."""

    model_key = (model or "").strip()
    if not model_key:
        return None
    prices = _GEMINI_PRICES_PER_1M.get(model_key)
    if prices is None:
        return None

    text_in = _safe_int(text_input_tokens)
    cached_in = _safe_int(cached_input_tokens)
    text_out = _safe_int(text_output_tokens)
    img_out = _safe_int(image_output_tokens)

    cached_rate = (
        prices.cached_input_usd
        if prices.cached_input_usd is not None
        else prices.text_input_usd / 2.0
    )
    return (
        text_in * prices.text_input_usd
        + cached_in * cached_rate
        + text_out * prices.text_output_usd
        + img_out * prices.image_output_usd
    ) / 1_000_000.0


# ---------------------------------------------------------------------------
# Backward-compatible shim
# ---------------------------------------------------------------------------

def estimate_openai_token_cost_usd(
    *,
    model: str,
    prompt_tokens: int | None,
    completion_tokens: int | None,
) -> float | None:
    """
    Legacy helper kept for callers that only have flat prompt/completion
    counters. Prefer `estimate_openai_cost_usd` for full breakdowns.

    All `prompt_tokens` are treated as text input and all `completion_tokens`
    as text output. Image-token cost is NOT captured by this entry point.
    """

    return estimate_openai_cost_usd(
        model=model,
        text_input_tokens=prompt_tokens,
        text_output_tokens=completion_tokens,
    )
