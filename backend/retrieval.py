# -*- coding: utf-8 -*-
"""
混合检索：向量(Qdrant) + 图谱(Neo4j) + 重排(rerank API)，组装成前端 Evidence 结构。

Evidence 结构与 src/types.ts 对齐：
  { status, maxScore, triples[], cots[], passages[], graph{nodes,edges}, retrieval{...} }
"""
from __future__ import annotations

import asyncio
import functools
import json
import re
import sqlite3
from typing import Any

from . import clients, config


# ---------------------------------------------------------------------------
# 资源缓存：Qdrant client / Neo4j driver / 推理链全量索引
# ---------------------------------------------------------------------------
def _qdrant():
    from qdrant_client import QdrantClient

    return QdrantClient(path=str(config.QDRANT_DIR))


_qdrant = functools.lru_cache(maxsize=1)(_qdrant)


def _vector_collections() -> dict[str, dict]:
    client = _qdrant()
    out: dict[str, dict] = {}
    for name in (config.COLL_PASSAGES, config.COLL_TRIPLES, config.COLL_CHAINS):
        try:
            exists = client.collection_exists(name)
            cnt = int(client.count(name, exact=False).count) if exists else 0
            out[name] = {"ok": bool(exists), "count": cnt, "error": None}
        except Exception as exc:  # noqa: BLE001
            out[name] = {"ok": False, "count": None, "error": f"{type(exc).__name__}: {exc}"}
    return out


@functools.lru_cache(maxsize=1)
def _neo4j():
    try:
        from neo4j import GraphDatabase

        drv = GraphDatabase.driver(
            config.NEO4J_URI, auth=(config.NEO4J_USER, config.NEO4J_PASSWORD)
        )
        drv.verify_connectivity()
        return drv
    except Exception:  # noqa: BLE001
        return None


@functools.lru_cache(maxsize=1)
def _chain_index() -> dict[str, dict]:
    """把推理链 JSONL 读入内存，按 chain_id 建索引（约 1.9 万条，内存可控）。"""
    idx: dict[str, dict] = {}
    for path in config.REASONING_CHAIN_FILES:
        try:
            with open(path, "r", encoding="utf-8") as f:
                for line in f:
                    line = line.strip()
                    if not line:
                        continue
                    obj = json.loads(line)
                    cid = obj.get("chain_id")
                    if cid:
                        idx[cid] = obj
        except FileNotFoundError:
            continue
    return idx


# ---------------------------------------------------------------------------
# 组装：把 qdrant 命中转换为前端结构
# ---------------------------------------------------------------------------
def _chain_to_cot(chain: dict) -> dict:
    steps = []
    for s in chain.get("steps", []):
        steps.append({
            "step": s.get("step"),
            "thought": s.get("statement", ""),
            "based_on": s.get("triple_ids") or s.get("original_relation_uids") or [],
            "evidence_block_ids": s.get("evidence_block_ids", []),
        })
    return {
        "id": chain.get("chain_id"),
        "question": chain.get("question", ""),
        "chain_of_thought": steps,
        "final_conclusion": chain.get("final_answer", ""),
        "module": chain.get("module"),
        "confidence": chain.get("confidence"),
        "source": chain.get("source_id"),
    }


async def _graph_expand(seed_node_ids: list[str], hop: int, max_nodes: int = 60) -> dict:
    drv = _neo4j()
    if drv is None or not seed_node_ids or hop <= 0:
        return {"nodes": [], "edges": [], "cypher": "", "cypherParams": {}}
    cypher = (
        "MATCH (s:KGEntity) WHERE s.node_id IN $ids "
        f"MATCH p=(s)-[:KG_RELATION*1..{int(hop)}]-(t:KGEntity) "
        "WITH nodes(p) AS ns, relationships(p) AS rs "
        "UNWIND rs AS r "
        "WITH startNode(r) AS a, endNode(r) AS b, r LIMIT $limit "
        "RETURN a.node_id AS sid, a.canonical_name AS sname, "
        "b.node_id AS tid, b.canonical_name AS tname, "
        "r.predicate AS rel, r.neo4j_relationship_type AS rel_type, "
        "r.module AS module, r.confidence_avg AS conf, r.edge_id AS eid"
    )

    def _run():
        with drv.session() as session:
            return list(session.run(cypher, ids=seed_node_ids, limit=max_nodes * 4))

    rows = await asyncio.to_thread(_run)
    nodes: dict[str, dict] = {}
    edges: list[dict] = []
    for r in rows:
        for nid, name in ((r["sid"], r["sname"]), (r["tid"], r["tname"])):
            if nid and nid not in nodes:
                nodes[nid] = {"id": nid, "label": name or nid, "type": "entity"}
        edges.append({
            "source": r["sid"], "target": r["tid"],
            "label": _pretty_relation_label(r["rel"], r["rel_type"], r["module"]),
            "tripleId": r["eid"],
        })
        if len(nodes) >= max_nodes:
            break
    return {
        "nodes": list(nodes.values()),
        "edges": edges,
        "cypher": cypher,
        "cypherParams": {
            "ids": seed_node_ids,
            "hop": int(hop),
            "limit": max_nodes * 4,
        },
    }


