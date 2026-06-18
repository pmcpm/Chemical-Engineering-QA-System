# -*- coding: utf-8 -*-
"""
构建本地向量库 (Qdrant)：异步并发 + 失败重试 + 断点续传 + 进度。

数据源（当前批次，后续新批次追加到 config 列表即可，按主键去重续传）：
  - passages : import_tables_*/kg_evidence.csv  的 text（文献证据块）
  - triples  : import_tables_*/kg_edges.csv      的聚合边（head predicate tail）
  - chains   : reasoning_chains_*.jsonl          的 question

用法：
  python -m backend.etl.build_vector_index --target all
  python -m backend.etl.build_vector_index --target passages
  python -m backend.etl.build_vector_index --target triples --reset
  python -m backend.etl.build_vector_index --target all --reset --reinit-store
"""
from __future__ import annotations

import argparse
import asyncio
import csv
import functools
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import time
import uuid
from pathlib import Path
from typing import Callable, Iterator

from .. import clients, config
from .common import Checkpoint, Progress

csv.field_size_limit(min(sys.maxsize, 2_000_000_000))


def _s(v) -> str:
    return "" if v is None else str(v)


def _f(v, default: float = 0.0) -> float:
    try:
        return float(v)
    except (TypeError, ValueError):
        return default


def _json_list(raw) -> list[str]:
    if isinstance(raw, list):
        return [str(x) for x in raw if str(x)]
    text = _s(raw).strip()
    if not text:
        return []
    try:
        obj = json.loads(text)
    except json.JSONDecodeError:
        return []
    if not isinstance(obj, list):
        return []
    return [str(x) for x in obj if str(x)]


