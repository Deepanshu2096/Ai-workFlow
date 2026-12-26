"""
logging_setup.py

Central logging configuration:
- Stdlib logging only (no OTel)
- Contextvars injected into each record for correlation
- Key-value format optimized for grepping in stdout
"""

from __future__ import annotations

import logging
import os
import re

from app.logging_context import (
    node_id_var,
    node_type_var,
    request_id_var,
    run_id_var,
    workflow_id_var,
)


class ContextFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:  # noqa: A003
        record.request_id = request_id_var.get()
        record.run_id = run_id_var.get()
        record.workflow_id = workflow_id_var.get()
        record.node_id = node_id_var.get()
        record.node_type = node_type_var.get()
        return True


def _parse_level(v: str | None) -> int:
    if not v:
        return logging.INFO
    v = v.strip().upper()
    return getattr(logging, v, logging.INFO)


class RedactingFormatter(logging.Formatter):
    """
    Best-effort redaction for secrets that may appear in exception strings.

    This is intentionally conservative and only targets common patterns.
    """

    _patterns = [
        # OpenAI keys (common prefixes)
        re.compile(r"\bsk-[A-Za-z0-9_\-]{10,}\b"),
        # Supabase publishable/secret-like keys
        re.compile(r"\bsb_(?:publishable|secret)_[A-Za-z0-9_\-]{10,}\b"),
        # Bearer tokens
        re.compile(r"(?i)\bBearer\s+[A-Za-z0-9_\-\.=]{10,}\b"),
    ]

    def format(self, record: logging.LogRecord) -> str:
        s = super().format(record)
        for pat in self._patterns:
            s = pat.sub("[REDACTED]", s)
        return s


def configure_logging() -> None:
    """
    Configure root logging once.

    Uses LOG_LEVEL env (default INFO).
    """
    level = _parse_level(os.getenv("LOG_LEVEL"))

    # We configure the root handler explicitly so we can attach ContextFilter.
    handler = logging.StreamHandler()
    handler.setLevel(level)
    handler.addFilter(ContextFilter())
    handler.setFormatter(
        RedactingFormatter(
            fmt=(
                "%(asctime)s %(levelname)s %(name)s "
                "request_id=%(request_id)s run_id=%(run_id)s workflow_id=%(workflow_id)s "
                "node_id=%(node_id)s node_type=%(node_type)s "
                "%(message)s"
            )
        )
    )

    root = logging.getLogger()
    root.handlers = [handler]
    root.setLevel(level)

