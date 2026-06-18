# -*- coding: utf-8 -*-
"""
把 KG 导入表写入本地 Neo4j：批量 UNWIND + 断点续传 + 进度。

数据源（多批次可在 config.IMPORT_TABLE_DIRS 追加）：
  - kg_nodes.csv -> (:KGEntity)
  - kg_edges.csv -> (:KGEntity)-[:KG_RELATION {predicate, ...}]->(:KGEntity)

MVP 采用单一关系类型 :KG_RELATION，predicate 存为属性（与官方
neo4j_import_example.cypher 一致），避免动态关系类型的复杂度。

用法：
  python -m backend.etl.load_neo4j            # 建约束 + 导入 nodes + edges（续传）
  python -m backend.etl.load_neo4j --reset    # 先清空全库再导入
"""
from __future__ import annotations

import argparse
import csv
import sys
from pathlib import Path
from typing import Iterator

from .. import config
from .common import Checkpoint, Progress

csv.field_size_limit(min(sys.maxsize, 2_000_000_000))


def _s(v) -> str:
    return "" if v is None else str(v)


def _i(v):
    try:
        return int(v)
    except (TypeError, ValueError):
        return None


def _f(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def _driver():
    from neo4j import GraphDatabase

    return GraphDatabase.driver(
        config.NEO4J_URI, auth=(config.NEO4J_USER, config.NEO4J_PASSWORD)
    )


CONSTRAINTS = [
    "CREATE CONSTRAINT kg_node_id IF NOT EXISTS FOR (n:KGEntity) REQUIRE n.node_id IS UNIQUE",
    "CREATE INDEX kg_entity_name IF NOT EXISTS FOR (n:KGEntity) ON (n.canonical_name)",
    "CREATE INDEX kg_entity_type IF NOT EXISTS FOR (n:KGEntity) ON (n.entity_type)",
    "CREATE INDEX kg_entity_module IF NOT EXISTS FOR (n:KGEntity) ON (n.module)",
    "CREATE INDEX kg_rel_edge_id IF NOT EXISTS FOR ()-[r:KG_RELATION]-() ON (r.edge_id)",
    "CREATE INDEX kg_rel_predicate IF NOT EXISTS FOR ()-[r:KG_RELATION]-() ON (r.predicate)",
]

NODE_CYPHER = """
UNWIND $rows AS row
MERGE (n:KGEntity {node_id: row.node_id})
SET n.canonical_name = row.canonical_name,
    n.entity_type = row.entity_type,
    n.neo4j_label = row.neo4j_label,
    n.layer = row.layer,
    n.module = row.module,
    n.mention_count = row.mention_count,
    n.paper_count = row.paper_count,
    n.confidence_avg = row.confidence_avg,
    n.confidence_max = row.confidence_max,
    n.example_doi = row.example_doi,
    n.example_paper_title = row.example_paper_title
"""

EDGE_CYPHER = """
UNWIND $rows AS row
MATCH (s:KGEntity {node_id: row.source_node_id})
MATCH (t:KGEntity {node_id: row.target_node_id})
MERGE (s)-[r:KG_RELATION {edge_id: row.edge_id}]->(t)
SET r.predicate = row.predicate,
    r.neo4j_relationship_type = row.neo4j_relationship_type,
    r.module = row.module,
    r.evidence_count = row.evidence_count,
    r.paper_count = row.paper_count,
    r.confidence_avg = row.confidence_avg,
    r.confidence_max = row.confidence_max,
    r.example_evidence_quote = row.example_evidence_quote,
    r.dois_json = row.dois_json
"""


def iter_nodes() -> Iterator[dict]:
    for table_dir in config.IMPORT_TABLE_DIRS:
        path = Path(table_dir) / "kg_nodes.csv"
        if not path.exists():
            continue
        # utf-8-sig 兼容 Excel/工具导出的 BOM 头，避免 \ufeffnode_id 读不到。
        with path.open("r", encoding="utf-8-sig", newline="") as f:
            for row in csv.DictReader(f):
                nid = _s(row.get("node_id"))
                if not nid:
                    continue
                yield {
                    "node_id": nid,
                    "canonical_name": _s(row.get("canonical_name")),
                    "entity_type": _s(row.get("entity_type")),
                    "neo4j_label": _s(row.get("neo4j_label")),
                    "layer": _s(row.get("layer")),
                    "module": _s(row.get("module")),
                    "mention_count": _i(row.get("mention_count")),
                    "paper_count": _i(row.get("paper_count")),
                    "confidence_avg": _f(row.get("confidence_avg")),
                    "confidence_max": _f(row.get("confidence_max")),
                    "example_doi": _s(row.get("example_doi")),
                    "example_paper_title": _s(row.get("example_paper_title"))[:300],
                }


def iter_edges() -> Iterator[dict]:
    for table_dir in config.IMPORT_TABLE_DIRS:
        path = Path(table_dir) / "kg_edges.csv"
        if not path.exists():
            continue
        with path.open("r", encoding="utf-8-sig", newline="") as f:
            for row in csv.DictReader(f):
                eid = _s(row.get("edge_id"))
                if not eid:
                    continue
                yield {
                    "edge_id": eid,
                    "source_node_id": _s(row.get("source_node_id")),
                    "target_node_id": _s(row.get("target_node_id")),
                    "predicate": _s(row.get("predicate")),
                    "neo4j_relationship_type": _s(row.get("neo4j_relationship_type")),
                    "module": _s(row.get("module")),
                    "evidence_count": _i(row.get("evidence_count")),
                    "paper_count": _i(row.get("paper_count")),
                    "confidence_avg": _f(row.get("confidence_avg")),
                    "confidence_max": _f(row.get("confidence_max")),
                    "example_evidence_quote": _s(row.get("example_evidence_quote"))[:500],
                    "dois_json": _s(row.get("dois_json"))[:500],
                }


def _count(loader) -> int:
    return sum(1 for _ in loader())


def load_phase(driver, loader, cypher: str, key: str, ckpt_name: str, desc: str) -> None:
    ckpt = Checkpoint(config.CHECKPOINT_DIR / ckpt_name)
    total = _count(loader)
    progress = Progress(total, desc=desc, initial=len(ckpt))
    print(f"[{desc}] 总计 {total}，已完成 {len(ckpt)}，断点续传中…", flush=True)

    batch: list[dict] = []
    batch_keys: list[str] = []

    def flush_batch():
        if not batch:
            return
        with driver.session() as session:
            session.run(cypher, rows=batch)
        ckpt.add_many(batch_keys)
        ckpt.flush()
        progress.update(len(batch))
        batch.clear()
        batch_keys.clear()

    for row in loader():
        rid = row[key]
        if rid in ckpt:
            continue
        batch.append(row)
        batch_keys.append(rid)
        if len(batch) >= config.NEO4J_BATCH_SIZE:
            flush_batch()
    flush_batch()
    ckpt.close()
    progress.close()


def main() -> None:
    parser = argparse.ArgumentParser(description="导入 KG 到 Neo4j（批量+续传+进度）")
    parser.add_argument("--reset", action="store_true", help="先清空全库与续传记录再导入")
    parser.add_argument("--only", choices=["nodes", "edges"], help="只导入某一阶段")
    args = parser.parse_args()

    driver = _driver()
    try:
        if args.reset:
            print("⚠️ --reset：清空 Neo4j 全库…", flush=True)
            with driver.session() as session:
                session.run("MATCH (n) DETACH DELETE n")
            for name in ("neo4j_nodes.ckpt", "neo4j_edges.ckpt"):
                (config.CHECKPOINT_DIR / name).unlink(missing_ok=True)

        with driver.session() as session:
            for c in CONSTRAINTS:
                session.run(c)
        print("✅ 约束/索引就绪", flush=True)

        if args.only in (None, "nodes"):
            load_phase(driver, iter_nodes, NODE_CYPHER, "node_id", "neo4j_nodes.ckpt", "neo4j:nodes")
        if args.only in (None, "edges"):
            load_phase(driver, iter_edges, EDGE_CYPHER, "edge_id", "neo4j_edges.ckpt", "neo4j:edges")
        print("🎉 Neo4j 导入完成", flush=True)
    finally:
        driver.close()


if __name__ == "__main__":
    main()
