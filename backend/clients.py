# -*- coding: utf-8 -*-
"""
uni-api 异步客户端：embedding / rerank / LLM 流式。

全部使用 httpx.AsyncClient(trust_env=False)，强制不读取系统代理环境变量，
从而绕开本机 clash 代理，避免出网报错。
"""
from __future__ import annotations

import asyncio
import json
from typing import AsyncIterator, Iterable
from urllib.parse import urlparse

import httpx

from . import config


def _normalize_base_url(base_url: str | None = None) -> str:
    url = (base_url or config.UNI_API_BASE).strip().rstrip("/")
    lower_url = url.lower()
    if lower_url.endswith("/v1/chat/completions"):
        url = url[: -len("/chat/completions")]
    elif lower_url.endswith("/chat/completions"):
        url = url[: -len("/chat/completions")]
    parsed = urlparse(url)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise ValueError(f"Base URL 无效：{url!r}。请填写类似 https://uni-api.cstcloud.cn/v1 的地址。")
    return url


def _api_endpoint(base_url: str | None, path: str) -> str:
    base = _normalize_base_url(base_url).lower()
    path = path.lstrip("/")
    if base.endswith("/v1") and path.startswith("v1/"):
        return path[3:]
    return path


def _supports_native_stream(base_url: str | None = None) -> bool:
    base = _normalize_base_url(base_url).lower()
    return base.startswith("https://uni-api.cstcloud.cn")


def _should_trust_env(base_url: str | None = None) -> bool:
    return False


def _new_async_client(base_url: str | None = None, token: str | None = None) -> httpx.AsyncClient:
    # trust_env=False -> 忽略 HTTP_PROXY/HTTPS_PROXY/ALL_PROXY，绕开 clash
    return httpx.AsyncClient(
        base_url=_normalize_base_url(base_url),
        timeout=config.HTTP_TIMEOUT,
        trust_env=_should_trust_env(base_url),
        headers={
            "Authorization": f"Bearer {token or config.UNI_API_TOKEN}",
            "Content-Type": "application/json",
        },
    )


async def _post_with_retry(client: httpx.AsyncClient, url: str, payload: dict) -> httpx.Response:
    last_exc: Exception | None = None
    for attempt in range(config.HTTP_MAX_RETRY):
        try:
            resp = await client.post(url, json=payload)
            try:
                resp.raise_for_status()
            except httpx.HTTPStatusError as exc:
                body = exc.response.text[:500] if exc.response is not None else ""
                raise RuntimeError(f"HTTP {exc.response.status_code}: {body}") from exc
            return resp
        except Exception as exc:  # noqa: BLE001
            last_exc = exc
            await asyncio.sleep(min(2 ** attempt, 10))
    detail = repr(last_exc) if last_exc is not None else "unknown error"
    raise RuntimeError(f"请求 {url} 失败（已重试 {config.HTTP_MAX_RETRY} 次）：{detail}")


# ---------------------------------------------------------------------------
# Embedding
# ---------------------------------------------------------------------------
async def embed_texts(
    texts: list[str],
    model: str | None = None,
    base_url: str | None = None,
    token: str | None = None,
    client: httpx.AsyncClient | None = None,
) -> list[list[float]]:
    """对一批文本求 embedding，返回与输入等长的向量列表。"""
    model = model or config.EMBEDDING_MODEL
    owns_client = client is None
    client = client or _new_async_client(base_url=base_url, token=token)
    try:
        cleaned = [(t or "").strip()[: config.EMBEDDING_MAX_CHARS] or " " for t in texts]
        resp = await _post_with_retry(
            client,
            _api_endpoint(base_url, "v1/embeddings"),
            {"model": model, "input": cleaned, "encoding_format": "float"},
        )
        data = resp.json()["data"]
        data.sort(key=lambda d: d["index"])
        return [d["embedding"] for d in data]
    finally:
        if owns_client:
            await client.aclose()