def _query_collection(client, coll_name: str, query_vec: list[float], top_k: int) -> list[dict]:
    try:
        if not client.collection_exists(coll_name):
            return []
    except Exception:
        return []
    try:
        res = client.query_points(
            collection_name=coll_name,
            query=query_vec,
            limit=top_k,
            with_payload=True,
            with_vectors=False,
        )
        points = res.points if hasattr(res, "points") else (res or [])
    except Exception as exc:  # noqa: BLE001
        print(f"[warn] qdrant query failed, degrade to empty hits: {type(exc).__name__}: {exc}", flush=True)
        return []

    out = []
    for p in points:
        payload = p.payload or {}
        doc = payload.get("document", "")
        meta = {k: v for k, v in payload.items() if k != "document"}
        pid = str(payload.get("_rid") or getattr(p, "id", ""))
        out.append({
            "id": pid,
            "document": doc,
            "meta": meta,
            "score": float(getattr(p, "score", 0.0)),
        })
    return out


def _kind_from_target(target: str) -> str:
    return {"passages": "passage", "triples": "triple", "chains": "chain"}.get(target, target)


def _tag_hits(hits: list[dict], *, kind: str, route: str) -> list[dict]:
    tagged = []
    for hit in hits:
        item = dict(hit)
        meta = dict(item.get("meta") or {})
        meta["_kind"] = kind
        item["meta"] = meta
        item["kind"] = kind
        item["route"] = route
        item["source_routes"] = [route]
        if route != "bm25":
            item["confidence_score"] = _safe_float(item.get("score"), None)
        tagged.append(item)
    return tagged


def _fts_query(text: str) -> str:
    tokens = re.findall(r"[A-Za-z0-9][A-Za-z0-9_.:/+-]*|[\u4e00-\u9fff]{2,}", text)
    seen: set[str] = set()
    quoted = []
    for token in tokens[:16]:
        key = token.lower()
        if key in seen:
            continue
        seen.add(key)
        quoted.append('"' + token.replace('"', '""') + '"')
    return " OR ".join(quoted)


def _bm25_search(query: str, limit: int) -> list[dict]:
    if limit <= 0 or not config.BM25_INDEX_PATH.exists():
        return []
    match_query = _fts_query(query)
    if not match_query:
        return []
    sql = (
        "SELECT id, kind, document, payload_json, bm25(docs) AS bm25_score "
        "FROM docs WHERE docs MATCH ? ORDER BY bm25_score ASC LIMIT ?"
    )
    try:
        with sqlite3.connect(config.BM25_INDEX_PATH) as conn:
            rows = conn.execute(sql, (match_query, limit)).fetchall()
    except sqlite3.Error as exc:
        print(f"[warn] BM25 query failed, degrade to empty hits: {type(exc).__name__}: {exc}", flush=True)
        return []

    hits = []
    total = max(len(rows), 1)
    for rank, (rid, target, document, payload_json, bm25_score) in enumerate(rows, 1):
        try:
            payload = json.loads(payload_json or "{}")
        except json.JSONDecodeError:
            payload = {}
        doc = payload.get("document") or document or ""
        meta = {k: v for k, v in payload.items() if k != "document"}
        kind = _kind_from_target(str(target))
        # BM25 原始分数只用于排序；这里给一个可展示的归一化分，不参与置信度。
        display_score = 1.0 - ((rank - 1) / max(total, 1))
        hits.append({
            "id": str(payload.get("_rid") or rid),
            "document": doc,
            "meta": {**meta, "_kind": kind, "_bm25_raw": _safe_float(bm25_score)},
            "score": round(max(0.0, min(1.0, display_score)), 4),
            "kind": kind,
            "route": "bm25",
            "source_routes": ["bm25"],
            "confidence_score": None,
        })
    return hits


