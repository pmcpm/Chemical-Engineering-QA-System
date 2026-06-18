# -*- coding: utf-8 -*-
"""
FastAPI 检索/对话后端。对接 src/services/backendApi.ts。

启动：
  uvicorn backend.server:app --host 0.0.0.0 --port 8000
（或：python -m backend.server）

端点：
    GET  /healthz                 健康检查（含 qdrant/neo4j 就绪情况）
  POST /api/v1/retrieve         混合检索，返回 Evidence
  POST /api/v1/graph/expand     Neo4j N 跳子图
  GET  /api/v1/document/{doi}   按 DOI 取文献片段
  POST /api/v1/chat/stream      RAG + LLM 流式 (SSE)
"""
from __future__ import annotations

import json

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from . import clients, config, retrieval

app = FastAPI(title="ChemQA RAG Backend", version="1.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

DEFAULT_SYSTEM_PROMPT = (
    "你是化学工程领域的专家问答助手，服务于 RAG+知识图谱 场景。"
    "你的首要目标是：基于检索证据给出可追溯、可审计、可落地的中文答案。"
    "\n\n【语言规则】"
    "\n- 输出必须为中文。"
    "\n- 若证据中存在英文术语，可在首次出现时写作 中文(English)，其后优先中文。"
    "\n- 不要整段照抄英文原文，需先中文归纳再引用。"
    "\n\n【证据与引用规则】"
    "\n- 严格依据已给证据回答；禁止编造实验数据、文献结论或机理。"
    "\n- 每条关键结论句末必须附引用标记：[T*] / [C*] / [DOI]。"
    "\n- 若证据不足，明确写出“证据不足”，并给出补充检索建议。"
    "\n\n【回答结构】"
    "\n1. 结论摘要"
    "\n2. 关键依据（逐条对应引用）"
    "\n3. 机理分析（条件、适用范围、与常识对齐）"
    "\n4. 工程建议（参数窗口/操作注意点）"
    "\n5. 不确定性与边界（缺失信息、潜在偏差）"
    "\n\n【安全与一致性】"
    "\n- 若用户问题与化学工程无关，先提示范围限制，再给简短通用答复。"
    "\n- 当证据与模型常识冲突时，以证据优先，并标注冲突点。"
)


class RetrieveReq(BaseModel):
    query: str
    topK: int = 5
    topN: int = 3
    kgHopCount: int = 2
    minConfidence: float = 0.35
    embeddingModel: str | None = None
    embeddingBaseUrl: str | None = None
    embeddingToken: str | None = None
    rerankModel: str | None = None
    rerankBaseUrl: str | None = None
    rerankToken: str | None = None
    bm25Weight: float = 0.3
    vectorWeight: float = 0.5
    graphWeight: float = 0.2
    graphTermModel: str | None = None
    graphTermBaseUrl: str | None = None
    graphTermToken: str | None = None
    graphTermPrompt: str | None = None


class GraphExpandReq(BaseModel):
    seedEntities: list[str]
    hopCount: int = 2
    maxNodes: int = 60


class ChatReq(BaseModel):
    query: str
    history: list[dict] = []
    topK: int = 5
    topN: int = 3
    kgHopCount: int = 2
    minConfidence: float = 0.35
    embeddingModel: str | None = None
    embeddingBaseUrl: str | None = None
    embeddingToken: str | None = None
    rerankModel: str | None = None
    rerankBaseUrl: str | None = None
    rerankToken: str | None = None
    bm25Weight: float = 0.3
    vectorWeight: float = 0.5
    graphWeight: float = 0.2
    graphTermModel: str | None = None
    graphTermBaseUrl: str | None = None
    graphTermToken: str | None = None
    graphTermPrompt: str | None = None
    systemPrompt: str | None = None
    llmModel: str | None = None
    llmBaseUrl: str | None = None
    llmToken: str | None = None
    enableThinking: bool = True


@app.get("/healthz")
async def healthz(quick: bool = False):
    if quick:
        return {
            "ok": True,
            "ready": True,
            "mode": "quick",
        }

    vector = retrieval._vector_collections()
    vector_ready = all(v.get("ok") for v in vector.values())
    neo4j_ready = retrieval._neo4j() is not None
    return {
        "ok": True,
        "ready": vector_ready and neo4j_ready,
        "qdrant": vector,
        "neo4j": neo4j_ready,
        "models": {
            "llm": config.LLM_MODEL,
            "embedding": config.EMBEDDING_MODEL,
            "rerank": config.RERANK_MODEL,
        },
    }


@app.post("/api/v1/retrieve")
async def api_retrieve(req: RetrieveReq):
    return await retrieval.retrieve(
        req.query, top_k=req.topK, top_n=req.topN,
        hop=req.kgHopCount, min_conf=req.minConfidence,
        embedding_model=req.embeddingModel,
        embedding_base_url=req.embeddingBaseUrl,
        embedding_token=req.embeddingToken,
        rerank_model=req.rerankModel,
        rerank_base_url=req.rerankBaseUrl,
        rerank_token=req.rerankToken,
        bm25_weight=req.bm25Weight,
        vector_weight=req.vectorWeight,
        graph_weight=req.graphWeight,
        graph_term_model=req.graphTermModel,
        graph_term_base_url=req.graphTermBaseUrl,
        graph_term_token=req.graphTermToken,
        graph_term_prompt=req.graphTermPrompt,
    )


@app.post("/api/v1/graph/expand")
async def api_graph_expand(req: GraphExpandReq):
    return await retrieval._graph_expand(req.seedEntities, req.hopCount, req.maxNodes)


@app.get("/api/v1/document/{doi:path}")
async def api_document(doi: str):
    from qdrant_client.models import FieldCondition, Filter, MatchValue

    client = retrieval._qdrant()
    if not client.collection_exists(config.COLL_PASSAGES):
        return {"doi": doi, "fullText": "", "passages": []}

    points, _ = client.scroll(
        collection_name=config.COLL_PASSAGES,
        scroll_filter=Filter(must=[FieldCondition(key="doi", match=MatchValue(value=doi))]),
        limit=20,
        with_payload=True,
        with_vectors=False,
    )
    payloads = [p.payload or {} for p in points]
    return {
        "doi": doi,
        "title": payloads[0].get("paper_title") if payloads else "",
        "passages": [
            {"text": p.get("document", ""), "section": p.get("section", ""), "page": p.get("page_num", "")}
            for p in payloads
        ],
    }


@app.post("/api/v1/chat/stream")
async def api_chat_stream(req: ChatReq):
    async def gen():
        # 1. 先检索，回吐 evidence
        evidence = await retrieval.retrieve(
            req.query, top_k=req.topK, top_n=req.topN,
            hop=req.kgHopCount, min_conf=req.minConfidence,
            embedding_model=req.embeddingModel,
            embedding_base_url=req.embeddingBaseUrl,
            embedding_token=req.embeddingToken,
            rerank_model=req.rerankModel,
            rerank_base_url=req.rerankBaseUrl,
            rerank_token=req.rerankToken,
            bm25_weight=req.bm25Weight,
            vector_weight=req.vectorWeight,
            graph_weight=req.graphWeight,
            graph_term_model=req.graphTermModel,
            graph_term_base_url=req.graphTermBaseUrl,
            graph_term_token=req.graphTermToken,
            graph_term_prompt=req.graphTermPrompt,
        )
        yield _sse("evidence", evidence)

        # 2. 拼 prompt，流式调 LLM
        messages = retrieval.build_rag_prompt(
            req.query, evidence, req.systemPrompt or DEFAULT_SYSTEM_PROMPT
        )
        full = []
        try:
            async for piece in clients.chat_stream(
                messages,
                model=req.llmModel,
                base_url=req.llmBaseUrl,
                token=req.llmToken,
                enable_thinking=req.enableThinking,
            ):
                if piece["type"] == "reasoning":
                    yield _sse("thinking", {"text": piece["text"]})
                else:
                    full.append(piece["text"])
                    yield _sse("response", {"text": piece["text"]})
            yield _sse("done", {"text": "".join(full)})
        except Exception as exc:  # noqa: BLE001
            fallback = _evidence_fallback_answer(req.query, evidence, str(exc))
            yield _sse("thinking", {"text": "\n[后端提示] 大模型流式调用失败，已改用真实 RAG 证据生成可追溯摘要。\n"})
            yield _sse("response", {"text": fallback})
            yield _sse("done", {"text": fallback})

    return StreamingResponse(gen(), media_type="text/event-stream")


def _sse(event: str, data: dict) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


def _evidence_fallback_answer(query: str, evidence: dict, error: str = "") -> str:
    triples = evidence.get("triples") or []
    cots = evidence.get("cots") or []
    passages = evidence.get("passages") or []

    lines = [
        "1. 结论摘要",
        f"针对问题“{query}”，后端已经完成真实 RAG 召回，但大模型流式生成暂时失败；以下为基于已召回证据的可追溯摘要。",
    ]
    if cots:
        lines.append(f"最相关思维链显示：{cots[0].get('final_conclusion', '')} [C1]")
    if triples:
        t = triples[0]
        lines.append(
            f"最相关图谱事实为：{t.get('head', '')} --{t.get('relation', '')}-> {t.get('tail', '')} [T1]"
        )

    lines.append("\n2. 关键依据")
    for i, t in enumerate(triples[:5], 1):
        src = t.get("source", "")
        lines.append(
            f"- [T{i}] {t.get('head', '')} --{t.get('relation', '')}-> {t.get('tail', '')}"
            f"；证据片段：{t.get('evidence_quote', '')[:180]}；来源：{src}"
        )
    for i, c in enumerate(cots[:3], 1):
        lines.append(
            f"- [C{i}] {c.get('question', '')}；结论：{c.get('final_conclusion', '')}"
        )
    for i, p in enumerate(passages[:3], 1):
        source = p.get("source") or {}
        doi = source.get("doi", "") if isinstance(source, dict) else str(source)
        text = (p.get("text") or "").replace("\n", " ")[:260]
        lines.append(f"- [P{i}] {text}；DOI：{doi}")

    lines.append("\n3. 机理分析")
    if cots:
        for i, step in enumerate((cots[0].get("chain_of_thought") or [])[:4], 1):
            lines.append(f"- 步骤 {i}：{step.get('thought', '')} [C1]")
    else:
        lines.append("- 当前召回到的思维链不足，建议优先查看右侧三元组和原文证据。")

    lines.append("\n4. 不确定性与边界")
    lines.append("- 这不是预设模拟答案，而是后端基于当前 Qdrant/图谱召回结果生成的降级摘要。")
    if error:
        lines.append(f"- 大模型流式调用错误：{error[:220]}")
    return "\n".join(lines)


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("backend.server:app", host="0.0.0.0", port=8000, reload=False)
