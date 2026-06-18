import { AppConfig, Evidence, Message, RetrievalStatus } from '../types';
import { mockTriples, mockCoTs, mockPassages } from '../mockData';
import * as backendApi from './backendApi';

export type { AppConfig };

export const DEFAULT_GRAPH_TERM_PROMPT = `你负责把化学工程中文问题转换为 Neo4j 知识图谱检索词。
只输出 JSON，不要输出 Markdown。格式：{"terms":["term1","term2"]}。
优先抽取材料名、催化剂名、缩写、英文属性名、英文关系词和机理词。`;

export const DEFAULT_CONFIG: AppConfig = {
  baseUrl: 'https://uni-api.cstcloud.cn/v1',
  backendUrl: '',
  token: '',
  llmModel: 'deepseek-v4-flash',
  embeddingModel: 'qwen3-embedding:8b',
  rerankModel: 'qwen3-reranker:8b',
  graphTermModel: 'deepseek-v4-flash',
  graphTermPrompt: DEFAULT_GRAPH_TERM_PROMPT,
  enableThinking: true,
  topK: 5,
  topN: 3,
  minConfidence: 0.35,
  kgHopCount: 2,
  systemPrompt: `你是化学工程问答系统的专家助手。请优先基于召回证据回答，关键结论需要附带 [T*]、[C*] 或 DOI 引用；证据不足时明确说明不确定性。`,
  bm25Weight: 0.3,
  vectorWeight: 0.5,
  graphWeight: 0.2,
  adaptiveFallback: true,
  promptTemplate: `[SYSTEM_INSTRUCTION]
请基于召回证据回答问题，保持中文、可追溯、不过度编造。

【文献证据】
{{DOCUMENT_CONTEXT}}

【图谱三元组】
{{GRAPH_TRIPLES}}

【思维链证据】
{{REASONING_CHAIN}}

【用户问题】
{{QUERY}}`,
};

let currentConfig: AppConfig = { ...DEFAULT_CONFIG };

function sanitizeConfig(raw: unknown): AppConfig {
  const parsed: Record<string, unknown> = { ...((raw || {}) as Record<string, unknown>) };
  [
    'llmBaseUrl',
    'llmToken',
    'embeddingBaseUrl',
    'embeddingToken',
    'rerankBaseUrl',
    'rerankToken',
    'graphTermBaseUrl',
    'graphTermToken',
  ].forEach(key => delete parsed[key]);

  const token = String(parsed.token || '');
  const llmModel = String(parsed.llmModel || '');
  const graphTermModel = String(parsed.graphTermModel || '');
  const baseUrl = String(parsed.baseUrl || '');

  if (token.startsWith('sk-') || token.length > 32) parsed.token = '';
  if (llmModel.toLowerCase().includes('gpt-5.5')) parsed.llmModel = DEFAULT_CONFIG.llmModel;
  if (graphTermModel.toLowerCase().includes('gpt-5.5')) {
    parsed.graphTermModel = DEFAULT_CONFIG.graphTermModel;
  }
  if (!baseUrl || baseUrl.toLowerCase().includes('oneapi-comate')) {
    parsed.baseUrl = DEFAULT_CONFIG.baseUrl;
  }

  return { ...DEFAULT_CONFIG, ...parsed } as AppConfig;
}

export function loadConfig(): AppConfig {
  try {
    const saved = localStorage.getItem('CHEM_QA_CONFIG');
    if (saved) {
      currentConfig = sanitizeConfig(JSON.parse(saved));
      localStorage.setItem('CHEM_QA_CONFIG', JSON.stringify(currentConfig));
      return currentConfig;
    }
  } catch (err) {
    console.error('Failed to load config', err);
  }
  currentConfig = { ...DEFAULT_CONFIG };
  return currentConfig;
}

export function saveConfig(config: AppConfig): void {
  currentConfig = sanitizeConfig(config);
  localStorage.setItem('CHEM_QA_CONFIG', JSON.stringify(currentConfig));
}

function calculateSim(query: string, text: string): number {
  const terms = Array.from(
    new Set(query.toLowerCase().split(/[\s,，。！、.？?：:()（）]+/).filter(Boolean)),
  );
  if (!terms.length) return 0;
  const target = text.toLowerCase();
  let matches = 0;
  for (const term of terms) {
    if (target.includes(term)) matches += Math.min(term.length, 12);
  }
  return Math.min(0.95, matches / Math.max(terms.length * 8, 1));
}

