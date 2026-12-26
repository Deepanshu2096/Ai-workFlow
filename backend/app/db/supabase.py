"""
Supabase client for workflow persistence.
Uses AI_SUPABASE_URL and AI_SUPABASE_API_KEY from .env (AI_DB credentials).
"""

from __future__ import annotations

import os
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from supabase import Client

_client: "Client | None" = None


def get_supabase() -> "Client":
    """Return Supabase client for the workflows table (AI_DB project)."""
    global _client
    if _client is None:
        url = os.getenv("AI_SUPABASE_URL")
        key = os.getenv("AI_SUPABASE_API_KEY")
        if not url or not key:
            raise RuntimeError(
                "AI_SUPABASE_URL and AI_SUPABASE_API_KEY must be set in .env for workflow persistence."
            )
        from supabase import create_client
        _client = create_client(url, key)
    return _client