def _normalize_weights(bm25_weight: float, vector_weight: float, graph_weight: float) -> dict[str, float]:
    weights = {
        "bm25": max(0.0, _safe_float(bm25_weight, 0.3)),
        "vector": max(0.0, _safe_float(vector_weight, 0.5)),
        "graph": max(0.0, _safe_float(graph_weight, 0.2)),
    }
    total = sum(weights.values())
    if total <= 0:
        return {"bm25": 0.3, "vector": 0.5, "graph": 0.2}
    return {k: v / total for k, v in weights.items()}


def _hit_key(hit: dict) -> str:
    kind = hit.get("kind") or (hit.get("meta") or {}).get("_kind") or "unknown"
    return f"{kind}:{hit.get('id')}"


def _weighted_rrf_fuse(
    route_hits: dict[str, list[dict]],
    weights: dict[str, float],
    *,
    rrf_k: int = 60,
) -> list[dict]:
    fused: dict[str, dict] = {}
    for route, hits in route_hits.items():
        weight = weights.get(route, 0.0)
        if weight <= 0:
            continue
        for rank, hit in enumerate(hits, 1):
            key = _hit_key(hit)
            entry = fused.get(key)
            if entry is None:
                entry = dict(hit)
                entry["meta"] = dict(hit.get("meta") or {})
                entry["source_routes"] = []
                entry["route_scores"] = {}
                entry["rank_score"] = 0.0
                entry["confidence_score"] = None
                fused[key] = entry

            entry["rank_score"] += weight / (rrf_k + rank)
            entry["route_scores"][route] = _safe_float(hit.get("score"))
            if route not in entry["source_routes"]:
                entry["source_routes"].append(route)
            entry["meta"].update(hit.get("meta") or {})
            if not entry.get("document") and hit.get("document"):
                entry["document"] = hit["document"]

            conf = hit.get("confidence_score")
            if conf is None and route in {"vector", "graph"}:
                conf = hit.get("score")
            conf = _safe_float(conf, None)
            if conf is not None:
                prev = entry.get("confidence_score")
                entry["confidence_score"] = max(conf, prev) if prev is not None else conf

            if route != "bm25" or entry.get("confidence_score") is None:
                entry["score"] = max(_safe_float(entry.get("score")), _safe_float(hit.get("score")))

    out = list(fused.values())
    for item in out:
        if item.get("confidence_score") is not None:
            item["score"] = item["confidence_score"]
    out.sort(key=lambda h: h.get("rank_score", 0.0), reverse=True)
    return out


def _expand_query_terms(query: str) -> str:
    """把中文化工问法补充为数据中常见英文术语，提高跨语言召回。"""
    aliases = {
        "价带": "valence band potential valence band",
        "带电位": "valence band potential",
        "电位": "potential",
        "单位": "unit",
        "排序": "ascending order ranking comparison",
        "从低到高": "ascending order",
        "催化活性": "catalytic activity",
        "氧迁移率": "oxygen mobility",
        "光催化": "photocatalytic photocatalysis",
        "分离效率": "separation efficiency",
        "反应器": "reactor microreactor",
        "温度监测": "temperature monitoring thermocouple",
        "干重整": "dry reforming",
        "膜反应器": "membrane reactor",
        "除水": "water removal",
        "扩散系数": "diffusion coefficient",
    }
    extra = [v for k, v in aliases.items() if k.lower() in query.lower()]
    return f"{query}\n{' '.join(extra)}" if extra else query


def _local_graph_terms(query: str) -> list[str]:
    terms = []
    for raw in query.replace("，", " ").replace("？", " ").replace("、", " ").split():
        token = raw.strip(" ?。；;：:")
        if len(token) >= 2:
            terms.append(token)
    expanded = _expand_query_terms(query).replace("\n", " ").split()
    for token in expanded:
        token = token.strip()
        if len(token) >= 2:
            terms.append(token)
    seen: set[str] = set()
    out = []
    for term in terms:
        key = term.lower()
        if key not in seen:
            seen.add(key)
            out.append(term)
    return out[:12]