export function performLocalRetrieval(query: string, config: AppConfig): Evidence {
  const normQuery = query.toLowerCase();
  const tripleScores = mockTriples
    .map(triple => {
      const text = `${triple.head} ${triple.relation} ${triple.tail} ${triple.condition || ''}`;
      let score = calculateSim(normQuery, text);
      if (normQuery.includes(String(triple.head).toLowerCase())) score += 0.25;
      return { triple, score: Math.min(0.98, score) };
    })
    .filter(item => item.score > 0.05)
    .sort((a, b) => b.score - a.score);

  const cotScores = mockCoTs
    .map(cot => {
      let score =
        calculateSim(normQuery, cot.question) * 0.5 +
        calculateSim(normQuery, cot.final_conclusion) * 0.3;
      for (const step of cot.chain_of_thought) {
        score += calculateSim(normQuery, step.thought) * 0.05;
      }
      return { cot, score: Math.min(0.95, score) };
    })
    .filter(item => item.score > 0.05)
    .sort((a, b) => b.score - a.score);

  const triples = tripleScores.slice(0, config.topK).map(item => item.triple);
  const cots = cotScores.slice(0, Math.max(1, Math.min(3, config.topN))).map(item => item.cot);
  const passages = mockPassages.slice(0, Math.max(1, Math.min(3, config.topN)));
  const maxScore = Math.max(tripleScores[0]?.score || 0, cotScores[0]?.score || 0);

  let status: RetrievalStatus = 'HIT';
  if (!triples.length && !cots.length) status = 'EMPTY';
  else if (maxScore < config.minConfidence) status = 'LOW_CONF';

  const graphNodes: { id: string; label: string; type: 'entity' | 'triple' }[] = [];
  const graphEdges: { source: string; target: string; label: string; tripleId?: string }[] = [];
  const added = new Set<string>();
  triples.forEach(triple => {
    [triple.head, triple.tail].forEach(name => {
      if (!added.has(name)) {
        added.add(name);
        graphNodes.push({ id: name, label: name, type: 'entity' });
      }
    });
    graphEdges.push({
      source: triple.head,
      target: triple.tail,
      label: triple.relation,
      tripleId: triple.id,
    });
  });

  const embeddingTopK = [
    ...tripleScores.map(item => ({
      id: item.triple.id,
      score: item.score,
      preview: `[Triple] ${item.triple.head} -> ${item.triple.relation} -> ${item.triple.tail}`,
      type: 'triple' as const,
    })),
    ...cotScores.map(item => ({
      id: item.cot.id || 'COT',
      score: item.score,
      preview: `[CoT] ${item.cot.question}`,
      type: 'cot' as const,
    })),
  ].slice(0, 8);

  const rerankTopN = embeddingTopK
    .map(item => ({ ...item, score: Math.min(0.99, item.score * 1.05) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, config.topN);

  return {
    status,
    maxScore: maxScore ? Number(maxScore.toFixed(3)) : null,
    triples,
    cots,
    passages,
    graph: { nodes: graphNodes, edges: graphEdges },
    retrieval: {
      rewrittenQueries: [query],
      weights: {
        bm25: config.bm25Weight,
        vector: config.vectorWeight,
        graph: config.graphWeight,
      },
      confidenceParts: {
        score_triple: tripleScores[0]?.score ?? null,
        score_cot: cotScores[0]?.score ?? null,
        score_graph: null,
      },
      embeddingTopK,
      rerankTopN,
    },
  };
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function buildMockAnswer(question: string, evidence: Evidence): string {
  if (evidence.status === 'EMPTY') {
    return `当前模拟知识库没有召回到与“${question}”直接相关的证据。请在设置页连接本地 RAG 后端后使用真实语料检索。`;
  }

  const tripleLines = evidence.triples
    .slice(0, 4)
    .map((triple, index) => `- [T${index + 1}] ${triple.head} --${triple.relation}-> ${triple.tail}`)
    .join('\n');
  const cotLines = evidence.cots
    .slice(0, 2)
    .map((cot, index) => `- [C${index + 1}] ${cot.final_conclusion}`)
    .join('\n');
  const passageLines = (evidence.passages || [])
    .slice(0, 2)
    .map((passage, index) => `- [P${index + 1}] ${passage.text}`)
    .join('\n');

  return `### 结论摘要
这是前端内置模拟数据生成的演示回答。针对“${question}”，系统召回了 ${evidence.triples.length} 条三元组、${evidence.cots.length} 条思维链和 ${(evidence.passages || []).length} 条原文片段。

### 图谱事实
${tripleLines || '- 暂无三元组。'}

### 推理链
${cotLines || '- 暂无思维链。'}

### 原文片段
${passageLines || '- 暂无原文片段。'}

### 使用提示
公开仓库默认不包含真实 token 和全量语料。若需要真实 RAG，请在本地配置后端地址、模型网关 token、Neo4j 和 Qdrant 数据。`;
}

async function simulateLocalStream(
  question: string,
  evidence: Evidence,
  callbacks: {
    onThinking: (chunk: string) => void;
    onResponse: (chunk: string) => void;
    onDone: (finalText: string) => void;
  },
) {
  callbacks.onThinking('[Mock] 正在基于内置三元组、思维链和原文片段组织回答...\n');
  await sleep(150);
  const text = buildMockAnswer(question, evidence);
  let full = '';
  for (let i = 0; i < text.length; i += 8) {
    const chunk = text.slice(i, i + 8);
    full += chunk;
    callbacks.onResponse(chunk);
    await sleep(12);
  }
  callbacks.onDone(full);
}

export async function streamChat(
  question: string,
  history: Message[],
  config: AppConfig,
  callbacks: {
    onEvidence: (evidence: Evidence) => void;
    onThinking: (chunk: string) => void;
    onResponse: (chunk: string) => void;
    onDone: (finalText: string) => void;
    onError: (err: Error) => void;
  },
) {
  try {
    if (config.backendUrl && config.backendUrl.trim()) {
      const ready = await backendApi.isBackendReady(config);
      if (!ready) {
        throw new Error(`本地 RAG 后端未就绪：${config.backendUrl}`);
      }
      await backendApi.chatStream(question, history, config, callbacks);
      return;
    }

    const evidence = performLocalRetrieval(question, config);
    callbacks.onEvidence(evidence);
    await simulateLocalStream(question, evidence, callbacks);
  } catch (err: any) {
    callbacks.onError(err instanceof Error ? err : new Error(String(err)));
  }
}

