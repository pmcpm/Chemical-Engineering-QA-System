import React, { useState, useMemo, useEffect, useRef } from 'react';
import { Tabs, Table, Card, Tag, Timeline, List, Typography, Badge } from 'antd';
import { 
  NodeIndexOutlined, 
  UnorderedListOutlined, 
  ShareAltOutlined, 
  FileTextOutlined, 
  CompassOutlined,
  DoubleRightOutlined,
  FileSearchOutlined,
  RadarChartOutlined
} from '@ant-design/icons';
import { Evidence } from '../types';
import { GraphPanel } from './GraphPanel';

const { Text, Paragraph } = Typography;

// 表格 + 拖动条联动：方便用户横向浏览被遮住的列（如来源/文献摘要）
const TripleScrollTable: React.FC<{
  dataSource: any[];
  columns: any[];
  currentHighlightId: string | null;
}> = ({ dataSource, columns, currentHighlightId }) => {
  return (
    <div>
      <Table
        dataSource={dataSource}
        columns={columns}
        rowKey="id"
        pagination={false}
        size="small"
        className="chem-table"
        scroll={{ x: 'max-content' }}
        rowClassName={(record: any) =>
          record.id === currentHighlightId
            ? 'bg-red-50/30 transition-all font-semibold'
            : ''
        }
      />
    </div>
  );
};

interface EvidencePanelProps {
  evidence?: Evidence;
  activeTab: string;
  onTabChange: (key: string) => void;
  hoveredTripleId: string | null;
  hoveredCotId: string | null;
  onHoverTriple: (id: string | null) => void;
  onHoverCot: (id: string | null) => void;
  rerankModel: string;
}