DEFAULT_GRAPH_TERM_PROMPT = (
    "你负责把化学工程中文问题转换为 Neo4j 知识图谱检索词。你不是问答助手，"
    "不要回答问题，只做检索词抽取。\n\n"
    "【Neo4j schema】\n"
    "(:KGEntity {node_id, canonical_name})-[r:KG_RELATION {edge_id, predicate, "
    "neo4j_relationship_type, module, confidence_avg, example_evidence_quote, dois_json}]->"
    "(:KGEntity {node_id, canonical_name})\n\n"
    "【会被 Cypher CONTAINS 匹配的字段】\n"
    "- 实体名：a.canonical_name / b.canonical_name\n"
    "- 关系名：r.predicate / r.neo4j_relationship_type\n"
    "- 证据句：r.example_evidence_quote\n\n"
    "【常见 predicate / 关系词】\n"
    "has_property, has_value, has_unit, has_condition, has_performance, has_structure, "
    "has_morphology, affects, improves, inhibits, increases, decreases, related_to\n\n"
    "【输出硬性要求】\n"
    "1. 只输出一行 JSON，不能使用 Markdown 代码块，不能解释。\n"
    "2. 第一个字符必须是 {，最后一个字符必须是 }。\n"
    "3. 格式必须为 {\"terms\":[\"term1\",\"term2\"]}。\n"
    "4. terms 中优先放：材料名、催化剂名、缩写、英文属性名、英文关系词、机理词。\n"
    "5. 中文概念要翻译成图谱中更可能出现的英文术语；每个 term 应适合 CONTAINS 匹配。\n"
    "6. 不要输出完整句子；无法确定时输出 {\"terms\":[]}。\n\n"
    "【示例】\n"
    "问题：Cu2O-C 的价带电位是多少？单位是什么？\n"
    "输出：{\"terms\":[\"Cu2O-C\",\"valence band potential\",\"has_unit\",\"unit\"]}\n\n"
    "问题：CHA 型 ZIF 材料中，形貌如何影响堆积密度和体积 CO2 吸附容量？\n"
    "输出：{\"terms\":[\"CHA-ZIF\",\"morphology\",\"bulk density\","
    "\"volumetric CO2 adsorption capacity\",\"has_property\"]}"
)


def _parse_graph_terms_response(text: str) -> list[str]:
    raw = (text or "").strip()
    if not raw:
        raise ValueError("empty graph-term response")

    fence = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", raw, flags=re.IGNORECASE | re.DOTALL)
    if fence:
        raw = fence.group(1).strip()
    else:
        start = raw.find("{")
        end = raw.rfind("}")
        if start >= 0 and end > start:
            raw = raw[start:end + 1]

    obj = json.loads(raw)
    terms = obj.get("terms", [])
    if not isinstance(terms, list):
        raise ValueError("graph-term response field 'terms' is not a list")
    out = []
    seen: set[str] = set()
    for term in terms:
        t = str(term).strip()
        key = t.lower()
        if t and key not in seen:
            seen.add(key)
            out.append(t)
    return out[:12]


async def _llm_graph_terms(
    query: str,
    model: str | None = None,
    base_url: str | None = None,
    token: str | None = None,
    prompt_template: str | None = None,
) -> list[str]:
    prompt = (prompt_template or DEFAULT_GRAPH_TERM_PROMPT).replace("{{QUERY}}", query)
    try:
        text = await asyncio.wait_for(
            clients.chat_complete([
                {"role": "system", "content": prompt},
                {"role": "user", "content": query},
            ],
                model=model or config.LLM_MODEL,
                base_url=base_url,
                token=token,
                enable_thinking=False,
            ),
            timeout=config.GRAPH_TERM_LLM_TIMEOUT,
        )
        terms = _parse_graph_terms_response(text)
        return terms[:12] or _local_graph_terms(query)
    except asyncio.TimeoutError:
        print(
            f"[warn] LLM graph term extraction timed out after {config.GRAPH_TERM_LLM_TIMEOUT}s, "
            "fallback to local terms.",
            flush=True,
        )
        return _local_graph_terms(query)
    except Exception as exc:  # noqa: BLE001
        print(f"[warn] LLM graph term extraction failed, fallback to local terms: {type(exc).__name__}: {exc}", flush=True)
        return _local_graph_terms(query)