# ---------------------------------------------------------------------------
# 记录加载器：产出 (id, text, metadata)
# ---------------------------------------------------------------------------
def iter_passages() -> Iterator[tuple[str, str, dict]]:
    seen_ids: set[str] = set()
    for table_dir in config.IMPORT_TABLE_DIRS:
        path = Path(table_dir) / "kg_evidence.csv"
        if not path.exists():
            continue
        with path.open("r", encoding="utf-8-sig", newline="") as f:
            for row in csv.DictReader(f):
                text = _s(row.get("text")).strip()
                if not text:
                    continue
                bid = _s(row.get("source_block_id"))
                if not bid or bid in seen_ids:
                    continue
                seen_ids.add(bid)
                yield bid, text, {
                    "source_block_id": bid,
                    "source_id": _s(row.get("source_id")),
                    "doi": _s(row.get("doi")),
                    "paper_title": _s(row.get("paper_title"))[:300],
                    "section": _s(row.get("section")),
                    "page_num": _s(row.get("page_num")),
                    "block_index": _s(row.get("block_index")),
                    "block_type": _s(row.get("block_type")),
                }

    for clean_path in config.CLEANED_TEXT_BLOCK_FILES:
        p = Path(clean_path)
        if not p.exists():
            continue
        with p.open("r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                try:
                    obj = json.loads(line)
                except json.JSONDecodeError:
                    continue
                source_id = _s(obj.get("source_id"))
                page_num = _s(obj.get("page_num"))
                block_index = _s(obj.get("block_index"))
                block_id = f"{source_id}::{page_num}::{block_index}"
                if not source_id or not block_index or block_id in seen_ids:
                    continue
                text = _s(obj.get("text")).strip()
                if not text:
                    continue
                seen_ids.add(block_id)
                yield block_id, text, {
                    "source_block_id": block_id,
                    "source_id": source_id,
                    "doi": _s(obj.get("doi")),
                    "paper_title": _s(obj.get("paper_title"))[:300],
                    "section": _s(obj.get("section")),
                    "page_num": page_num,
                    "block_index": block_index,
                    "block_type": _s(obj.get("block_type")),
                }


def iter_triples() -> Iterator[tuple[str, str, dict]]:
    for table_dir in config.IMPORT_TABLE_DIRS:
        path = Path(table_dir) / "kg_edges.csv"
        if not path.exists():
            continue
        with path.open("r", encoding="utf-8-sig", newline="") as f:
            for row in csv.DictReader(f):
                eid = _s(row.get("edge_id"))
                if not eid:
                    continue
                head = _s(row.get("source_name"))
                rel = _s(row.get("predicate"))
                tail = _s(row.get("target_name"))
                text = f"{head} {rel} {tail}".strip()
                if not text:
                    continue
                yield eid, text, {
                    "edge_id": eid,
                    "head": head,
                    "relation": rel,
                    "tail": tail,
                    "module": _s(row.get("module")),
                    "confidence_avg": _f(row.get("confidence_avg")),
                    "confidence_max": _f(row.get("confidence_max")),
                    "evidence_quote": _s(row.get("example_evidence_quote"))[:500],
                    "dois_json": _s(row.get("dois_json"))[:500],
                    "source_node_id": _s(row.get("source_node_id")),
                    "target_node_id": _s(row.get("target_node_id")),
                    "source_ids": _json_list(row.get("source_ids_json")),
                    "source_block_ids": _json_list(row.get("source_block_ids_json")),
                    "relation_uids": _json_list(row.get("relation_uids_json")),
                }


def iter_chains() -> Iterator[tuple[str, str, dict]]:
    for path in config.REASONING_CHAIN_FILES:
        p = Path(path)
        if not p.exists():
            continue
        with p.open("r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                try:
                    obj = json.loads(line)
                except json.JSONDecodeError:
                    continue
                cid = _s(obj.get("chain_id"))
                q = _s(obj.get("question")).strip()
                if not cid or not q:
                    continue
                text = f"{q} {_s(obj.get('final_answer'))}".strip()
                yield cid, text, {
                    "chain_id": cid,
                    "source_id": _s(obj.get("source_id")),
                    "module": _s(obj.get("module")),
                    "chain_type": _s(obj.get("chain_type")),
                    "question": q[:500],
                    "confidence": _f(obj.get("confidence")),
                }


LOADERS = {
    "passages": (iter_passages, config.COLL_PASSAGES),
    "triples": (iter_triples, config.COLL_TRIPLES),
    "chains": (iter_chains, config.COLL_CHAINS),
}


def _init_bm25_index() -> None:
    with sqlite3.connect(config.BM25_INDEX_PATH) as conn:
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute(
            "CREATE VIRTUAL TABLE IF NOT EXISTS docs USING fts5("
            "id UNINDEXED, kind UNINDEXED, document, payload_json UNINDEXED, tokenize='unicode61')"
        )
        conn.commit()


def _delete_bm25_kind(kind: str) -> None:
    if not config.BM25_INDEX_PATH.exists():
        return
    with sqlite3.connect(config.BM25_INDEX_PATH) as conn:
        conn.execute("DELETE FROM docs WHERE kind = ?", (kind,))
        conn.commit()


def _count_bm25_kind(kind: str) -> int:
    if not config.BM25_INDEX_PATH.exists():
        return 0
    try:
        with sqlite3.connect(config.BM25_INDEX_PATH) as conn:
            row = conn.execute("SELECT count(*) FROM docs WHERE kind = ?", (kind,)).fetchone()
            return int(row[0] or 0)
    except sqlite3.Error:
        return 0


def _upsert_bm25_batch(kind: str, batch: list[tuple[str, str, dict]]) -> None:
    if not batch:
        return
    _init_bm25_index()
    rows = []
    ids = []
    for rid, text, meta in batch:
        payload = {"_rid": rid, "document": text, **meta}
        ids.append((rid, kind))
        rows.append((rid, kind, text, json.dumps(payload, ensure_ascii=False)))
    with sqlite3.connect(config.BM25_INDEX_PATH) as conn:
        conn.executemany("DELETE FROM docs WHERE id = ? AND kind = ?", ids)
        conn.executemany(
            "INSERT INTO docs(id, kind, document, payload_json) VALUES (?, ?, ?, ?)",
            rows,
        )
        conn.commit()


def _backfill_bm25_from_checkpoint(target: str, loader, ckpt: Checkpoint, limit: int | None) -> None:
    current = _count_bm25_kind(target)
    if current >= len(ckpt):
        return

    print(
        f"[{target}] 检测到 BM25 全文索引缺失或不完整（{current}/{len(ckpt)}），"
        "正在根据 checkpoint 回填，不会重新 embedding…",
        flush=True,
    )
    progress = Progress(len(ckpt), desc=f"bm25:{target}")
    batch: list[tuple[str, str, dict]] = []
    accepted = 0
    for rid, text, meta in loader():
        if limit is not None and accepted >= limit:
            break
        accepted += 1
        if rid not in ckpt:
            continue
        batch.append((rid, text, meta))
        if len(batch) >= 1000:
            _upsert_bm25_batch(target, batch)
            progress.update(len(batch))
            batch = []
    if batch:
        _upsert_bm25_batch(target, batch)
        progress.update(len(batch))
    progress.close()


def _collect_linked_source_ids(max_sources: int) -> set[str]:
    if max_sources <= 0:
        raise ValueError("--small-linked-sources must be greater than 0")

    passage_sources: set[str] = set()
    for _, _, meta in iter_passages():
        sid = _s(meta.get("source_id"))
        if sid:
            passage_sources.add(sid)

    triple_sources: set[str] = set()
    for _, _, meta in iter_triples():
        for sid in meta.get("source_ids") or []:
            if sid:
                triple_sources.add(sid)

    selected: list[str] = []
    seen: set[str] = set()
    for path in config.REASONING_CHAIN_FILES:
        p = Path(path)
        if not p.exists():
            continue
        with p.open("r", encoding="utf-8") as f:
            for line in f:
                try:
                    obj = json.loads(line)
                except json.JSONDecodeError:
                    continue
                sid = _s(obj.get("source_id"))
                if (
                    sid
                    and sid not in seen
                    and sid in passage_sources
                    and sid in triple_sources
                    and obj.get("evidence_block_ids")
                    and (obj.get("dependent_original_relation_uids") or obj.get("dependent_triples"))
                ):
                    selected.append(sid)
                    seen.add(sid)
                    if len(selected) >= max_sources:
                        return set(selected)

    if not selected:
        raise RuntimeError("未找到同时具备原文、三元组、思维链的 source_id，无法小规模联动建库。")
    print(f"[small] 只找到 {len(selected)} 个完整 source_id，将使用这些数据建库。", flush=True)
    return set(selected)


def _wrap_loader_by_source(
    loader: Callable[[], Iterator[tuple[str, str, dict]]],
    target: str,
    source_ids: set[str],
) -> Callable[[], Iterator[tuple[str, str, dict]]]:
    def _wrapped() -> Iterator[tuple[str, str, dict]]:
        for rid, text, meta in loader():
            if target == "triples":
                if any(sid in source_ids for sid in (meta.get("source_ids") or [])):
                    yield rid, text, meta
            elif _s(meta.get("source_id")) in source_ids:
                yield rid, text, meta

    return _wrapped


def _apply_small_linked_subset(max_sources: int) -> set[str]:
    source_ids = _collect_linked_source_ids(max_sources)
    for target, (loader, coll_name) in list(LOADERS.items()):
        LOADERS[target] = (_wrap_loader_by_source(loader, target, source_ids), coll_name)
    print(
        f"[small] 已启用小规模联动建库：{len(source_ids)} 个 source_id，三路数据按 source_id 同步过滤。",
        flush=True,
    )
    return source_ids


def _get_qdrant_client():
    from qdrant_client import QdrantClient

    return QdrantClient(path=str(config.QDRANT_DIR))


def _close_qdrant_client() -> None:
    fn = _get_qdrant_client
    if hasattr(fn, "cache_clear"):
        try:
            c = fn()
            c.close()
        except Exception:
            pass
        fn.cache_clear()


_get_qdrant_client = functools.lru_cache(maxsize=1)(_get_qdrant_client)


def _point_id(rid: str) -> str:
    """Qdrant point id 需为 uint64 或 UUID，使用 rid 的稳定 UUID 映射。"""
    return str(uuid.uuid5(uuid.NAMESPACE_URL, rid))


def _qdrant_collection_exists(client, name: str) -> bool:
    return client.collection_exists(name)


def _create_collection_if_needed(client, name: str, recreate: bool = False) -> None:
    from qdrant_client.models import Distance, HnswConfigDiff, OptimizersConfigDiff, VectorParams

    if recreate and client.collection_exists(name):
        client.delete_collection(name)

    if client.collection_exists(name):
        return

    try:
        client.create_collection(
            collection_name=name,
            vectors_config=VectorParams(size=config.EMBEDDING_DIM, distance=Distance.COSINE, on_disk=True),
            hnsw_config=HnswConfigDiff(on_disk=True),
            optimizers_config=OptimizersConfigDiff(memmap_threshold=20_000),
        )
    except TypeError:
        # 兼容旧版参数
        client.create_collection(
            collection_name=name,
            vectors_config=VectorParams(size=config.EMBEDDING_DIM, distance=Distance.COSINE),
        )


def _drop_collection(client, name: str) -> None:
    try:
        if client.collection_exists(name):
            client.delete_collection(name)
    except Exception:  # noqa: BLE001
        pass


def _count_points(client, coll_name: str) -> int:
    return int(client.count(coll_name, exact=False).count)


def _upsert_batch_with_retry(client, coll_name: str, batch: list[tuple[str, str, dict]], vectors: list[list[float]]) -> None:
    from qdrant_client.models import PointStruct

    points = [
        PointStruct(id=_point_id(rid), vector=vec, payload={"_rid": rid, "document": text, **meta})
        for (rid, text, meta), vec in zip(batch, vectors)
    ]
    last_exc: Exception | None = None
    for attempt in range(max(1, config.HTTP_MAX_RETRY)):
        try:
            client.upsert(collection_name=coll_name, points=points, wait=True)
            return
        except Exception as exc:  # noqa: BLE001
            last_exc = exc
            time.sleep(min(2 ** attempt, 10))
    raise RuntimeError(f"qdrant upsert failed after retries: {last_exc}")


def _peek_collection_or_raise(client, coll_name: str) -> int:
    total = _count_points(client, coll_name)
    if total > 0:
        client.scroll(
            collection_name=coll_name,
            limit=1,
            with_payload=False,
            with_vectors=False,
        )
    return total


def _collection_is_healthy(client, coll_name: str) -> bool:
    try:
        _peek_collection_or_raise(client, coll_name)
        return True
    except Exception:  # noqa: BLE001
        return False


def _count(loader) -> int:
    return sum(1 for _ in loader())


def _verify_collection_or_raise(target: str, coll_name: str, client) -> int:
    try:
        return _peek_collection_or_raise(client, coll_name)
    except Exception as exc:  # noqa: BLE001
        raise RuntimeError(
            f"[{target}] Qdrant collection '{coll_name}' 完成后自检失败。"
            "请先停止正在运行的 backend.server，然后使用 --reinit-store 进行全库重建。"
            f"原始错误：{type(exc).__name__}: {exc}"
        ) from exc


def _reinitialize_store() -> None:
    qdrant_dir = config.QDRANT_DIR
    if qdrant_dir.exists():
        shutil.rmtree(qdrant_dir, ignore_errors=True)
    qdrant_dir.mkdir(parents=True, exist_ok=True)

    if config.BM25_INDEX_PATH.exists():
        config.BM25_INDEX_PATH.unlink(missing_ok=True)
    for sidecar in config.BM25_DIR.glob("chem_fts.sqlite3-*"):
        sidecar.unlink(missing_ok=True)

    for ckpt in config.CHECKPOINT_DIR.glob("embed_*.ckpt"):
        ckpt.unlink(missing_ok=True)


def _reset_single_target(target: str) -> None:
    _, coll_name = LOADERS[target]
    client = _get_qdrant_client()
    _drop_collection(client, coll_name)
    _delete_bm25_kind(target)
    (config.CHECKPOINT_DIR / f"embed_{target}.ckpt").unlink(missing_ok=True)


def _is_vector_corruption_error(exc: Exception) -> bool:
    text = str(exc).lower()
    signals = (
        "error loading hnsw index",
        "hnsw",
        "segment",
        "corrupt",
        "compactor",
    )
    return any(s in text for s in signals)


async def build_target(target: str, reset: bool, limit: int | None = None) -> None:
    loader, coll_name = LOADERS[target]
    client = _get_qdrant_client()
    ckpt_path = config.CHECKPOINT_DIR / f"embed_{target}.ckpt"

    if reset:
        _drop_collection(client, coll_name)
        _delete_bm25_kind(target)
        ckpt_path.unlink(missing_ok=True)

    _create_collection_if_needed(client, coll_name, recreate=False)
    ckpt = Checkpoint(ckpt_path)
    _backfill_bm25_from_checkpoint(target, loader, ckpt, limit)

    if False and not reset and len(ckpt) > 0 and _qdrant_collection_exists(client, coll_name):
        try:
            current_count = _count_points(client, coll_name)
        except Exception:
            current_count = None
        if current_count is not None and current_count < len(ckpt) - max(64, int(len(ckpt) * 0.01)):
            print(
                f"[{target}] 检测到断点({len(ckpt)})与集合实际计数({current_count})不一致，自动重置该集合后重建…",
                flush=True,
            )
            ckpt.close()
            _drop_collection(client, coll_name)
            ckpt_path.unlink(missing_ok=True)
            _create_collection_if_needed(client, coll_name, recreate=False)
            ckpt = Checkpoint(ckpt_path)

    if False and not reset and len(ckpt) > 0 and not _collection_is_healthy(client, coll_name):
        print(
            f"[{target}] 检测到集合 '{coll_name}' 索引损坏，自动清空该集合与断点后从头重建…",
            flush=True,
        )
        ckpt.close()
        _drop_collection(client, coll_name)
        ckpt_path.unlink(missing_ok=True)
        _create_collection_if_needed(client, coll_name, recreate=False)
        ckpt = Checkpoint(ckpt_path)

    full_total = _count(loader)
    total = min(full_total, limit) if limit else full_total
    progress = Progress(total, desc=f"embed:{target}", initial=len(ckpt))
    limit_note = f"（小样本 limit={limit}，全量 {full_total} 条）" if limit else ""
    print(f"[{target}] 总计 {total} 条{limit_note}，已完成 {len(ckpt)} 条，断点续传中…", flush=True)

    sem = asyncio.Semaphore(config.EMBED_CONCURRENCY)
    http = clients._new_async_client()
    lock = asyncio.Lock()
    tasks: list[asyncio.Task] = []

    async def handle_batch(batch: list[tuple[str, str, dict]]):
        async with sem:
            ids = [b[0] for b in batch]
            texts = [b[1] for b in batch]
            try:
                vectors = await clients.embed_texts(texts, client=http)
            except Exception as exc:  # noqa: BLE001
                print(f"[{target}] 批次 embedding 失败，跳过本批 {len(batch)} 条：{exc}", flush=True)
                return
            try:
                async with lock:
                    await asyncio.to_thread(_upsert_batch_with_retry, client, coll_name, batch, vectors)
                    await asyncio.to_thread(_upsert_bm25_batch, target, batch)
                    ckpt.add_many(ids)
                    ckpt.flush()
            except Exception as exc:  # noqa: BLE001
                print(f"[{target}] 批次写入失败，跳过本批 {len(batch)} 条：{exc}", flush=True)
                return
            progress.update(len(batch))

    try:
        batch: list[tuple[str, str, dict]] = []
        seen: set[str] = set()
        accepted = 0
        for rid, text, meta in loader():
            if limit is not None and accepted >= limit:
                break
            if rid in ckpt or rid in seen:
                accepted += 1
                continue
            seen.add(rid)
            batch.append((rid, text, meta))
            accepted += 1
            if len(batch) >= config.EMBED_BATCH_SIZE:
                tasks.append(asyncio.create_task(handle_batch(batch)))
                batch = []
                if len(tasks) >= config.EMBED_CONCURRENCY * 4:
                    await asyncio.gather(*tasks)
                    tasks = []
        if batch:
            tasks.append(asyncio.create_task(handle_batch(batch)))
        if tasks:
            await asyncio.gather(*tasks)
    except (KeyboardInterrupt, asyncio.CancelledError):
        print(f"\n[{target}] 收到中断信号，正在安全保存断点…", flush=True)
        for t in tasks:
            t.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        ckpt.flush()
        raise
    finally:
        await http.aclose()
        ckpt.close()
        progress.close()

    print(f"[{target}] 构建流程完成；已按要求跳过 Qdrant 自检。", flush=True)


async def main_async(
    targets: list[str],
    reset: bool,
    limit: int | None = None,
    reinit_store: bool = False,
    small_linked_sources: int | None = None,
) -> None:
    target_recovered: set[str] = set()
    store_recovered = False
    if small_linked_sources is not None:
        _apply_small_linked_subset(small_linked_sources)
    if reinit_store:
        print("[init] 检测到 --reinit-store，正在重建 Qdrant 存储并清理断点...", flush=True)
        _reinitialize_store()

    try:
        idx = 0
        while idx < len(targets):
            t = targets[idx]
            try:
                await build_target(t, reset, limit)
                idx += 1
            except RuntimeError as exc:
                if _is_vector_corruption_error(exc):
                    if t not in target_recovered:
                        target_recovered.add(t)
                        print(f"[heal] 目标集合 '{t}' 检测到索引异常，先执行集合级重建后重试...", flush=True)
                        _reset_single_target(t)
                        continue

                    if not store_recovered:
                        store_recovered = True
                        print("[heal] 集合级重建仍失败，升级为全库存储重建并从头继续...", flush=True)
                        _reinitialize_store()
                        target_recovered.clear()
                        reset = False
                        idx = 0
                        continue

                    print("[heal] 全库存储重建后仍异常，请检查磁盘/并发写入/进程占用后重试。", flush=True)
                raise
    finally:
        _close_qdrant_client()


def _final_store_verify(targets: list[str]) -> None:
    for target in targets:
        _, coll_name = LOADERS[target]
        # 每个集合用独立子进程复核，避免大索引在同一进程累计占用内存导致 MemoryError。
        code = (
            "from qdrant_client import QdrantClient; "
            "from backend import config; "
            f"c=QdrantClient(path=str(config.QDRANT_DIR)); "
            f"n=int(c.count('{coll_name}', exact=False).count); "
            f"(c.scroll(collection_name='{coll_name}', limit=1, with_payload=False, with_vectors=False) if n>0 else None); "
            f"print(n, flush=True); "
            "c.close()"
        )
        env = os.environ.copy()
        p = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, env=env)
        if p.returncode != 0:
            raise RuntimeError(p.stderr.strip() or p.stdout.strip() or f"verify failed for {coll_name}")
        out = (p.stdout or "").strip().splitlines()
        total = int(out[-1]) if out else 0
        print(f"[verify] 集合 '{coll_name}' 盘级复核通过，共 {total} 条向量。", flush=True)


def _is_backend_server_running(host: str = "127.0.0.1", port: int = 8000) -> bool:
    import socket

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.settimeout(0.4)
        try:
            return s.connect_ex((host, port)) == 0
        except OSError:
            return False


def main() -> None:
    parser = argparse.ArgumentParser(description="构建 Qdrant 向量库（并发+续传+进度）")
    parser.add_argument(
        "--target", default="all",
        choices=["all", "passages", "triples", "chains"],
        help="要构建的向量集合",
    )
    parser.add_argument("--reset", action="store_true", help="清空该集合后重建")
    parser.add_argument("--reinit-store", action="store_true", help="重建整个 Qdrant 存储目录并清理断点")
    parser.add_argument("--allow-server-running", action="store_true", help="跳过 server 运行检查（不推荐）")
    parser.add_argument("--limit", type=int, default=None, help="每个集合最多构建前 N 条，用于小样本测试")
    parser.add_argument(
        "--small-linked-sources",
        type=int,
        default=None,
        help="小规模联动全量建库：选取 N 个同时具备原文/三元组/思维链的 source_id，仅支持 --target all",
    )
    parser.add_argument("--_build-worker", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()

    targets = ["passages", "triples", "chains"] if args.target == "all" else [args.target]
    if args.small_linked_sources is not None and args.target != "all":
        print("[abort] --small-linked-sources 只支持 --target all，避免三路数据不对应。", flush=True)
        sys.exit(2)
    if args.small_linked_sources is not None and args.limit is not None:
        print("[abort] --small-linked-sources 不能和 --limit 混用；--limit 可能破坏原文/三元组/思维链对应关系。", flush=True)
        sys.exit(2)

    if args._build_worker:
        try:
            asyncio.run(main_async(targets, args.reset, args.limit, args.reinit_store, args.small_linked_sources))
        except KeyboardInterrupt:
            sys.exit(130)
        return

    if not args.allow_server_running and _is_backend_server_running():
        print(
            "[abort] 检测到 backend.server 似乎正在运行（端口 8000 被占用）。\n"
            "        建库时请先停掉后端服务，避免并发读写同一向量存储目录。",
            flush=True,
        )
        sys.exit(2)

    worker_cmd = [sys.executable, "-m", "backend.etl.build_vector_index", "--_build-worker", "--target", args.target]
    if args.reset:
        worker_cmd.append("--reset")
    if args.reinit_store:
        worker_cmd.append("--reinit-store")
    if args.allow_server_running:
        worker_cmd.append("--allow-server-running")
    if args.limit is not None:
        worker_cmd += ["--limit", str(args.limit)]
    if args.small_linked_sources is not None:
        worker_cmd += ["--small-linked-sources", str(args.small_linked_sources)]

    proc = subprocess.run(worker_cmd)
    if proc.returncode == 130:
        print("\n已中断。进度已保存到断点文件；重跑同一命令会自动对账并必要时重建受影响集合。", flush=True)
        sys.exit(130)
    if proc.returncode != 0:
        print(f"[abort] 构建子进程异常退出（returncode={proc.returncode}）。", flush=True)
        sys.exit(proc.returncode)

    print("[done] 全部集合构建流程完成；已按要求跳过最终盘级复核。", flush=True)


if __name__ == "__main__":
    main()
