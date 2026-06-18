// 存储配置类型
export interface AppConfig {
  baseUrl: string;
  backendUrl: string; // 本地 RAG 后端地址 (FastAPI)；为空时前端直连大模型网关
  token: string;
  llmModel: string;
  embeddingModel: string;
  rerankModel: string;
  graphTermModel: string; // 图谱检索词抽取模型
  graphTermPrompt: string; // 图谱检索词抽取 Prompt
  enableThinking: boolean; // 是否针对 deepseek-v4-flash 开启深度思考
  topK: number; // 向量召回数
  topN: number; // 重排保留数
  minConfidence: number; // 低置信度感知阈值
  systemPrompt: string;
  kgHopCount: number; // 几跳关系扩展
  bm25Weight: number; // 关键词 BM25 检索权重
  vectorWeight: number; // 向量语义检索权重
  graphWeight: number; // 知识图谱路径检索权重
  adaptiveFallback: boolean; // 是否启用自适应检索兜底防御机制
  promptTemplate: string; // RAG 可解释提示词装配模板
}

// 来源文献 DOI 或片段信息
export interface SourceRef {
  doi: string;
  title?: string;
  snippet?: string; // 关联的原文片段
  page?: string | number;
  url?: string;
}

// 三元组类型定义 (支持未知字段透传，容宽性强)
export interface Triple {
  id: string;
  head: string;
  relation: string;
  tail: string;
  condition?: string;
  source?: string | SourceRef; // 支持 DOI 字符串或结构化元数据
  [key: string]: any; // 留足扩展字段
}

// 思维链 Step 类型
export interface CoTStep {
  step: number;
  thought: string;
  based_on?: string[]; // 关联的三元组 ID 列表
}

// 思维链数据结构
export interface CoT {
  id?: string;
  question: string;
  chain_of_thought: CoTStep[];
  final_conclusion: string;
  source?: string | string[] | SourceRef[];
}

// 检索状态分类
export type RetrievalStatus = 'HIT' | 'LOW_CONF' | 'EMPTY';

// 一次 RAG 检索召回的证据包
export interface Evidence {
  status: RetrievalStatus;
  maxScore: number | null;
  triples: Triple[];
  cots: CoT[];
  passages?: { text: string; source: string | SourceRef }[];
  graph?: {
    nodes: { id: string; label: string; type: 'entity' | 'triple' }[];
    edges: { source: string; target: string; label: string; tripleId?: string }[];
    cypher?: string;
    cypherParams?: Record<string, any>;
  };
  retrieval?: {
    rewrittenQueries: string[];
    cypher?: string;
    cypherParams?: Record<string, any>;
    cypherTerms?: {
      raw?: string[];
      anchors?: string[];
      concepts?: string[];
      [key: string]: string[] | undefined;
    };
    weights?: { bm25: number; vector: number; graph: number };
    confidenceParts?: {
      score_triple: number | null;
      score_cot: number | null;
      score_graph: number | null;
    };
    fusionTopN?: {
      id: string;
      score: number;
      confidence: number | null;
      preview: string;
      type: 'triple' | 'passage' | 'cot' | string;
      routes: string[];
    }[];
    embeddingTopK: { id: string; score: number; preview: string; type: 'triple' | 'cot' }[];
    rerankTopN: { id: string; score: number; preview: string; type: 'triple' | 'cot' }[];
  };
}

// 聊天消息类型
export interface MessageVersion {
  content: string;
  reasoning_content?: string;
  evidence?: Evidence;
  timestamp: number;
}

export interface Message {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  reasoning_content?: string; // DeepSeek-R1 类的思考段落
  timestamp: number;
  evidence?: Evidence; // 与本消息关联的 RAG 证据
  branchGroupId?: string;
  activeVersion?: number;
  versions?: MessageVersion[];
}

// 会话会话
export interface ChatSession {
  id: string;
  title: string;
  messages: Message[];
  createdTime: number;
}