# ---------------------------------------------------------------------------
# Rerank
# ---------------------------------------------------------------------------
async def rerank(
    query: str,
    documents: list[str],
    top_n: int = 5,
    model: str | None = None,
    base_url: str | None = None,
    token: str | None = None,
    client: httpx.AsyncClient | None = None,
) -> list[dict]:
    """返回 [{index, relevance_score}]，index 对应入参 documents 的下标。"""
    if not documents:
        return []
    model = model or config.RERANK_MODEL
    owns_client = client is None
    client = client or _new_async_client(base_url=base_url, token=token)
    try:
        resp = await _post_with_retry(
            client,
            _api_endpoint(base_url, "v1/rerank"),
            {
                "model": model,
                "query": query,
                "documents": documents,
                "top_n": top_n,
                "return_documents": False,
            },
        )
        results = resp.json().get("results", [])
        return [
            {"index": r["index"], "relevance_score": r.get("relevance_score", 0.0)}
            for r in results
        ]
    finally:
        if owns_client:
            await client.aclose()


# ---------------------------------------------------------------------------
# LLM 流式 (SSE)
# ---------------------------------------------------------------------------
def _extract_chat_content(obj: dict) -> str:
    choices = obj.get("choices") or []
    if not choices:
        return ""
    message = choices[0].get("message") or {}
    content = message.get("content")
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts: list[str] = []
        for item in content:
            if isinstance(item, str):
                parts.append(item)
            elif isinstance(item, dict):
                text = item.get("text") or item.get("content")
                if isinstance(text, str):
                    parts.append(text)
        return "".join(parts)
    return ""


def _fake_stream_chunks(text: str, size: int = 12) -> Iterable[str]:
    for i in range(0, len(text), size):
        yield text[i : i + size]


async def chat_stream(
    messages: list[dict],
    model: str | None = None,
    base_url: str | None = None,
    token: str | None = None,
    enable_thinking: bool | None = None,
) -> AsyncIterator[dict]:
    """逐块产出 {"type": "reasoning"|"content", "text": ...}。"""
    model = model or config.LLM_MODEL
    if enable_thinking is None:
        enable_thinking = config.LLM_ENABLE_THINKING

    payload: dict = {"model": model, "messages": messages, "stream": True}
    if "deepseek-v4-flash" in model and enable_thinking:
        payload["chat_template_kwargs"] = {"thinking": True}

    async with _new_async_client(base_url=base_url, token=token) as client:
        endpoint = _api_endpoint(base_url, "v1/chat/completions")
        if not _supports_native_stream(base_url):
            payload["stream"] = False
            resp = await _post_with_retry(client, endpoint, payload)
            text = _extract_chat_content(resp.json())
            for chunk in _fake_stream_chunks(text):
                if chunk:
                    yield {"type": "content", "text": chunk}
                    await asyncio.sleep(0)
            return

        async with client.stream("POST", endpoint, json=payload) as resp:
            resp.raise_for_status()
            async for line in resp.aiter_lines():
                line = line.strip()
                if not line or not line.startswith("data:"):
                    continue
                chunk = line[5:].strip()
                if chunk == "[DONE]":
                    break
                try:
                    obj = json.loads(chunk)
                except json.JSONDecodeError:
                    continue
                choices = obj.get("choices") or []
                if not choices:
                    continue
                delta = choices[0].get("delta") or {}
                if delta.get("reasoning_content"):
                    yield {"type": "reasoning", "text": delta["reasoning_content"]}
                if delta.get("content"):
                    yield {"type": "content", "text": delta["content"]}


async def chat_complete(
    messages: list[dict],
    model: str | None = None,
    base_url: str | None = None,
    token: str | None = None,
    enable_thinking: bool | None = None,
) -> str:
    """轻量结构化任务补全。复用流式接口，避免网关拒绝非流式 payload。"""
    chunks = []
    async for piece in chat_stream(
        messages,
        model=model,
        base_url=base_url,
        token=token,
        enable_thinking=enable_thinking,
    ):
        if piece["type"] == "content":
            chunks.append(piece["text"])
    return "".join(chunks)


def iter_batches(items: Iterable, size: int):
    batch: list = []
    for it in items:
        batch.append(it)
        if len(batch) >= size:
            yield batch
            batch = []
    if batch:
        yield batch