def _split_graph_terms(query: str, terms: list[str]) -> tuple[list[str], list[str]]:
    anchor_terms = []
    concept_terms = []
    weak_terms = {"unit", "value", "order", "ranking", "comparison", "potential", "valence", "band"}
    for term in terms:
        t = term.strip()
        if not t:
            continue
        lower = t.lower()
        if any(ch.isdigit() for ch in t) or "-" in t or "cu" in lower:
            anchor_terms.append(t)
        elif lower not in weak_terms and len(t) >= 4:
            concept_terms.append(t)
    has_valence_band_query = "价带" in query or "带电位" in query
    if has_valence_band_query:
        concept_terms.insert(0, "valence band potential")
    if "催化活性" in query or "活性" in query:
        concept_terms.insert(0, "catalytic activity")
    if "单位" in query:
        concept_terms.append("has_unit")
    return _dedupe(anchor_terms)[:8], _dedupe(concept_terms)[:8]


def _dedupe(items: list[str]) -> list[str]:
    seen: set[str] = set()
    out = []
    for item in items:
        key = item.lower()
        if key not in seen:
            seen.add(key)
            out.append(item)
    return out


async def _graph_search_triples(
    query: str,
    limit: int,
    graph_term_model: str | None = None,
    graph_term_base_url: str | None = None,
    graph_term_token: str | None = None,
    graph_term_prompt: str | None = None,
) -> tuple[list[dict], list[str], str, dict]:
    drv = _neo4j()
    if drv is None:
        return [], [], "", {}
    terms = await _llm_graph_terms(
        query,
        model=graph_term_model,
        base_url=graph_term_base_url,
        token=graph_term_token,
        prompt_template=graph_term_prompt,
    )
    if not terms:
        return [], [], "", {}
    anchor_terms, concept_terms = _split_graph_terms(query, terms)
    cypher = (
        "MATCH (a:KGEntity)-[r:KG_RELATION]->(b:KGEntity) "
        "WHERE ($anchor_empty OR any(term IN $anchor_terms WHERE "
        "toLower(a.canonical_name) CONTAINS toLower(term) OR "
        "toLower(b.canonical_name) CONTAINS toLower(term) OR "
        "toLower(coalesce(r.example_evidence_quote,'')) CONTAINS toLower(term))) "
        "AND ($concept_empty OR any(term IN $concept_terms WHERE "
        "toLower(a.canonical_name) CONTAINS toLower(term) OR "
        "toLower(b.canonical_name) CONTAINS toLower(term) OR "
        "toLower(r.predicate) CONTAINS toLower(term) OR "
        "toLower(r.neo4j_relationship_type) CONTAINS toLower(term) OR "
        "toLower(coalesce(r.example_evidence_quote,'')) CONTAINS toLower(term))) "
        "RETURN r.edge_id AS id, a.node_id AS source_node_id, b.node_id AS target_node_id, "
        "a.canonical_name AS head, b.canonical_name AS tail, r.predicate AS relation, "
        "r.module AS module, r.confidence_avg AS confidence, "
        "r.example_evidence_quote AS evidence_quote, r.dois_json AS dois_json "
        "ORDER BY r.confidence_avg DESC LIMIT $limit"
    )

    def _run():
        with drv.session() as session:
            primary = list(session.run(
                cypher,
                anchor_terms=anchor_terms,
                concept_terms=concept_terms,
                anchor_empty=not anchor_terms,
                concept_empty=not concept_terms,
                limit=max(limit, 5),
            ))
            seed_ids = []
            for row in primary:
                for key in ("source_node_id", "target_node_id"):
                    value = row[key]
                    if value and value not in seed_ids:
                        seed_ids.append(value)
            if not seed_ids:
                return primary
            expand_cypher = (
                "MATCH p=(s:KGEntity)-[:KG_RELATION*1..2]->(t:KGEntity) "
                "WHERE s.node_id IN $seed_ids "
                "UNWIND relationships(p) AS r "
                "WITH DISTINCT r "
                "WHERE r.predicate IN ['has_value','has_unit','has_property'] "
                "WITH startNode(r) AS a, endNode(r) AS b, r "
                "RETURN r.edge_id AS id, a.node_id AS source_node_id, b.node_id AS target_node_id, "
                "a.canonical_name AS head, b.canonical_name AS tail, r.predicate AS relation, "
                "r.module AS module, r.confidence_avg AS confidence, "
                "r.example_evidence_quote AS evidence_quote, r.dois_json AS dois_json "
                "ORDER BY r.confidence_avg DESC LIMIT $limit"
            )
            expanded = list(session.run(expand_cypher, seed_ids=seed_ids, limit=max(limit * 3, 15)))
            return primary + expanded

    rows = await asyncio.to_thread(_run)
    hits = []
    seed_nodes: list[str] = []
    for r in rows:
        meta = {
            "head": r["head"] or "",
            "relation": r["relation"] or "",
            "tail": r["tail"] or "",
            "module": r["module"] or "",
            "confidence_avg": _safe_float(r["confidence"]),
            "evidence_quote": r["evidence_quote"] or "",
            "dois_json": r["dois_json"] or "",
            "source_node_id": r["source_node_id"] or "",
            "target_node_id": r["target_node_id"] or "",
        }
        if meta["source_node_id"]:
            seed_nodes.append(meta["source_node_id"])
        if meta["target_node_id"]:
            seed_nodes.append(meta["target_node_id"])
        doc = f"{meta['head']} {meta['relation']} {meta['tail']} {meta['evidence_quote']}".lower()
        bonus = 0.0
        if "valence band potential" in doc:
            bonus += 0.2
        if "catalytic activity" in doc:
            bonus += 0.2
        if any(term.lower() in doc for term in anchor_terms):
            bonus += 0.05
        hits.append({
            "id": r["id"],
            "document": f"{meta['head']} {meta['relation']} {meta['tail']}",
            "meta": meta,
            "score": min(0.99, (meta["confidence_avg"] or 0.85) + bonus),
        })
    hits.sort(key=lambda h: h["score"], reverse=True)
    return hits, seed_nodes, cypher, {
        "raw": terms,
        "anchors": anchor_terms,
        "concepts": concept_terms,
        "model": [graph_term_model or config.LLM_MODEL],
        "cypherParams": {
            "anchor_terms": anchor_terms,
            "concept_terms": concept_terms,
            "anchor_empty": not anchor_terms,
            "concept_empty": not concept_terms,
            "limit": max(limit, 5),
        },
    }