export const EvidencePanel: React.FC<EvidencePanelProps> = ({
  evidence,
  activeTab,
  onTabChange,
  hoveredTripleId,
  hoveredCotId,
  onHoverTriple,
  onHoverCot,
  rerankModel
}) => {
  const [localHighlightId, setLocalHighlightId] = useState<string | null>(null);
  const cotCardRefs = useRef<Record<string, HTMLDivElement | null>>({});

  // 当外部 hoverTripleId 变了，联动更新
  const currentHighlightId = hoveredTripleId || localHighlightId;

  useEffect(() => {
    if (!hoveredCotId || activeTab !== 'cot') return;
    const target = cotCardRefs.current[hoveredCotId];
    if (!target) return;
    window.setTimeout(() => {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 80);
  }, [hoveredCotId, activeTab]);

  const graphDataWithEvidence = useMemo(() => {
    if (!evidence) return undefined;
    const baseNodes = [...(evidence.graph?.nodes || [])];
    const baseEdges = [...(evidence.graph?.edges || [])];
    const nodeByLabel = new Map(baseNodes.map(node => [node.label, node.id]));
    const nodeIds = new Set(baseNodes.map(node => node.id));
    const edgeTripleIds = new Set(baseEdges.map(edge => edge.tripleId).filter(Boolean));

    evidence.triples.forEach(triple => {
      const sourceId = nodeByLabel.get(triple.head) || triple.head;
      const targetId = nodeByLabel.get(triple.tail) || triple.tail;
      if (!nodeIds.has(sourceId)) {
        baseNodes.push({ id: sourceId, label: triple.head, type: 'entity' });
        nodeIds.add(sourceId);
      }
      if (!nodeIds.has(targetId)) {
        baseNodes.push({ id: targetId, label: triple.tail, type: 'entity' });
        nodeIds.add(targetId);
      }
      if (!edgeTripleIds.has(triple.id)) {
        baseEdges.push({
          source: sourceId,
          target: targetId,
          label: triple.relation,
          tripleId: triple.id,
        });
        edgeTripleIds.add(triple.id);
      }
    });

    return { nodes: baseNodes, edges: baseEdges };
  }, [evidence]);

  const tripleCypherText = evidence?.retrieval?.cypher?.trim();
  const graphCypherText = evidence?.graph?.cypher?.trim();
  const cypherTerms = evidence?.retrieval?.cypherTerms;
  const renderCypherTrace = (
    title: string,
    cypherText?: string,
    cypherParams?: Record<string, any>,
    compact = false
  ) => {
    if (!cypherText && !cypherTerms && !cypherParams) return null;
    const termRows = [
      ['抽词模型', cypherTerms?.model],
      ['LLM 检索词', cypherTerms?.raw],
      ['实体锚点', cypherTerms?.anchors],
      ['关系概念', cypherTerms?.concepts],
    ].filter(([, terms]) => Array.isArray(terms) && terms.length > 0) as [string, string[]][];

    return (
      <Card size="small" className="mb-3 max-w-full overflow-hidden rounded-xl border-slate-100 bg-slate-50/70 shadow-sm">
        <div className="text-xs font-bold text-slate-800 mb-2 flex items-center gap-1">
          <FileSearchOutlined className="text-slate-500" />
          {title}
        </div>
        {termRows.length > 0 && (
          <div className="space-y-1 mb-2">
            {termRows.map(([label, terms]) => (
              <div key={label} className="flex max-w-full gap-2 text-[11px] leading-relaxed">
                <span className="text-slate-400 shrink-0 w-16">{label}</span>
                <div className="flex min-w-0 max-w-full flex-wrap gap-1">
                  {terms.map(term => (
                    <Tag
                      key={`${label}-${term}`}
                      className="m-0 max-w-full whitespace-normal break-words border-slate-200 bg-white text-[10px] text-slate-600"
                      style={{ overflowWrap: 'anywhere', wordBreak: 'break-word' }}
                    >
                      {term}
                    </Tag>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
        {cypherParams && Object.keys(cypherParams).length > 0 && (
          <details className="mb-2 rounded-lg border border-slate-100 bg-white">
            <summary className="cursor-pointer select-none px-2 py-1.5 text-[11px] font-semibold text-slate-500">
              参数值
            </summary>
            <pre className="m-0 max-w-full whitespace-pre-wrap break-words rounded-lg border border-slate-100 bg-white p-2 font-mono text-[10px] text-slate-500" style={{ overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
              {JSON.stringify(cypherParams, null, 2)}
            </pre>
          </details>
        )}
        {cypherText && (
          <details className="rounded-lg border border-slate-100 bg-white">
            <summary className="cursor-pointer select-none px-2 py-1.5 text-[11px] font-semibold text-slate-500">
              Cypher
            </summary>
            <pre className={`m-0 max-w-full whitespace-pre-wrap break-words rounded-lg border border-slate-100 bg-white p-2 font-mono text-[10px] text-slate-500 ${compact ? 'max-h-24 overflow-auto' : 'max-h-40 overflow-auto'}`} style={{ overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
              {cypherText}
            </pre>
          </details>
        )}
      </Card>
    );
  };

  if (!evidence || evidence.status === 'EMPTY') {
    return (
      <div className="h-full flex flex-col items-center justify-center p-8 text-center bg-gray-50/50 border-l border-gray-100">
        <CompassOutlined className="text-gray-300 text-5xl mb-4" />
        <h3 className="text-gray-600 font-bold text-base">文献溯源面板</h3>
        <p className="text-xs text-gray-400 max-w-xs mt-1 leading-relaxed">
          此处是 RAG 事实溯源追踪器。当你在中栏提问并命中古籍、三元组、或者化工思维链时，这里将实时渲染多维链路。
        </p>
      </div>
    );
  }

  // 1. 三元组列表表格定义
  const columns = [
    {
      title: 'ID',
      dataIndex: 'id',
      key: 'id',
      width: '60px',
      render: (id: string) => (
        <span 
          className={`px-1.5 py-0.5 rounded text-xs font-mono font-bold transition-all cursor-pointer ${
            currentHighlightId === id 
              ? 'bg-red-500 text-white shadow-sm' 
              : 'bg-blue-50 text-blue-600 border border-blue-200'
          }`}
          onMouseEnter={() => {
            setLocalHighlightId(id);
            onHoverTriple(id);
          }}
          onMouseLeave={() => {
            setLocalHighlightId(null);
            onHoverTriple(null);
          }}
        >
          {id}
        </span>
      ),
    },
    {
      title: '头实体 (Subject)',
      dataIndex: 'head',
      key: 'head',
      ellipsis: true,
      render: (text: string) => <b className="text-gray-700 text-xs">{text}</b>
    },
    {
      title: '关系 (Relation)',
      dataIndex: 'relation',
      key: 'relation',
      ellipsis: true,
      render: (text: string) => <Tag color="blue" className="text-[10px] py-0 px-1 border-none bg-blue-50 text-blue-600 m-0">{text}</Tag>
    },
    {
      title: '尾实体 (Object)',
      dataIndex: 'tail',
      key: 'tail',
      ellipsis: true,
      render: (text: string) => <span className="text-gray-600 text-xs">{text}</span>
    },
    {
      title: '工况条件',
      dataIndex: 'condition',
      key: 'condition',
      ellipsis: true,
      render: (text?: string) => text ? <span className="text-gray-400 text-xs italic">{text}</span> : <span className="text-gray-300">-</span>
    },
    {
      title: 'Doi / 引用',
      dataIndex: 'source',
      key: 'source',
      width: '100px',
      render: (src?: string | any) => {
        const doi = typeof src === 'string' ? src : src?.doi || '';
        return doi ? (
          <a 
            href={`https://doi.org/${doi}`} 
            target="_blank" 
            rel="noreferrer" 
            className="text-brand-500 hover:underline font-mono text-xs"
          >
            {doi} ↗
          </a>
        ) : <span className="text-gray-300">-</span>;
      }
    }
  ];

  return (
    <div className="h-full flex flex-col bg-white border-l border-gray-100">
      {/* 头部摘要徽标 */}
      <div className="p-4 border-b border-gray-50 flex items-center justify-between bg-slate-50/50">
        <div className="flex items-center gap-2">
          <Badge status="processing" color={evidence.status === 'LOW_CONF' ? 'orange' : '#0e90eb'} />
          <FileSearchOutlined className="text-base text-slate-700" />
          <span className="text-sm font-black text-slate-800">文献溯源</span>
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto">
        <Tabs
          activeKey={activeTab}
          onChange={onTabChange}
          className="evidence-tabs evidence-tabs-icon-only"
          tabBarStyle={{ marginBottom: 0 }}
          items={[
            // Tab 1: 三元组表格
            {
              key: 'triples',
              label: (
                <span className="evidence-tab-icon-wrap" title={`三元组 (${evidence.triples.length})`}>
                  <UnorderedListOutlined className="evidence-tab-icon" />
                  <span className="evidence-tab-text">三元组</span>
                  <span className="evidence-tab-count">{evidence.triples.length}</span>
                </span>
              ),
              children: (
                <div className="p-3">
                  <TripleScrollTable
                    dataSource={evidence.triples}
                    columns={columns}
                    currentHighlightId={currentHighlightId}
                  />
                  <div className="mt-3">
                    {renderCypherTrace('LLM 辅助三元组检索 / Cypher', tripleCypherText, evidence.retrieval?.cypherParams, true)}
                  </div>
                </div>
              )
            },
            // Tab 2: 活性图谱
            {
              key: 'graph',
              label: (
                <span className="evidence-tab-icon-wrap" title="子图谱">
                  <NodeIndexOutlined className="evidence-tab-icon" />
                  <span className="evidence-tab-text">子图谱</span>
                </span>
              ),
              children: (
                <div className="p-3 h-[calc(100vh-190px)] min-h-[400px] flex flex-col">
                  <div className="flex-1 min-h-[320px]">
                    <GraphPanel 
                      graphData={graphDataWithEvidence} 
                      highlightTripleId={currentHighlightId} 
                    />
                  </div>
                  <div className="mt-3">
                    {renderCypherTrace('子图谱扩展 / Cypher', graphCypherText || tripleCypherText, evidence.graph?.cypherParams, true)}
                  </div>
                </div>
              )
            },
            // Tab 3: 思维链机制
            {
              key: 'cot',
              label: (
                <span className="evidence-tab-icon-wrap" title={`思考机理链 (${evidence.cots.length})`}>
                  <ShareAltOutlined className="evidence-tab-icon" />
                  <span className="evidence-tab-text">思维链</span>
                  <span className="evidence-tab-count">{evidence.cots.length}</span>
                </span>
              ),
              children: (
                <div className="p-4 space-y-4">
                  {evidence.cots.length === 0 ? (
                    <div className="text-center py-12 text-gray-400 text-xs">本次问题未直接召回特定的思维链，请参考三元组事实。</div>
                  ) : (
                    evidence.cots.map((cot, cIdx) => {
                      const cotRefId = cot.id || `C${cIdx + 1}`;
                      const isCotHighlighted = hoveredCotId === cotRefId || hoveredCotId === `C${cIdx + 1}`;
                      return (
                      <div
                        key={cIdx}
                        ref={(el) => {
                          cotCardRefs.current[cotRefId] = el;
                          cotCardRefs.current[`C${cIdx + 1}`] = el;
                        }}
                      >
                      <Card 
                        size="small" 
                        title={<span className="text-xs font-bold text-gray-800">思维链推导: {cot.question}</span>}
                        className={`shadow-sm rounded-xl transition-all ${
                          isCotHighlighted ? 'border-emerald-300 bg-emerald-50/30 ring-2 ring-emerald-100' : 'border-gray-100'
                        }`}
                        onMouseEnter={() => onHoverCot(cotRefId)}
                        onMouseLeave={() => onHoverCot(null)}
                      >
                        <Timeline
                          className="pt-2 ml-1"
                          items={cot.chain_of_thought.map((step) => {
                            const isStepReferenced = step.based_on?.includes(currentHighlightId || '');
                            return {
                              color: isStepReferenced ? 'red' : 'blue',
                              children: (
                                <div className={`text-xs text-gray-600 transition-all duration-300 p-2 rounded-lg ${
                                  isStepReferenced ? 'bg-red-50/60 border border-red-100' : ''
                                }`}>
                                  <div className="flex justify-between items-start gap-2 mb-1">
                                    <span className={`font-bold font-mono text-[10px] px-1.5 py-0.5 rounded-full ${
                                      isStepReferenced ? 'bg-red-100 text-red-700' : 'bg-blue-100 text-blue-700'
                                    } shrink-0 whitespace-nowrap`}>
                                      Step {step.step}
                                    </span>
                                    {step.based_on && step.based_on.length > 0 && (
                                      <div className="flex gap-1 flex-wrap justify-end min-w-0">
                                        {step.based_on.map(tid => (
                                          <span 
                                            key={tid}
                                            className={`text-[9px] font-mono font-bold px-1 py-0.2 rounded border transition-colors cursor-pointer ${
                                              currentHighlightId === tid
                                                ? 'bg-red-500 text-white border-red-500'
                                                : 'bg-slate-100 text-slate-500 border-slate-200 hover:bg-slate-200'
                                            }`}
                                            onMouseEnter={() => {
                                              setLocalHighlightId(tid);
                                              onHoverTriple(tid);
                                            }}
                                            onMouseLeave={() => {
                                              setLocalHighlightId(null);
                                              onHoverTriple(null);
                                            }}
                                          >
                                            {tid}
                                          </span>
                                        ))}
                                      </div>
                                    )}
                                  </div>
                                  <Paragraph style={{ margin: 0 }} className="text-gray-700 leading-snug">
                                    {step.thought}
                                  </Paragraph>
                                </div>
                              )
                            };
                          })}
                        />
                        <div className="bg-emerald-50/50 p-2.5 rounded-lg border border-emerald-100 mt-2">
                          <div className="text-[10px] font-bold text-emerald-800 mb-0.5">🏁 最终合论：</div>
                          <p className="text-xs text-emerald-950 m-0 leading-relaxed font-sans">{cot.final_conclusion}</p>
                        </div>
                      </Card>
                      </div>
                    )})
                  )}
                </div>
              )
            },
            // Tab 4: 学术原文
            {
              key: 'passages',
              label: (
                <span className="evidence-tab-icon-wrap" title="源文献摘要">
                  <FileTextOutlined className="evidence-tab-icon" />
                  <span className="evidence-tab-text">文献摘要</span>
                </span>
              ),
              children: (
                <div className="p-3">
                  <List
                    itemLayout="vertical"
                    size="small"
                    dataSource={evidence.passages || []}
                    renderItem={(item, idx) => {
                      const doi = typeof item.source === 'string' ? item.source : item.source?.doi || '';
                      return (
                        <List.Item key={idx} className="border-b border-gray-50 last:border-b-0 pb-3 mb-3">
                          <Card size="small" className="bg-slate-50 border-none rounded-xl shadow-sm">
                            <div className="flex justify-between items-center mb-1 bg-white px-2.5 py-1.5 rounded-lg border border-gray-100 shadow-sm">
                              <span className="text-xs font-bold text-gray-700">文献证据片段 [{idx + 1}]</span>
                              <a 
                                href={`https://doi.org/${doi}`} 
                                target="_blank" 
                                rel="noreferrer" 
                                className="text-brand-500 hover:underline font-mono text-xs font-bold"
                              >
                                {doi} ↗
                              </a>
                            </div>
                            <Paragraph style={{ margin: 0, textIndent: '0px' }} className="text-xs text-gray-600 leading-relaxed">
                              "{item.text}"
                            </Paragraph>
                          </Card>
                        </List.Item>
                      )
                    }}
                    locale={{ emptyText: <div className="text-center py-12 text-gray-400 text-xs">未获取到直接文献摘要，可依据DOI跳转查看。</div> }}
                  />
                </div>
              )
            },
            // Tab 5: 向量检索轨迹
            {
              key: 'trace',
              label: (
                <span className="evidence-tab-icon-wrap" title="检索轨迹追踪">
                  <RadarChartOutlined className="evidence-tab-icon" />
                  <span className="evidence-tab-text">召回溯源</span>
                </span>
              ),
              children: (
                <div className="p-4 space-y-4">
                  {/* 子问题改写 */}
                  <div>
                    <div className="text-xs font-bold text-gray-800 mb-2 flex items-center gap-1">
                      <FileSearchOutlined className="text-slate-500" /> API 查询多维度重拼写
                    </div>
                    <div className="space-y-1">
                      {evidence.retrieval?.rewrittenQueries.map((q, idx) => (
                        <div key={idx} className="flex gap-2 items-center bg-slate-50 p-2 rounded-lg text-xs border border-gray-100">
                          <Text type="secondary" className="font-mono text-[10px] text-brand-600 bg-brand-50 w-5 h-5 rounded-full flex items-center justify-center font-bold">
                            Q{idx + 1}
                          </Text>
                          <span className="font-sans text-gray-700">{q}</span>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* 向量粗筛 */}
                  <div>
                    <div className="text-xs font-bold text-gray-800 mb-2 flex items-center gap-1">
                      <CompassOutlined className="text-slate-500" /> Qdrant 向量检索召回列 (粗筛 Top-K)
                    </div>
                    <div className="grid grid-cols-1 gap-1.5">
                      {evidence.retrieval?.embeddingTopK.map((item, idx) => (
                        <div key={idx} className="flex justify-between items-center text-xs p-2 bg-slate-50/50 rounded-lg border border-slate-100 hover:bg-slate-50 transition-colors">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <Tag className="font-mono bg-blue-50 border-none text-blue-600 text-[9px] m-0 shrink-0">
                              K={idx + 1} {item.id}
                            </Tag>
                            <span className="text-gray-600 text-xs truncate">{item.preview}</span>
                          </div>
                          <span className="font-mono text-[10px] font-bold text-emerald-600 bg-emerald-50 px-1 py-0.2 rounded shrink-0">
                            {(item.score).toFixed(3)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Reranker 重排 */}
                  <div>
                    <div className="text-xs font-bold text-gray-800 mb-2 flex items-center gap-1">
                      <DoubleRightOutlined className="text-slate-500" /> {rerankModel || 'Reranker'} 二次序重打分 (精排 Top-N)
                    </div>
                    <div className="grid grid-cols-1 gap-1.5">
                      {evidence.retrieval?.rerankTopN.map((item, idx) => (
                        <div key={idx} className="flex justify-between items-center text-xs p-2 bg-slate-100/60 rounded-lg border border-slate-200">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <Tag className="font-mono bg-indigo-50 border-none text-indigo-600 text-[9px] m-0 shrink-0">
                              N={idx + 1} {item.id}
                            </Tag>
                            <span className="text-gray-700 text-xs truncate font-semibold">{item.preview}</span>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <span className="text-[9px] text-gray-400">重排得分:</span>
                            <span className="font-mono text-xs font-bold text-indigo-600 bg-indigo-50 px-1 py-0.2 rounded">
                              {(item.score).toFixed(3)}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )
            }
          ]}
        />
      </div>
    </div>
  );
};
