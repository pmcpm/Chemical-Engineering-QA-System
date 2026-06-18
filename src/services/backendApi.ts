/**
 * 后端对接层 (Backend API Client)
 * ---------------------------------------------------------------
 * 对接本地 FastAPI 检索/对话后端 (backend/server.py)。
 * 通过 AppConfig.backendUrl 配置地址；为空或不可达时，调用方 (services/api.ts)
 * 会自动降级为前端直连大模型 / 本地仿真。
 *
 * 端点：
 *   GET  /healthz
 *   POST /api/v1/retrieve         混合检索 (Vector + Graph + Rerank)
 *   POST /api/v1/graph/expand     Neo4j N 跳子图
 *   GET  /api/v1/document/:doi    文献片段
 *   POST /api/v1/chat/stream      RAG + LLM 流式 (SSE)
 */

import { AppConfig, Evidence, Message } from '../types';

function base(config: AppConfig): string {
  return (config.backendUrl || '').replace(/\/$/, '');
}

// ---------------------------------------------------------------------------
// 0. 健康检查：判断本地 RAG 后端是否就绪 (GET /healthz)
// ---------------------------------------------------------------------------
export async function isBackendReady(config: AppConfig): Promise<boolean> {
  const url = base(config);
  if (!url) return false;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const ctrl = new AbortController();
      timer = setTimeout(() => ctrl.abort(), 5000);
      const resp = await fetch(`${url}/healthz?quick=1`, { signal: ctrl.signal });
      if (!resp.ok) return false;
      const data = await resp.json();
      if (data?.ok) return true;
    } catch {
      await new Promise(resolve => setTimeout(resolve, 500));
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// 1. 混合检索 (Vector + Graph + Rerank) -> POST /api/v1/retrieve
// ---------------------------------------------------------------------------
export async function retrieveEvidence(query: string, config: AppConfig): Promise<Evidence> {
  const resp = await fetch(`${base(config)}/api/v1/retrieve`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      query,
      topK: config.topK,
      topN: config.topN,
      kgHopCount: config.kgHopCount,
      minConfidence: config.minConfidence,
      embeddingModel: config.embeddingModel,
      embeddingBaseUrl: config.baseUrl,
      embeddingToken: config.token,
      rerankModel: config.rerankModel,
      rerankBaseUrl: config.baseUrl,
      rerankToken: config.token,
      bm25Weight: config.bm25Weight,
      vectorWeight: config.vectorWeight,
      graphWeight: config.graphWeight,
      graphTermModel: config.graphTermModel,
      graphTermBaseUrl: config.baseUrl,
      graphTermToken: config.token,
      graphTermPrompt: config.graphTermPrompt,
    }),
  });
  if (!resp.ok) throw new Error(`retrieve 失败 HTTP ${resp.status}`);
  return (await resp.json()) as Evidence;
}

// ---------------------------------------------------------------------------
// 2. Neo4j 子图扩展 (N-Hop) -> POST /api/v1/graph/expand
// ---------------------------------------------------------------------------
export async function expandSubgraph(
  seedEntities: string[],
  config: AppConfig,
  maxNodes = 60
): Promise<Evidence['graph']> {
  const resp = await fetch(`${base(config)}/api/v1/graph/expand`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ seedEntities, hopCount: config.kgHopCount, maxNodes }),
  });
  if (!resp.ok) throw new Error(`graph/expand 失败 HTTP ${resp.status}`);
  return (await resp.json()) as Evidence['graph'];
}

// ---------------------------------------------------------------------------
// 3. 按 DOI 取文献片段 -> GET /api/v1/document/:doi
// ---------------------------------------------------------------------------
export async function getDocumentByDoi(
  doi: string,
  config: AppConfig
): Promise<{ doi: string; title?: string; passages: { text: string; section?: string; page?: string }[] }> {
  const resp = await fetch(`${base(config)}/api/v1/document/${encodeURIComponent(doi)}`);
  if (!resp.ok) throw new Error(`document 失败 HTTP ${resp.status}`);
  return await resp.json();
}

// ---------------------------------------------------------------------------
// 4. 一站式 RAG + LLM 流式 (SSE) -> POST /api/v1/chat/stream
//    服务端先回吐 evidence，再流式 thinking / response，最后 done。
// ---------------------------------------------------------------------------
export interface ChatStreamCallbacks {
  onEvidence: (ev: Evidence) => void;
  onThinking: (chunk: string) => void;
  onResponse: (chunk: string) => void;
  onDone: (finalText: string) => void;
  onError: (err: Error) => void;
}

export async function chatStream(
  query: string,
  history: Message[],
  config: AppConfig,
  cb: ChatStreamCallbacks
): Promise<void> {
  const resp = await fetch(`${base(config)}/api/v1/chat/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      query,
      history: history.map(h => ({ role: h.role, content: h.content })),
      topK: config.topK,
      topN: config.topN,
      kgHopCount: config.kgHopCount,
      minConfidence: config.minConfidence,
      embeddingModel: config.embeddingModel,
      embeddingBaseUrl: config.baseUrl,
      embeddingToken: config.token,
      rerankModel: config.rerankModel,
      rerankBaseUrl: config.baseUrl,
      rerankToken: config.token,
      bm25Weight: config.bm25Weight,
      vectorWeight: config.vectorWeight,
      graphWeight: config.graphWeight,
      graphTermModel: config.graphTermModel,
      graphTermBaseUrl: config.baseUrl,
      graphTermToken: config.token,
      graphTermPrompt: config.graphTermPrompt,
      systemPrompt: config.systemPrompt,
      llmModel: config.llmModel,
      llmBaseUrl: config.baseUrl,
      llmToken: config.token,
      enableThinking: config.enableThinking,
    }),
  });
  if (!resp.ok || !resp.body) throw new Error(`chat/stream 失败 HTTP ${resp.status}`);

  const reader = resp.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let fullText = '';

  // SSE：事件块以空行分隔，块内含 event: 与 data: 两行
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split('\n\n');
    buffer = parts.pop() || '';
    for (const block of parts) {
      let event = 'message';
      let dataStr = '';
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) dataStr += line.slice(5).trim();
      }
      if (!dataStr) continue;
      let data: any;
      try {
        data = JSON.parse(dataStr);
      } catch {
        continue;
      }
      if (event === 'evidence') cb.onEvidence(data as Evidence);
      else if (event === 'thinking') cb.onThinking(data.text || '');
      else if (event === 'response') {
        fullText += data.text || '';
        cb.onResponse(data.text || '');
      } else if (event === 'done') cb.onDone(data.text || fullText);
      else if (event === 'error') cb.onError(new Error(data.message || '后端流式错误'));
    }
  }
}

// ---------------------------------------------------------------------------
// 5. 答案反馈 / 会话持久化 (预留，后端可选实现)
// ---------------------------------------------------------------------------
export interface FeedbackPayload {
  sessionId: string;
  messageId: string;
  rating: 'up' | 'down';
  comment?: string;
  badCitations?: string[];
}

export async function submitFeedback(p: FeedbackPayload, config: AppConfig): Promise<void> {
  await fetch(`${base(config)}/api/v1/feedback`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(p),
  }).catch(() => void 0);
}