def _safe_float(v: Any, default: float = 0.0) -> float:
    try:
        return float(v)
    except (TypeError, ValueError):
        return default


def _merge_hits(primary: list[dict], secondary: list[dict]) -> list[dict]:
    seen: set[str] = set()
    out = []
    for hit in primary + secondary:
        hid = hit.get("id")
        if hid in seen:
            continue
        seen.add(hid)
        out.append(hit)
    return out


async def retrieve(
    query: str,
    *,
    top_k: int,
    top_n: int,
    hop: int,
    min_conf: float,
    embedding_model: str | None = None,
    embedding_base_url: str | None = None,
    embedding_token: str | None = None,
    rerank_model: str | None = None,
    rerank_base_url: str | None = None,
    rerank_token: str | None = None,
    bm25_weight: float = 0.3,
    vector_weight: float = 0.5,
    graph_weight: float = 0.2,
    graph_term_model: str | None = None,
    graph_term_base_url: str | None = None,
    graph_term_token: str | None = None,
    graph_term_prompt: str | None = None,
) -> dict:
    vdb = _qdrant()
    # 1. 向量化 query
    expanded_query = _expand_query_terms(query)
    query_vec = (await clients.embed_texts(
        [expanded_query],
        model=embedding_model,
        base_url=embedding_base_url,
        token=embedding_token,
    ))[0]

    # 2. 多路召回：BM25 关键词、Qdrant 向量、Neo4j 图谱
    vector_triple_hits = _tag_hits(
        _query_collection(vdb, config.COLL_TRIPLES, query_vec, top_k),
        kind="triple",
        route="vector",
    )
    vector_passage_hits = _tag_hits(
        _query_collection(vdb, config.COLL_PASSAGES, query_vec, top_k),
        kind="passage",
        route="vector",
    )
    vector_chain_hits = _tag_hits(
        _query_collection(vdb, config.COLL_CHAINS, query_vec, max(3, top_k // 2)),
        kind="chain",
        route="vector",
    )
    graph_hits, graph_seed_nodes, graph_cypher, graph_terms = await _graph_search_triples(
        query,
        top_k,
        graph_term_model,
        graph_term_base_url,
        graph_term_token,
        graph_term_prompt,
    )
    graph_hits = _tag_hits(graph_hits, kind="triple", route="graph")
    bm25_hits = _bm25_search(expanded_query, max(top_k * 3, 10))

    weights = _normalize_weights(bm25_weight, vector_weight, graph_weight)
    fused_hits = _weighted_rrf_fuse(
        {
            "bm25": bm25_hits,
            "vector": vector_triple_hits + vector_passage_hits + vector_chain_hits,
            "graph": graph_hits,
        },
        weights,
    )
    triple_hits = [h for h in fused_hits if h.get("kind") == "triple"]
    passage_hits = [h for h in fused_hits if h.get("kind") == "passage"]
    chain_hits = [h for h in fused_hits if h.get("kind") == "chain"]

    # 3. rerank（对三元组 + 段落混合精排）
    candidates = (
        [("triple", h) for h in triple_hits[: max(top_k * 2, top_n)]]
        + [("passage", h) for h in passage_hits[: max(top_k * 2, top_n)]]
    )
    rerank_docs = [c[1]["document"] for c in candidates]
    reranked: list[dict] = []
    if rerank_docs:
        rr = await clients.rerank(
            query,
            rerank_docs,
            top_n=max(top_n * 2, top_n),
            model=rerank_model,
            base_url=rerank_base_url,
            token=rerank_token,
        )
        for item in rr:
            if item["index"] >= len(candidates):
                continue
            kind, hit = candidates[item["index"]]
            reranked.append({
                "id": hit["id"], "type": kind,
                "score": round(item["relevance_score"], 4),
                "preview": hit["document"][:80],
            })

    # 4. 组装 triples
    triples = []
    seed_nodes: list[str] = []
    for h in triple_hits[: top_n if top_n else top_k]:
        m = h["meta"]
        triples.append({
            "id": h["id"],
            "head": m.get("head", ""),
            "relation": m.get("relation", ""),
            "tail": m.get("tail", ""),
            "condition": m.get("module", ""),
            "source": _first_doi(m),
            "score": round(h["score"], 4),
            "evidence_quote": m.get("evidence_quote", ""),
        })
        if m.get("source_node_id"):
            seed_nodes.append(m["source_node_id"])
        if m.get("target_node_id"):
            seed_nodes.append(m["target_node_id"])
    seed_nodes = _merge_seed_nodes(graph_seed_nodes + seed_nodes)

    # 5. 组装 cots（从 JSONL 全量索引取完整步骤）
    chain_idx = _chain_index()
    cots = []
    for h in chain_hits[: max(3, top_n)]:
        chain = chain_idx.get(h["id"])
        if chain:
            cots.append(_chain_to_cot(chain))

    # 6. 组装 passages
    passages = []
    for h in passage_hits[: top_n if top_n else top_k]:
        m = h["meta"]
        passages.append({
            "text": h["document"],
            "source": {
                "doi": m.get("doi", ""),
                "title": m.get("paper_title", ""),
                "page": m.get("page_num", ""),
                "snippet": h["document"][:120],
            },
        })

    # 7. Neo4j 子图扩展
    graph = await _graph_expand(seed_nodes, hop)
    if not graph["nodes"]:  # 图库未就绪时，用三元组兜底拼一个局部图
        graph = _fallback_graph(triples)

    # 8. 置信度与状态
    score_triple = max(
        [h["confidence_score"] for h in vector_triple_hits if h.get("confidence_score") is not None],
        default=None,
    )
    score_cot = max(
        [h["confidence_score"] for h in vector_chain_hits if h.get("confidence_score") is not None],
        default=None,
    )
    score_graph = max(
        [h["confidence_score"] for h in graph_hits if h.get("confidence_score") is not None],
        default=None,
    )
    scores = [s for s in (score_triple, score_cot, score_graph) if s is not None]
    max_score = min(0.99, max(scores)) if scores else None
    if not triples and not cots:
        status = "EMPTY"
    elif max_score is not None and max_score < min_conf:
        status = "LOW_CONF"
    else:
        status = "HIT"

    return {
        "status": status,
        "maxScore": round(max_score, 3) if max_score is not None else None,
        "triples": triples,
        "cots": cots,
        "passages": passages,
        "graph": graph,
        "retrieval": {
            "rewrittenQueries": [expanded_query],
            "cypher": graph_cypher,
            "cypherParams": graph_terms.get("cypherParams", {}),
            "cypherTerms": graph_terms,
            "weights": weights,
            "confidenceParts": {
                "score_triple": round(score_triple, 4) if score_triple is not None else None,
                "score_cot": round(score_cot, 4) if score_cot is not None else None,
                "score_graph": round(score_graph, 4) if score_graph is not None else None,
            },
            "fusionTopN": [
                {
                    "id": h["id"],
                    "score": round(h.get("rank_score", 0.0), 6),
                    "confidence": round(h["confidence_score"], 4) if h.get("confidence_score") is not None else None,
                    "preview": h.get("document", "")[:80],
                    "type": "cot" if h.get("kind") == "chain" else h.get("kind", "unknown"),
                    "routes": h.get("source_routes", []),
                }
                for h in fused_hits[: max(top_n * 3, top_k)]
            ],
            "embeddingTopK": [
                {"id": h["id"], "score": round(h["score"], 4),
                 "preview": h["document"][:80], "type": "triple"}
                for h in vector_triple_hits + graph_hits
            ] + [
                {"id": h["id"], "score": round(h["score"], 4),
                 "preview": h["document"][:80], "type": "cot"}
                for h in vector_chain_hits
            ],
            "rerankTopN": sorted(reranked, key=lambda x: x["score"], reverse=True)[:top_n],
        },
    }


def _merge_seed_nodes(seed_nodes: list[str]) -> list[str]:
    seen: set[str] = set()
    out = []
    for node_id in seed_nodes:
        if node_id and node_id not in seen:
            seen.add(node_id)
            out.append(node_id)
    return out


def _first_doi(meta: dict) -> str:
    """从聚合边 metadata 里取一个可展示的 DOI。"""
    raw = meta.get("dois_json", "")
    if raw and raw.startswith("["):
        try:
            arr = json.loads(raw)
            if arr:
                return arr[0]
        except json.JSONDecodeError:
            pass
    return meta.get("doi", "")


def _fallback_graph(triples: list[dict]) -> dict:
    nodes: dict[str, dict] = {}
    edges = []
    for t in triples:
        for name in (t["head"], t["tail"]):
            if name and name not in nodes:
                nodes[name] = {"id": name, "label": name, "type": "entity"}
        edges.append({
            "source": t["head"], "target": t["tail"],
            "label": _pretty_relation_label(t["relation"], None, t.get("condition", "")),
            "tripleId": t["id"],
        })
    return {"nodes": list(nodes.values()), "edges": edges, "cypher": "", "cypherParams": {}}


def _pretty_relation_label(predicate: Any, rel_type: Any, module: Any) -> str:
    """子图边可读标签：优先 predicate，其次关系类型/模块，避免出现空标签。"""
    pred = str(predicate or "").strip()
    if pred:
        return pred
    rel = str(rel_type or "").strip()
    if rel and rel != "KG_RELATION":
        return rel
    mod = str(module or "").strip()
    if mod:
        return f"{mod}相关"
    return "关联"


def build_rag_prompt(query: str, evidence: dict, system_prompt: str) -> list[dict]:
    """把 Evidence 拼成 LLM messages。"""
    facts = []
    if evidence["status"] != "EMPTY":
        facts.append("【知识图谱三元组事实】")
        for i, t in enumerate(evidence["triples"], 1):
            src = t["source"] if isinstance(t["source"], str) else t["source"].get("doi", "")
            facts.append(f"[T{i}] {t['head']} —({t['relation']})→ {t['tail']}  来源:{src}")
        if evidence["cots"]:
            facts.append("\n【可复用推理思维链】")
            for i, c in enumerate(evidence["cots"], 1):
                facts.append(f"C{i} 问题: {c['question']}")
                for s in c["chain_of_thought"]:
                    facts.append(f"  步骤{s['step']}: {s['thought']}")
                facts.append(f"  结论: {c['final_conclusion']}")
        if evidence.get("passages"):
            facts.append("\n【文献原文片段】")
            for i, p in enumerate(evidence["passages"], 1):
                doi = p["source"]["doi"] if isinstance(p["source"], dict) else p["source"]
                facts.append(f"P{i} [{doi}]: {p['text'][:400]}")
    facts_text = "\n".join(facts) if facts else "（本次未命中知识库相关事实）"
    user = (
        f"已知背景事实:\n{facts_text}\n\n"
        "请结合以上事实回答，严格遵守：\n"
        "1) 全文必须使用中文；若召回证据是英文，先做准确中文转述，必要时保留术语格式为 中文(English)。\n"
        "2) 只基于事实作答，不得臆造；不确定时明确说明不确定性。\n"
        "3) 所有关键结论句都要附引用 [T*]/[C*]/[DOI]。\n"
        "4) 输出结构固定为：结论摘要、关键依据、机理分析、工程建议、不确定性与边界。\n"
        f"用户问题: {query}"
    )
    return [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": user},
    ]
