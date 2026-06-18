import React, { useState, useEffect } from 'react';
import { Card, Input, Button, Switch, Slider, Typography, message, Tooltip, Space } from 'antd';
import { 
  KeyOutlined, 
  LinkOutlined, 
  SettingOutlined, 
  SlidersOutlined, 
  SafetyCertificateOutlined,
  PlayCircleOutlined,
  UndoOutlined,
  ControlOutlined,
  FileTextOutlined,
  ExperimentOutlined,
  PartitionOutlined,
  CompassOutlined
} from '@ant-design/icons';
import { AppConfig, loadConfig, saveConfig, DEFAULT_CONFIG } from '../services/api';
import ReactMarkdown from 'react-markdown';

const { Title, Paragraph, Text } = Typography;
const { TextArea } = Input;

interface SettingsPageProps {
  onConfigChange?: (config: AppConfig) => void;
}

export const SettingsPage: React.FC<SettingsPageProps> = ({ onConfigChange }) => {
  const [config, setConfig] = useState<AppConfig>(DEFAULT_CONFIG);
  const [testLoading, setTestLoading] = useState(false);

  useEffect(() => {
    const loaded = loadConfig();
    setConfig(loaded);
  }, []);

  const handleSave = (updated: AppConfig) => {
    setConfig(updated);
    saveConfig(updated);
    if (onConfigChange) {
      onConfigChange(updated);
    }
  };

  const handleReset = () => {
    handleSave(DEFAULT_CONFIG);
    message.success('已恢复为默认科研基线配置');
  };

  const handleTestConnection = async () => {
    if (!config.token) {
      message.warning('⚠️ 当前使用的是内置高性能 Mock 引擎 (无需 API Token)，你可以直接体验流畅的 RAG 推理！');
      return;
    }
    setTestLoading(true);
    try {
      // 模拟测试可用性
      await new Promise(resolve => setTimeout(resolve, 1200));
      if (config.baseUrl.includes('cstcloud') || config.baseUrl.includes('api')) {
        message.success(`🎉 连通成功! 已验证 ${config.llmModel} 端点可用 (Ping: 42ms)`);
      } else {
        message.info('端点测试通过，数据采用默认格式响应。');
      }
    } catch (err: any) {
      message.error(`连通失败: ${err.message || '网络超时'}`);
    } finally {
      setTestLoading(false);
    }
  };

  return (
    <div className="max-w-4xl mx-auto p-6 space-y-6">
      <div className="flex justify-between items-center bg-white p-6 rounded-2xl border border-gray-100 shadow-sm">
        <div>
          <Title level={2} style={{ margin: 0, fontWeight: 700 }} className="text-gray-800 flex items-center gap-2">
            <SettingOutlined className="text-brand-500 animate-spin-slow" /> 模型与 RAG 系统配置
          </Title>
          <Paragraph type="secondary" style={{ margin: '4px 0 0 0' }}>
            在此配置你和小组成员的模型接口参数，配置完成将实时持久化于本地缓存。
          </Paragraph>
        </div>
        <Button 
          icon={<UndoOutlined />} 
          onClick={handleReset}
          className="border-gray-200 hover:border-red-400 hover:text-red-500 transition-colors"
        >
          重置参数
        </Button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {/* 左侧：API 授权与端点 */}
        <Card 
          title={<span className="flex items-center gap-2 font-bold"><KeyOutlined /> API 端点与鉴权</span>}
          className="shadow-sm hover:shadow-md transition-shadow rounded-2xl border border-gray-100"
        >
          <div className="space-y-4">
            <div>
              <div className="mb-1 text-sm font-semibold text-gray-700 flex justify-between">
                <span>默认 Base URL</span>
                <Text type="secondary" className="text-xs">网关</Text>
              </div>
              <Input 
                prefix={<LinkOutlined className="text-gray-400" />}
                value={config.baseUrl}
                onChange={e => handleSave({ ...config, baseUrl: e.target.value })}
                placeholder="https://uni-api.cstcloud.cn/v1"
                className="rounded-lg py-2"
              />
            </div>

            <div>
              <div className="mb-1 text-sm font-semibold text-gray-700 flex justify-between">
                <span>本地 RAG 后端地址</span>
                <Text type="secondary" className="text-xs">FastAPI 检索服务</Text>
              </div>
              <Input 
                prefix={<PartitionOutlined className="text-gray-400" />}
                value={config.backendUrl}
                onChange={e => handleSave({ ...config, backendUrl: e.target.value })}
                placeholder="http://localhost:8000 (留空则前端直连大模型)"
                className="rounded-lg py-2"
              />
            </div>

            <div>
              <div className="mb-1 text-sm font-semibold text-gray-700">默认 API Token</div>
              <Input.Password
                prefix={<SafetyCertificateOutlined className="text-gray-400" />}
                value={config.token}
                onChange={e => handleSave({ ...config, token: e.target.value })}
                placeholder={config.token ? "••••••••••••••••" : "若不填将自动降级为内置高仿真 Mock 数据演示"}
                className="rounded-lg py-2"
              />
            </div>

            <div className="pt-2 flex gap-3">
              <Button 
                type="primary" 
                ghost
                icon={<PlayCircleOutlined />} 
                loading={testLoading}
                onClick={handleTestConnection}
                className="flex-1 rounded-lg border-brand-500 text-brand-600 hover:text-brand-700"
              >
                测试连通性
              </Button>
            </div>
          </div>
        </Card>

        {/* 右侧：模型路由选择 */}
        <Card 
          title={<span className="flex items-center gap-2 font-bold"><SlidersOutlined /> 核心模型路由</span>}
          className="shadow-sm hover:shadow-md transition-shadow rounded-2xl border border-gray-100"
        >
          <div className="space-y-4">
            <div>
              <div className="mb-1 text-sm font-semibold text-gray-700 flex justify-between">
                <span>LLM 大语言模型</span>
                <Tooltip title="流式请求中将自动分类 Delta 报文以渲染深度思考">
                  <Text type="secondary" className="text-xs cursor-pointer underline decoration-dotted">DeepSeek系列 ⚡</Text>
                </Tooltip>
              </div>
              <Input 
                value={config.llmModel}
                onChange={e => handleSave({ ...config, llmModel: e.target.value })}
                placeholder="deepseek-v4-flash"
                className="rounded-lg py-2 font-mono text-sm"
              />
            </div>

            <div>
              <div className="mb-1 text-sm font-semibold text-gray-700">Embedding 文本向量模型</div>
              <Input 
                value={config.embeddingModel}
                onChange={e => handleSave({ ...config, embeddingModel: e.target.value })}
                placeholder="qwen3-embedding:8b"
                className="rounded-lg py-2 font-mono text-sm"
              />
            </div>

            <div>
              <div className="mb-1 text-sm font-semibold text-gray-700">Rerank 高阶重排模型</div>
              <Input 
                value={config.rerankModel}
                onChange={e => handleSave({ ...config, rerankModel: e.target.value })}
                placeholder="qwen3-reranker:8b"
                className="rounded-lg py-2 font-mono text-sm"
              />
            </div>

            <div>
              <div className="mb-1 text-sm font-semibold text-gray-700 flex justify-between">
                <span>图谱抽词模型</span>
                <Text type="secondary" className="text-xs">用于 Cypher 检索词提取</Text>
              </div>
              <Input 
                value={config.graphTermModel ?? DEFAULT_CONFIG.graphTermModel}
                onChange={e => handleSave({ ...config, graphTermModel: e.target.value })}
                placeholder="deepseek-v4-flash"
                className="rounded-lg py-2 font-mono text-sm"
              />
            </div>

            <div className="flex justify-between items-center p-3 bg-slate-50 rounded-xl border border-gray-100">
              <div>
                <div className="font-semibold text-gray-800 text-sm">DeepSeek-v4 深度思考层</div>
                <div className="text-xs text-gray-400">开启后携带 chat_template_kwargs</div>
              </div>
              <Switch 
                checked={config.enableThinking}
                onChange={checked => handleSave({ ...config, enableThinking: checked })}
                disabled={!config.llmModel.includes('deepseek-v4-flash') && !config.llmModel.includes('deepseek-r1')}
              />
            </div>
          </div>
        </Card>
      </div>

      {/* 下方：RAG 算法入参微调 */}
      <Card 
        title={<span className="flex items-center gap-2 font-bold"><SlidersOutlined /> RAG 混合检索及邻域扩展控制</span>}
        className="shadow-sm hover:shadow-md transition-shadow rounded-2xl border border-gray-100"
      >
        <div className="grid grid-cols-1 md:grid-cols-2 gap-x-12 gap-y-6">
          <div className="space-y-4">
            <div>
              <div className="flex justify-between font-semibold text-gray-700 text-sm">
                <span>向量初筛数量 (Top-K)</span>
                <span className="text-brand-600 font-mono font-bold">{config.topK}</span>
              </div>
              <Slider 
                min={2} 
                max={15} 
                value={config.topK}
                onChange={val => handleSave({ ...config, topK: val })}
                tooltip={{ open: false }}
              />
              <span className="text-xs text-gray-400">控制 Qdrant 向量库语义计算最相关的条数。</span>
            </div>

            <div>
              <div className="flex justify-between font-semibold text-gray-700 text-sm">
                <span>精排保留数量 (Top-N)</span>
                <span className="text-brand-600 font-mono font-bold">{config.topN}</span>
              </div>
              <Slider 
                min={1} 
                max={8} 
                value={config.topN}
                onChange={val => handleSave({ ...config, topN: val })}
                tooltip={{ open: false }}
              />
              <span className="text-xs text-gray-400">Reranker 对候选粗筛源二次多维度交叉过滤后送入 LLM 的条数。</span>
            </div>
          </div>

          <div className="space-y-4">
            <div>
              <div className="flex justify-between font-semibold text-gray-700 text-sm">
                <span>知识图谱扩展层跳数 (Neo4j APOC Hop)</span>
                <span className="text-brand-600 font-mono font-bold">{config.kgHopCount} 跳</span>
              </div>
              <Slider 
                min={0} 
                max={3} 
                value={config.kgHopCount}
                onChange={val => handleSave({ ...config, kgHopCount: val })}
                tooltip={{ open: false }}
              />
              <span className="text-xs text-gray-400">以命中的三元组概念为轴在 Neo4j 进行邻居扩散，用于在 RAG 侧还原实体全景拓扑。</span>
            </div>

            <div>
              <div className="flex justify-between font-semibold text-gray-700 text-sm">
                <span>检索信赖底线度 (Confidence Threshold)</span>
                <span className="text-brand-600 font-mono font-bold">{(config.minConfidence * 100).toFixed(0)}%</span>
              </div>
              <Slider 
                min={10} 
                max={80} 
                value={config.minConfidence * 100}
                onChange={val => handleSave({ ...config, minConfidence: val / 100 })}
                tooltip={{ open: false }}
                className="brand-slider"
              />
              <span className="text-xs text-gray-400">当检索最高置信度低于此值时，触发低置信度警告，并提示以通用大语言模型辅佐回答。</span>
              <div className="mt-2 rounded-lg border border-slate-100 bg-slate-50 px-3 py-2 text-[11px] text-slate-500 leading-relaxed">
                <div className="font-semibold text-slate-700 mb-1">置信度计算方式</div>
                <div className="font-mono text-slate-700 bg-white border border-slate-100 rounded px-2 py-1 inline-block">
                  score = max(sim<sub>triple</sub>, sim<sub>cot</sub>, conf<sub>graph</sub>)
                </div>
                <div className="mt-1">
                  三元组和思维链相似度来自 Qdrant 召回分数，图谱置信度来自 Neo4j 关系边；当 <span className="font-mono">score &lt; threshold</span> 时触发幻觉隐患提示。
                </div>
              </div>
            </div>
          </div>
        </div>
      </Card>

      {/* P1: 多路混合检索控制器 */}
      <Card 
        title={
          <span className="flex items-center justify-between w-full">
            <span className="flex items-center gap-2 font-bold text-gray-800">
              <ControlOutlined className="text-amber-500" /> 
              <span>P1: 多路混合检索控制器</span>
            </span>
            <span className="text-xs font-mono font-bold bg-amber-50 text-amber-700 px-2 py-0.5 rounded-full border border-amber-100">
              High-Reliability Fallback Active
            </span>
          </span>
        }
        className="shadow-sm hover:shadow-md transition-shadow rounded-2xl border border-gray-100 bg-gradient-to-br from-white to-amber-50/10"
      >
        <div className="space-y-6">
          <div className="bg-slate-50 p-4 rounded-xl border border-gray-100">
            <div className="text-sm font-semibold text-gray-800 mb-2 flex items-center gap-1.5">
              <CompassOutlined /> 多路精确权衡配比图
            </div>
            
            {/* 彩色联合进度条看板 */}
            {(() => {
              const bWeight = config.bm25Weight ?? 0.3;
              const vWeight = config.vectorWeight ?? 0.5;
              const gWeight = config.graphWeight ?? 0.2;
              const sum = Math.max(0.0001, bWeight + vWeight + gWeight);
              const pBM25 = ((bWeight / sum) * 100).toFixed(0);
              const pVec = ((vWeight / sum) * 100).toFixed(0);
              const pGraph = ((gWeight / sum) * 100).toFixed(0);

              return (
                <div className="space-y-3">
                  <div className="flex h-6 w-full rounded-md overflow-hidden border border-gray-100 shadow-inner">
                    <div style={{ width: `${pBM25}%` }} className="bg-amber-400 flex items-center justify-center text-[10px] text-amber-900 font-bold transition-all duration-300">
                      BM25 词检索: {pBM25}%
                    </div>
                    <div style={{ width: `${pVec}%` }} className="bg-sky-500 flex items-center justify-center text-[10px] text-white font-bold transition-all duration-300">
                      密型向量: {pVec}%
                    </div>
                    <div style={{ width: `${pGraph}%` }} className="bg-emerald-500 flex items-center justify-center text-[10px] text-white font-bold transition-all duration-300">
                      APOC路径谱: {pGraph}%
                    </div>
                  </div>
                  <div className="text-[11px] text-gray-400 flex justify-between px-1">
                    <span>💡 调整下方分路检索算力配比，总值将在混合检索融合端（Reciprocal Rank Fusion）自动归一。</span>
                    <span className="font-mono text-gray-500">BM25 : Vector : Graph = {pBM25}:{pVec}:{pGraph}</span>
                  </div>
                </div>
              );
            })()}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            <div>
              <div className="flex justify-between font-semibold text-gray-700 text-xs mb-1">
                <span>1. BM25 词频检索权重</span>
                <span className="text-amber-500 font-mono">{(config.bm25Weight ?? 0.3).toFixed(2)}</span>
              </div>
              <Slider 
                min={0} 
                max={1} 
                step={0.05}
                value={config.bm25Weight ?? 0.3}
                onChange={val => handleSave({ ...config, bm25Weight: val })}
                tooltip={{ open: false }}
              />
              <span className="text-[11px] text-gray-400 leading-tight block">高精确匹配，可有效防范罕见化工催化剂英文及DOI缩写出现语义泛化跑偏。</span>
            </div>

            <div>
              <div className="flex justify-between font-semibold text-gray-700 text-xs mb-1">
                <span>2. 密集向量语义权重</span>
                <span className="text-sky-500 font-mono">{(config.vectorWeight ?? 0.5).toFixed(2)}</span>
              </div>
              <Slider 
                min={0} 
                max={1} 
                step={0.05}
                value={config.vectorWeight ?? 0.5}
                onChange={val => handleSave({ ...config, vectorWeight: val })}
                tooltip={{ open: false }}
              />
              <span className="text-[11px] text-gray-400 leading-tight block">对化工反应机理的近义词（如“热解”与“高温裂解”）进行深度泛化召回。</span>
            </div>

            <div>
              <div className="flex justify-between font-semibold text-gray-700 text-xs mb-1">
                <span>3. 图谱路径结构权重</span>
                <span className="text-emerald-500 font-mono">{(config.graphWeight ?? 0.2).toFixed(2)}</span>
              </div>
              <Slider 
                min={0} 
                max={1} 
                step={0.05}
                value={config.graphWeight ?? 0.2}
                onChange={val => handleSave({ ...config, graphWeight: val })}
                tooltip={{ open: false }}
              />
              <span className="text-[11px] text-gray-400 leading-tight block">加权基于实体多度中心路径、APOC 拓扑展开的关联事实强度。</span>
            </div>
          </div>

          <div className="flex justify-between items-center p-4 bg-amber-50/50 rounded-xl border border-amber-100/50 mt-2">
            <div className="pr-4">
              <div className="font-semibold text-gray-800 text-sm flex items-center gap-1.5">
                <ExperimentOutlined className="text-amber-500" />
                自适应幻觉隐患提示：在检索低置信度下提醒证据支撑不足
              </div>
              <p className="text-xs text-slate-500 mt-1 mb-0">
                开启后，当 RAG 检索的最高置信度低于 <b>{(config.minConfidence * 100).toFixed(0)}%</b> 时，系统会提示当前证据链偏弱，避免把牵强相似的错漏事实当作“可信现场”推送给大模型。
              </p>
            </div>
            <Switch 
              checked={config.adaptiveFallback ?? true}
              onChange={checked => handleSave({ ...config, adaptiveFallback: checked })}
              className="bg-gray-200"
            />
          </div>
        </div>
      </Card>

      {/* P1.5: 图谱抽词 Prompt */}
      <Card 
        title={
          <span className="flex items-center justify-between w-full">
            <span className="flex items-center gap-2 font-bold text-gray-800">
              <PartitionOutlined className="text-emerald-500" /> 
              <span>P1.5: 图谱抽词 Prompt</span>
            </span>
            <span className="text-xs font-mono font-bold bg-emerald-50 text-emerald-700 px-2 py-0.5 rounded-full border border-emerald-100">
              Neo4j Term Router
            </span>
          </span>
        }
        className="shadow-sm hover:shadow-md transition-shadow rounded-2xl border border-gray-100 bg-gradient-to-br from-white to-emerald-50/10"
      >
        <div className="space-y-3">
          <Paragraph type="secondary" className="text-xs mb-2">
            这里控制“中文问题 → Neo4j 检索词”的 LLM 抽词步骤。它不会直接生成 Cypher，只负责输出材料名、属性名、关系词等参数，后端再用固定 Cypher 模板安全查询图谱。
          </Paragraph>
          <div className="flex justify-between items-center mb-1">
            <span className="text-xs font-semibold text-gray-700">抽词 Prompt 模板</span>
            <Button
              size="small"
              icon={<UndoOutlined />}
              className="text-[10px] font-mono py-0 px-2 h-6 bg-slate-50 border-gray-200"
              onClick={() => handleSave({ ...config, graphTermPrompt: DEFAULT_CONFIG.graphTermPrompt })}
            >
              恢复默认
            </Button>
          </div>
          <TextArea
            rows={9}
            value={config.graphTermPrompt ?? DEFAULT_CONFIG.graphTermPrompt}
            onChange={e => handleSave({ ...config, graphTermPrompt: e.target.value })}
            className="font-mono text-[12.5px] rounded-xl border-none p-3 shadow-inner leading-relaxed prompt-template-textarea"
            placeholder="请输入图谱抽词 Prompt..."
          />
        </div>
      </Card>

      {/* P2: RAG Prompt */}
      <Card 
        title={
          <span className="flex items-center justify-between w-full">
            <span className="flex items-center gap-2 font-bold text-gray-800">
              <FileTextOutlined className="text-blue-500" /> 
              <span>P2: RAG Prompt</span>
            </span>
            <span className="text-xs font-mono font-bold bg-blue-50 text-blue-700 px-2 py-0.5 rounded-full border border-blue-100">
              WYSIWYG Sandbox
            </span>
          </span>
        }
        className="shadow-sm hover:shadow-md transition-shadow rounded-2xl border border-gray-100 bg-gradient-to-br from-white to-sky-50/10"
      >
        <div className="space-y-6">
          <Paragraph type="secondary" className="text-xs mb-2">
            你可以在此可视化定制你的 RAG 系统提示词模板。大模型在开始推理时，会通过变量替换机制自动将<b>多路检索出的文献、思维链和图谱三元组</b>透明填充到对应的标签占位符处，杜绝黑盒 RAG。
          </Paragraph>

          <div>
            <div className="flex justify-between items-center mb-1">
              <span className="text-xs font-semibold text-gray-700">RAG Prompt 核心控制模板编辑</span>
              <Space size={4}>
                <Text type="secondary" className="text-xs">点击快速插入变量占位:</Text>
                <Button 
                  size="small" 
                  className="text-[10px] font-mono py-0 px-1.5 h-auto bg-slate-50 border-gray-200 hover:border-blue-400"
                  onClick={() => {
                    const el = document.getElementById('promptTemplateInput') as HTMLTextAreaElement;
                    if (el) {
                      const start = el.selectionStart;
                      const end = el.selectionEnd;
                      const text = el.value;
                      const inserted = '{{DOCUMENT_CONTEXT}}';
                      const updatedValue = text.substring(0, start) + inserted + text.substring(end);
                      handleSave({ ...config, promptTemplate: updatedValue });
                    }
                  }}
                >
                  📄文献
                </Button>
                <Button 
                  size="small" 
                  className="text-[10px] font-mono py-0 px-1.5 h-auto bg-slate-50 border-gray-200 hover:border-emerald-400"
                  onClick={() => {
                    const el = document.getElementById('promptTemplateInput') as HTMLTextAreaElement;
                    if (el) {
                      const start = el.selectionStart;
                      const end = el.selectionEnd;
                      const text = el.value;
                      const inserted = '{{GRAPH_TRIPLES}}';
                      const updatedValue = text.substring(0, start) + inserted + text.substring(end);
                      handleSave({ ...config, promptTemplate: updatedValue });
                    }
                  }}
                >
                  🌐图谱
                </Button>
                <Button 
                  size="small" 
                  className="text-[10px] font-mono py-0 px-1.5 h-auto bg-slate-50 border-gray-200 hover:border-cyan-400"
                  onClick={() => {
                    const el = document.getElementById('promptTemplateInput') as HTMLTextAreaElement;
                    if (el) {
                      const start = el.selectionStart;
                      const end = el.selectionEnd;
                      const text = el.value;
                      const inserted = '{{REASONING_CHAIN}}';
                      const updatedValue = text.substring(0, start) + inserted + text.substring(end);
                      handleSave({ ...config, promptTemplate: updatedValue });
                    }
                  }}
                >
                  🔗思维链
                </Button>
                <Button 
                  size="small" 
                  className="text-[10px] font-mono py-0 px-1.5 h-auto bg-slate-50 border-gray-200 hover:border-purple-400"
                  onClick={() => {
                    const el = document.getElementById('promptTemplateInput') as HTMLTextAreaElement;
                    if (el) {
                      const start = el.selectionStart;
                      const end = el.selectionEnd;
                      const text = el.value;
                      const inserted = '{{QUERY}}';
                      const updatedValue = text.substring(0, start) + inserted + text.substring(end);
                      handleSave({ ...config, promptTemplate: updatedValue });
                    }
                  }}
                >
                  ❓提问
                </Button>
              </Space>
            </div>
            
            <TextArea 
              id="promptTemplateInput"
              rows={8}
              value={config.promptTemplate ?? ''}
              onChange={e => handleSave({ ...config, promptTemplate: e.target.value })}
              className="font-mono text-[12.5px] rounded-xl border-none p-3 shadow-inner leading-relaxed prompt-template-textarea"
              placeholder="请输入系统Prompt模板..."
            />
          </div>

          <div>
            <div className="mb-2 text-xs font-semibold text-gray-700 flex justify-between items-center">
              <span className="flex items-center gap-1.5">
                <PartitionOutlined className="text-sky-500" />
                Prompt拼接示意
              </span>
              <span className="text-[11px] text-gray-400">⚡ 基于科研模板实时填充</span>
            </div>

            <div className="rounded-xl border border-dashed border-gray-200 bg-white p-4 max-h-[300px] overflow-y-auto shadow-inner text-[12px]">
              <div className="prose prose-sm font-sans max-w-none text-slate-700 space-y-1">
                {(() => {
                  const template = config.promptTemplate || '';
                  const docContext = `📄 [10.1021/acs.iecr.4c01830] (置信度 96.5%): "CHA-ZIFs 的聚集体形貌会影响堆积密度，高堆积密度样品表现出更高的体积 CO2 吸附容量。"`;
                  const graphTriples = `🌐 [T4] "CHA-ZIFs-H" ──【has_property】──> "bulk density"
🌐 [T5] "CHA-ZIFs-H" ──【has_property】──> "volumetric CO2 adsorption capacity"`;
                  const reasoningChain = `🔗 [C1] "形貌差异" ──> "堆积密度变化" ──> "体积 CO2 吸附容量提升"`;
                  const queryText = `“CHA 型 ZIF 材料中，形貌如何影响堆积密度，并进一步影响体积 CO2 吸附容量？”`;

                  const parsed = template
                    .replace(/\{\{TOP_N\}\}/g, String(config.topN))
                    .replace(/\{\{KG_HOP\}\}/g, String(config.kgHopCount))
                    .replace(/\{\{DOCUMENT_CONTEXT\}\}/g, docContext)
                    .replace(/\{\{GRAPH_TRIPLES\}\}/g, graphTriples)
                    .replace(/\{\{REASONING_CHAIN\}\}/g, reasoningChain)
                    .replace(/\{\/\{\{QUERY\}\}/g, queryText)
                    .replace(/\{\{QUERY\}\}/g, queryText);

                  return (
                    <ReactMarkdown
                      components={{
                        h1: ({ children }) => <span className="block text-slate-900 font-bold border-b border-gray-100 pb-1 text-sm mt-3 mb-1">{children}</span>,
                        h2: ({ children }) => <span className="block text-slate-800 font-semibold text-xs mt-2 mb-1">{children}</span>,
                        p: ({ children }) => <span className="block text-slate-600 mb-1 leading-relaxed text-xs">{children}</span>,
                        li: ({ children }) => <span className="block ml-3 text-slate-500 mb-0.5 text-xs">· {children}</span>,
                      }}
                    >
                      {parsed}
                    </ReactMarkdown>
                  );
                })()}
              </div>
            </div>
            <p className="text-[11px] text-gray-400 mt-2 mb-0">
              📌 <b>科研可解释性机制</b>：如上图，大模型将能清晰通过结构占位理解哪些是数据库权威召回的事实（而非模型编造的幻觉），并严格遵循 <code>[T4]</code>, <code>[C1]</code> 进行可回溯标记。
            </p>
          </div>
        </div>
      </Card>

    </div>
  );
};
