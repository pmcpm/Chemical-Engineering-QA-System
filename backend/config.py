# -*- coding: utf-8 -*-
"""Global backend configuration.

Sensitive values such as API tokens and Neo4j passwords are read from
environment variables only. Do not commit real secrets to the repository.
"""
from __future__ import annotations

import os
from glob import glob
from pathlib import Path

# ---------------------------------------------------------------------------
# Model gateway
# ---------------------------------------------------------------------------
UNI_API_BASE = os.getenv("UNI_API_BASE", "https://uni-api.cstcloud.cn/v1")
UNI_API_TOKEN = os.getenv("UNI_API_TOKEN", "")

LLM_MODEL = os.getenv("LLM_MODEL", "deepseek-v4-flash")
EMBEDDING_MODEL = os.getenv("EMBEDDING_MODEL", "qwen3-embedding:8b")
RERANK_MODEL = os.getenv("RERANK_MODEL", "qwen3-reranker:8b")
LLM_ENABLE_THINKING = os.getenv("LLM_ENABLE_THINKING", "1") not in {"0", "false", "False"}

EMBEDDING_DIM = int(os.getenv("EMBEDDING_DIM", "4096"))
EMBEDDING_MAX_CHARS = int(os.getenv("EMBEDDING_MAX_CHARS", "6000"))

# ---------------------------------------------------------------------------
# Neo4j
# ---------------------------------------------------------------------------
NEO4J_URI = os.getenv("NEO4J_URI", "bolt://localhost:7687")
NEO4J_USER = os.getenv("NEO4J_USER", "neo4j")
NEO4J_PASSWORD = os.getenv("NEO4J_PASSWORD", "")

# ---------------------------------------------------------------------------
# Local paths
# ---------------------------------------------------------------------------
BACKEND_DIR = Path(__file__).resolve().parent
PROJECT_DIR = BACKEND_DIR.parent
DATA_DIR = PROJECT_DIR / "data"
QDRANT_DIR = BACKEND_DIR / ".qdrant"
CHECKPOINT_DIR = BACKEND_DIR / ".checkpoints"
BM25_DIR = BACKEND_DIR / ".bm25"
BM25_INDEX_PATH = BM25_DIR / "chem_fts.sqlite3"

QDRANT_DIR.mkdir(parents=True, exist_ok=True)
CHECKPOINT_DIR.mkdir(parents=True, exist_ok=True)
BM25_DIR.mkdir(parents=True, exist_ok=True)

COLL_PASSAGES = "chem_passages"
COLL_TRIPLES = "chem_triples"
COLL_CHAINS = "chem_chains"

_dynamic_import_dirs = sorted(
    Path(p) for p in glob(str(DATA_DIR / "import_tables_*")) if Path(p).is_dir()
)
IMPORT_TABLE_DIRS = _dynamic_import_dirs or [DATA_DIR / "import_tables_1-40000"]

_dynamic_reasoning_files = sorted(
    Path(p)
    for p in glob(str(DATA_DIR / "reasoning_chains_clean_chain_level_*.jsonl"))
    if Path(p).is_file()
)
REASONING_CHAIN_FILES = _dynamic_reasoning_files or [
    DATA_DIR / "reasoning_chains_clean_chain_level_1-40000.jsonl",
]

_dynamic_cleaned_files = sorted(
    Path(p) for p in glob(str(DATA_DIR / "cleaned_text_blocks*.jsonl")) if Path(p).is_file()
)
CLEANED_TEXT_BLOCK_FILES = _dynamic_cleaned_files or [DATA_DIR / "cleaned_text_blocks.jsonl"]

# ---------------------------------------------------------------------------
# Batch and network settings
# ---------------------------------------------------------------------------
EMBED_CONCURRENCY = int(os.getenv("EMBED_CONCURRENCY", "4"))
EMBED_BATCH_SIZE = int(os.getenv("EMBED_BATCH_SIZE", "32"))
NEO4J_BATCH_SIZE = int(os.getenv("NEO4J_BATCH_SIZE", "1000"))
HTTP_TIMEOUT = float(os.getenv("HTTP_TIMEOUT", "120"))
HTTP_MAX_RETRY = int(os.getenv("HTTP_MAX_RETRY", "4"))
GRAPH_TERM_LLM_TIMEOUT = float(os.getenv("GRAPH_TERM_LLM_TIMEOUT", "60"))


def proxies_disabled() -> dict:
    """Return requests-compatible proxy settings that bypass local proxies."""
    return {"http": None, "https": None}

