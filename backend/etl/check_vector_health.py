# -*- coding: utf-8 -*-
"""
快速检查 Qdrant 向量库可用性。

用法：
  python -m backend.etl.check_vector_health
  python -m backend.etl.check_vector_health --sample 1000
"""
from __future__ import annotations

import argparse
import json
import random
import uuid
from pathlib import Path

from qdrant_client import QdrantClient

from .. import config


def _count_lines(path: Path) -> int:
    if not path.exists():
        return 0
    n = 0
    with path.open("r", encoding="utf-8") as f:
        for _ in f:
            n += 1
    return n


def _reservoir_sample(path: Path, k: int, seed: int = 42) -> list[str]:
    if not path.exists() or k <= 0:
        return []
    rng = random.Random(seed)
    sample: list[str] = []
    seen = 0
    with path.open("r", encoding="utf-8") as f:
        for line in f:
            rid = line.strip()
            if not rid:
                continue
            seen += 1
            if len(sample) < k:
                sample.append(rid)
            else:
                j = rng.randint(1, seen)
                if j <= k:
                    sample[j - 1] = rid
    return sample


def _first_vector(client: QdrantClient, collection: str):
    points, _ = client.scroll(
        collection_name=collection,
        limit=1,
        with_payload=False,
        with_vectors=True,
    )
    if not points:
        return None
    vec = points[0].vector
    if isinstance(vec, dict):
        return next(iter(vec.values()), None)
    return vec


def _point_id(rid: str) -> str:
    return str(uuid.uuid5(uuid.NAMESPACE_URL, rid))


def _close_client(client: QdrantClient | None) -> None:
    if client is None:
        return
    try:
        client.close()
    except Exception:
        pass


def main() -> None:
    parser = argparse.ArgumentParser(description="检查 Qdrant 向量集合健康状态")
    parser.add_argument("--sample", type=int, default=2000, help="每个集合抽样检查的 ID 数")
    parser.add_argument("--exact-count", action="store_true", help="使用精确计数（更慢、更耗内存）")
    parser.add_argument("--query", action="store_true", help="额外执行一次向量查询（大集合可能耗内存）")
    args = parser.parse_args()

    mapping = {
        "passages": config.COLL_PASSAGES,
        "triples": config.COLL_TRIPLES,
        "chains": config.COLL_CHAINS,
    }

    rows: list[dict] = []

    for target, coll_name in mapping.items():
        print(f"[health] checking {target}/{coll_name} ...", flush=True)
        client: QdrantClient | None = None
        row = {
            "target": target,
            "collection": coll_name,
            "collection_exists": False,
            "count_ok": False,
            "count": None,
            "count_error": None,
            "peek_ok": False,
            "peek_error": None,
            "embedding_dim": None,
            "query_ok": False,
            "query_error": None,
            "ckpt_lines": 0,
            "sample_size": 0,
            "sample_found": None,
            "sample_missing": None,
            "sample_missing_ratio": None,
        }

        ckpt_path = config.CHECKPOINT_DIR / f"embed_{target}.ckpt"
        row["ckpt_lines"] = _count_lines(ckpt_path)

        try:
            client = QdrantClient(path=str(config.QDRANT_DIR))
        except Exception as exc:  # noqa: BLE001
            row["count_error"] = f"open qdrant failed: {type(exc).__name__}: {exc}"
            rows.append(row)
            continue

        try:
            print(f"[health] {target}: collection_exists ...", flush=True)
            row["collection_exists"] = client.collection_exists(coll_name)
        except Exception as exc:  # noqa: BLE001
            row["count_error"] = f"collection_exists failed: {type(exc).__name__}: {exc}"
            rows.append(row)
            _close_client(client)
            continue

        if not row["collection_exists"]:
            row["count_error"] = "collection not found"
            rows.append(row)
            _close_client(client)
            continue

        try:
            print(f"[health] {target}: count exact={bool(args.exact_count)} ...", flush=True)
            row["count"] = int(client.count(coll_name, exact=bool(args.exact_count)).count)
            row["count_ok"] = True
        except Exception as exc:  # noqa: BLE001
            row["count_error"] = f"{type(exc).__name__}: {exc}"

        try:
            print(f"[health] {target}: peek first point ...", flush=True)
            client.scroll(
                collection_name=coll_name,
                limit=1,
                with_payload=False,
                with_vectors=False,
            )
            row["peek_ok"] = True
            row["embedding_dim"] = int(config.EMBEDDING_DIM)
        except Exception as exc:  # noqa: BLE001
            row["peek_error"] = f"{type(exc).__name__}: {exc}"

        if args.query and row["embedding_dim"]:
            try:
                print(f"[health] {target}: query vector index ...", flush=True)
                client.query_points(
                    collection_name=coll_name,
                    query=[0.0] * int(row["embedding_dim"]),
                    limit=1,
                    with_payload=False,
                    with_vectors=False,
                )
                row["query_ok"] = True
            except Exception as exc:  # noqa: BLE001
                row["query_error"] = f"{type(exc).__name__}: {exc}"

        sample_ids = _reservoir_sample(ckpt_path, args.sample)
        row["sample_size"] = len(sample_ids)
        if sample_ids:
            try:
                print(f"[health] {target}: retrieve sample {len(sample_ids)} ...", flush=True)
                found = client.retrieve(
                    collection_name=coll_name,
                    ids=[_point_id(rid) for rid in sample_ids],
                    with_payload=False,
                    with_vectors=False,
                )
                row["sample_found"] = len(found)
                row["sample_missing"] = len(sample_ids) - row["sample_found"]
                row["sample_missing_ratio"] = round(row["sample_missing"] / len(sample_ids), 6)
            except Exception as exc:  # noqa: BLE001
                row["query_error"] = (
                    (row["query_error"] + " | ") if row["query_error"] else ""
                ) + f"sample_get failed: {type(exc).__name__}: {exc}"

        rows.append(row)
        _close_client(client)

    print(json.dumps(rows, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
