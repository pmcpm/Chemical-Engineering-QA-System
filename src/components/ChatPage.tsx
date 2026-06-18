import React, { useState, useRef, useEffect } from 'react';
import { 
  Input, 
  Button, 
  Avatar, 
  Spin, 
  Card, 
  Tooltip, 
  Alert,
  Typography,
  message
} from 'antd';
import { 
  SendOutlined, 
  BulbOutlined, 
  RobotOutlined, 
  UserOutlined, 
  LoadingOutlined, 
  ArrowRightOutlined,
  StopOutlined,
  CopyOutlined,
  DownloadOutlined,
  ExperimentOutlined,
  ThunderboltOutlined,
  EditOutlined,
  ReloadOutlined,
  CheckOutlined,
  CloseOutlined,
  LeftOutlined,
  RightOutlined
} from '@ant-design/icons';
import { AppConfig, streamChat } from '../services/api';
import { Message, Evidence } from '../types';
import ReactMarkdown from 'react-markdown';

const { TextArea } = Input;
const { Paragraph, Title } = Typography;

interface ChatPageProps {
  config: AppConfig;
  activeSessionMessages: Message[];
  onAddMessage: (msg: Message) => void;
  onUpdateLastMessage: (updater: (lastMsg: Message) => Message) => void;
  onUpdateMessage: (messageId: string, updater: (msg: Message) => Message) => void;
  onSelectEvidence: (evidence: Evidence | undefined, tabKey: string) => void;
  onSelectHighlightTriple: (tripleId: string | null) => void;
  onSelectHighlightCot: (cotId: string | null) => void;
  evidenceActiveTab: string;
}

// 推荐科研导向 Prompt 对抗幻觉
const RECOMMEND_QUESTIONS = [
  "Cu2O-CB、Cu2O-O 和 Cu2O-C 在甲苯氧化中的催化活性顺序是什么？这种顺序和晶面组合、氧迁移率、电子空穴分离效率之间有什么关系？",
  "在太阳能热利用中，熔融盐、水、导热油、空气和液态金属作为传热或储热材料各有什么优缺点？为什么熔融盐更适合高效热传递和储热？",
  "CHA 型 ZIF 材料中，形貌如何影响堆积密度，并进一步影响体积 CO2 吸附容量？请结合 ZIF-300、ZIF-301 或 ZIF-302 说明。",
  "纳米纤维素 CNF 的表面性质如何影响凝固过程中 CNF 与凝固剂的亲和力，并进一步影响湿法纺丝中的凝固和干燥步骤？"
];

export const ChatPage: React.FC<ChatPageProps> = ({
  config,
  activeSessionMessages,
  onAddMessage,
  onUpdateLastMessage,
  onUpdateMessage,
  onSelectEvidence,
  onSelectHighlightTriple,
  onSelectHighlightCot,
  evidenceActiveTab
}) => {
  const [inputText, setInputText] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const [isThinkingExpanded, setIsThinkingExpanded] = useState<Record<string, boolean>>({});
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');
  
  const bottomRef = useRef<HTMLDivElement>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  const visibleMessages = activeSessionMessages.filter(msg => !msg.id.startsWith('welcome'));

  const getActiveVersionIndex = (msg: Message) => {
    const total = msg.versions?.length || 0;
    if (!total) return 0;
    return Math.min(Math.max(msg.activeVersion ?? 0, 0), total - 1);
  };

  const getMessageView = (msg: Message) => {
    const version = msg.versions?.[getActiveVersionIndex(msg)];
    return {
      content: version?.content ?? msg.content,
      reasoning_content: version?.reasoning_content ?? msg.reasoning_content,
      evidence: version?.evidence ?? msg.evidence,
      timestamp: version?.timestamp ?? msg.timestamp
    };
  };

  const withActiveVersion = (msg: Message, patch: Partial<Message>) => {
    const activeVersion = getActiveVersionIndex(msg);
    if (!msg.versions?.length) {
      return { ...msg, ...patch };
    }
    const versions = [...msg.versions];
    versions[activeVersion] = {
      ...versions[activeVersion],
      content: patch.content ?? versions[activeVersion].content,
      reasoning_content: patch.reasoning_content ?? versions[activeVersion].reasoning_content,
      evidence: patch.evidence ?? versions[activeVersion].evidence,
      timestamp: patch.timestamp ?? versions[activeVersion].timestamp
    };
    return {
      ...msg,
      ...patch,
      versions,
      activeVersion
    };
  };

  const setMessageVersion = (msg: Message, nextVersion: number) => {
    if (!msg.versions?.length) return msg;
    const activeVersion = Math.min(Math.max(nextVersion, 0), msg.versions.length - 1);
    const version = msg.versions[activeVersion];
    return {
      ...msg,
      activeVersion,
      content: version.content,
      reasoning_content: version.reasoning_content,
      evidence: version.evidence,
      timestamp: version.timestamp
    };
  };

  const withSpecificVersion = (msg: Message, versionIndex: number, patch: Partial<Message>) => {
    const versions = msg.versions?.length
      ? [...msg.versions]
      : [{
          content: msg.content,
          reasoning_content: msg.reasoning_content,
          evidence: msg.evidence,
          timestamp: msg.timestamp
        }];
    const targetIndex = Math.min(Math.max(versionIndex, 0), versions.length - 1);
    versions[targetIndex] = {
      ...versions[targetIndex],
      content: patch.content ?? versions[targetIndex].content,
      reasoning_content: patch.reasoning_content ?? versions[targetIndex].reasoning_content,
      evidence: patch.evidence ?? versions[targetIndex].evidence,
      timestamp: patch.timestamp ?? versions[targetIndex].timestamp
    };
    const activeVersion = msg.activeVersion ?? targetIndex;
    const active = versions[Math.min(Math.max(activeVersion, 0), versions.length - 1)];
    return {
      ...msg,
      ...patch,
      versions,
      activeVersion,
      content: active.content,
      reasoning_content: active.reasoning_content,
      evidence: active.evidence,
      timestamp: active.timestamp
    };
  };

  const sanitizeAssistantText = (text: string) =>
    text.replace(/(\[(?:C|COT_)\d+\])\s*\[DOI:[^\]]+\]/gi, '$1');

  const findPairedAssistant = (userIndex: number) => {
    for (let i = userIndex + 1; i < activeSessionMessages.length; i += 1) {
      const msg = activeSessionMessages[i];
      if (msg.role === 'assistant') return msg;
      if (msg.role === 'user') return undefined;
    }
    return undefined;
  };

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [activeSessionMessages]);

  const handleStopGeneration = () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    setIsGenerating(false);
    message.warning('⚠️ 流式解析已中止');
  };

  const handleSend = async (textToSend: string) => {
    if (!textToSend.trim() || isGenerating) return;

    setInputText('');
    setIsGenerating(true);

    const userMsgId = `user-${Date.now()}`;
    const assistantMsgId = `assistant-${Date.now()}`;
    const branchGroupId = `branch-${Date.now()}`;

    // 1. 发射用户消息
    const userMessage: Message = {
      id: userMsgId,
      role: 'user',
      content: textToSend,
      timestamp: Date.now(),
      branchGroupId,
      activeVersion: 0,
      versions: [{ content: textToSend, timestamp: Date.now() }]
    };
    onAddMessage(userMessage);

    // 2. 预备空的助手消息
    const assistantPlaceholder: Message = {
      id: assistantMsgId,
      role: 'assistant',
      content: '',
      reasoning_content: '',
      timestamp: Date.now(),
      branchGroupId,
      activeVersion: 0,
      versions: [{ content: '', reasoning_content: '', timestamp: Date.now() }]
    };
    onAddMessage(assistantPlaceholder);

    // 开启思考区自动展开
    setIsThinkingExpanded(prev => ({ ...prev, [assistantMsgId]: true }));

    // 3. 执行流式总线调度。切换到其他页面不会 abort；回到本会话后消息仍会继续更新。
    await streamChat(
      textToSend,
      visibleMessages.concat(userMessage),
      config,
      {
        onEvidence: (evidence) => {
          onUpdateMessage(assistantMsgId, last => withActiveVersion(last, { evidence }));
          onSelectEvidence(evidence, evidence.status === 'EMPTY' ? 'trace' : 'triples');
        },
        onThinking: (chunk) => {
          onUpdateMessage(assistantMsgId, last => {
            const view = getMessageView(last);
            return withActiveVersion(last, { reasoning_content: (view.reasoning_content || '') + chunk });
          });
        },
        onResponse: (chunk) => {
          onUpdateMessage(assistantMsgId, last => {
            const view = getMessageView(last);
            return withActiveVersion(last, { content: view.content + chunk });
          });
        },
        onDone: (finalText) => {
          setIsGenerating(false);
          onUpdateMessage(assistantMsgId, last => {
            const view = getMessageView(last);
            return withActiveVersion(last, { content: sanitizeAssistantText(finalText || view.content) });
          });
        },
        onError: (err) => {
          setIsGenerating(false);
          onUpdateLastMessage(last => ({
            ...last,
            content: last.content + `\n\n【学术调用错误】：${err.message || '网络通讯超时，请检查 uni-api token 或 baseUrl 设置'}`
          }));
          message.error('流式大模型应答中断，系统已降级');
        }
      }
    );
  };

  const streamBranchAnswer = async (
    userMessageId: string,
    assistantMessageId: string,
    question: string,
    versionIndex: number
  ) => {
    setIsGenerating(true);
    setIsThinkingExpanded(prev => ({ ...prev, [assistantMessageId]: true }));
    const history = visibleMessages.map(msg =>
      msg.id === userMessageId
        ? { ...msg, content: question }
        : msg
    );

    await streamChat(
      question,
      history,
      config,
      {
        onEvidence: (evidence) => {
          onUpdateMessage(assistantMessageId, last => withSpecificVersion(last, versionIndex, { evidence }));
          onSelectEvidence(evidence, evidence.status === 'EMPTY' ? 'trace' : 'triples');
        },
        onThinking: (chunk) => {
          onUpdateMessage(assistantMessageId, last => {
            const existing = last.versions?.[versionIndex]?.reasoning_content || '';
            return withSpecificVersion(last, versionIndex, { reasoning_content: existing + chunk });
          });
        },
        onResponse: (chunk) => {
          onUpdateMessage(assistantMessageId, last => {
            const existing = last.versions?.[versionIndex]?.content || '';
            return withSpecificVersion(last, versionIndex, { content: existing + chunk });
          });
        },
        onDone: (finalText) => {
          setIsGenerating(false);
          onUpdateMessage(assistantMessageId, last => {
            const existing = last.versions?.[versionIndex]?.content || '';
            return withSpecificVersion(last, versionIndex, { content: sanitizeAssistantText(finalText || existing) });
          });
        },
        onError: (err) => {
          setIsGenerating(false);
          onUpdateMessage(assistantMessageId, last => {
            const existing = last.versions?.[versionIndex]?.content || '';
            return withSpecificVersion(last, versionIndex, {
              content: `${existing}\n\n[学术调用错误]：${err.message || '后端流式错误'}`
            });
          });
          message.error('流式响应中断，已保留当前分支。');
        }
      }
    );
  };

  const resolveTripleId = (ref: string, evidence?: Evidence) => {
    const index = Number(ref.replace('T', '')) - 1;
    return evidence?.triples?.[index]?.id || ref;
  };

  const resolveCotId = (ref: string, evidence?: Evidence) => {
    const index = Number(ref.replace('COT_', '').replace('C', '')) - 1;
    return evidence?.cots?.[index]?.id || ref;
  };

  // 拦截普通文字段落中的 `[T*]` / `[C*]` / `[P*]`，转换为可联动角标
  const renderRichTextWithRefs = (text: string, evidence: Evidence | undefined) => {
    if (!text) return null;
    const parts = text.split(/(\[T\d+\]|\[C\d+\]|\[COT_\d+\]|\[P\d+\])/g);
    return parts.map((part, index) => {
      const matchTriple = part.match(/^\[(T\d+)\]$/);
      const matchCoT = part.match(/^\[(C\d+|COT_\d+)\]$/);
      const matchPassage = part.match(/^\[(P\d+)\]$/);
      
      if (matchTriple) {
        const label = matchTriple[1];
        const tripleId = resolveTripleId(label, evidence);
        const foundTriple = evidence?.triples.find(t => t.id === tripleId);

        return (
          <Tooltip 
            key={index}
            title={
              foundTriple ? (
                <div className="text-xs p-1">
                  <b className="text-sky-300">[{foundTriple.id}]</b> {foundTriple.head} ──{foundTriple.relation}──&gt; {foundTriple.tail}
                </div>
              ) : `图谱事实 ${tripleId}`
            }
            overlayInnerStyle={{ background: '#0b1329', border: '1px solid rgba(255,255,255,0.15)' }}
          >
            <span 
              onClick={() => {
                onSelectHighlightTriple(tripleId);
                onSelectEvidence(evidence, evidenceActiveTab === 'graph' ? 'graph' : 'triples');
              }}
              onMouseEnter={() => onSelectHighlightTriple(tripleId)}
              onMouseLeave={() => onSelectHighlightTriple(null)}
              className="mx-0.5 inline-flex items-center align-baseline px-1.5 py-0.5 rounded-full font-mono text-[10px] font-black bg-blue-50 text-blue-600 border border-blue-200 cursor-pointer hover:bg-red-500 hover:text-white hover:border-red-500 transition-all shadow-sm"
            >
              {label}
            </span>
          </Tooltip>
        );
      }

      if (matchCoT) {
        const cotIdStr = matchCoT[1];
        const cotId = resolveCotId(cotIdStr, evidence);
        const cotIndex = Number(cotIdStr.replace('COT_', '').replace('C', '')) - 1;
        const foundCot = evidence?.cots?.[cotIndex];
        return (
          <Tooltip key={index} title={foundCot?.question || `思维链 ${cotIdStr}`}>
            <span 
            key={index}
            onClick={() => {
              onSelectHighlightCot(cotId);
              onSelectEvidence(evidence, 'cot');
            }}
            onMouseEnter={() => onSelectHighlightCot(cotId)}
            onMouseLeave={() => undefined}
            className="mx-0.5 inline-flex items-center align-baseline px-1.5 py-0.5 rounded-md font-mono text-[10px] font-black bg-emerald-50 text-emerald-700 border border-emerald-200 cursor-pointer hover:bg-emerald-600 hover:text-white transition-all shadow-sm"
            >
              {cotIdStr}
            </span>
          </Tooltip>
        );
      }

      if (matchPassage) {
        const label = matchPassage[1];
        const pIndex = Number(label.replace('P', '')) - 1;
        const foundPassage = evidence?.passages?.[pIndex];
        const doi = typeof foundPassage?.source === 'string' ? foundPassage.source : foundPassage?.source?.doi;
        return (
          <Tooltip key={index} title={doi ? `文献片段 ${label}: ${doi}` : `文献片段 ${label}`}>
            <span
              onClick={() => onSelectEvidence(evidence, 'passages')}
              className="mx-0.5 inline-flex items-center align-baseline px-1.5 py-0.5 rounded-md font-mono text-[10px] font-black bg-amber-50 text-amber-700 border border-amber-200 cursor-pointer hover:bg-amber-600 hover:text-white transition-all shadow-sm"
            >
              {label}
            </span>
          </Tooltip>
        );
      }

      return part;
    });
  };

  const renderMessageContent = (msg: Message) => {
    const view = getMessageView(msg);
    const text = sanitizeAssistantText(view.content || '');
    const evidence = view.evidence;
    if (!text) {
      if (isGenerating && msg.role === 'assistant') {
        return (
          <div className="flex items-center gap-2 text-slate-400 text-xs italic">
            <Spin indicator={<LoadingOutlined style={{ fontSize: 14 }} spin />} />
            RAG 双库联动中，大模型正在撰写机理解答...
          </div>
        );
      }
      return null;
    }

    return (
      <div className="prose prose-sm font-sans max-w-none text-slate-800 text-sm leading-relaxed space-y-1 mt-1 text-justify">
        <ReactMarkdown
          components={{
            // 覆写段落元素，以便把行内的 [T1] 类引用拦截转换为交互式按钮
            p: ({ children }) => {
              return (
                <p className="mb-2 leading-relaxed text-slate-700 text-[13.5px]">
                  {React.Children.map(children, child => {
                    if (typeof child === 'string') {
                      return renderRichTextWithRefs(child, evidence);
                    }
                    return child;
                  })}
                </p>
              );
            },
            // 同理覆写列表子项元素
            li: ({ children }) => {
              return (
                <li className="text-[13px] text-slate-600 mb-1 leading-relaxed">
                  {React.Children.map(children, child => {
                    if (typeof child === 'string') {
                      return renderRichTextWithRefs(child, evidence);
                    }
                    return child;
                  })}
                </li>
              );
            },
            h1: ({ children }) => (
              <h1 className="text-base font-black text-slate-800 mt-4 mb-2 border-b border-gray-100 pb-1">
                {React.Children.map(children, child => typeof child === 'string' ? renderRichTextWithRefs(child, evidence) : child)}
              </h1>
            ),
            h2: ({ children }) => (
              <h2 className="text-sm font-extrabold text-slate-800 mt-3 mb-1.5">
                {React.Children.map(children, child => typeof child === 'string' ? renderRichTextWithRefs(child, evidence) : child)}
              </h2>
            ),
            h3: ({ children }) => (
              <h3 className="text-xs font-bold text-slate-700 mt-2 mb-1">
                {React.Children.map(children, child => typeof child === 'string' ? renderRichTextWithRefs(child, evidence) : child)}
              </h3>
            ),
            strong: ({ children }) => (
              <strong className="font-bold text-slate-900">
                {React.Children.map(children, child => typeof child === 'string' ? renderRichTextWithRefs(child, evidence) : child)}
              </strong>
            ),
            em: ({ children }) => <em className="italic text-slate-700">{children}</em>,
            hr: () => <hr className="my-6 border-0 border-t border-slate-100" />,
            code: ({ children }) => <code className="px-1 py-0.5 mx-0.5 rounded bg-slate-100 text-rose-600 text-[12px] font-mono">{children}</code>,
            // 覆写超链接，支持 DOI 文献一键精准跳转溯源
            a: ({ href, children }) => {
              const childText = React.Children.toArray(children).map(c => typeof c === 'string' ? c : '').join('').trim();
              const displayText = childText || href || 'DOI';
              const isDoi = href?.includes('doi') || href?.includes('DOI') || childText.includes('DOI');
              if (isDoi) {
                return (
                  <span
                    onClick={() => {
                      onSelectEvidence(evidence, 'passages');
                      message.info(`📄 已跳转、定位并锁定对应的 RAG 文献片段: ${displayText}`);
                    }}
                    className="inline-flex items-center gap-0.5 mx-0.5 px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200 text-[10px] font-mono font-black cursor-pointer hover:bg-amber-600 hover:text-white transition-all shadow-xs"
                  >
                    {displayText}
                  </span>
                );
              }
              return <a href={href} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline">{children}</a>;
            }
          }}
        >
          {text}
        </ReactMarkdown>
      </div>
    );
  };

  const handleCopyMessage = (text: string) => {
    navigator.clipboard.writeText(text);
    message.success('已复制到剪贴板，可粘贴至实验记录');
  };

  const addBranchVersion = async (userMsg: Message, userIndex: number, nextQuestion: string) => {
    const assistantMsg = findPairedAssistant(userIndex);
    if (!assistantMsg) {
      message.warning('未找到可关联的回答气泡。');
      return;
    }

    const userVersions = userMsg.versions?.length
      ? [...userMsg.versions]
      : [{ content: userMsg.content, timestamp: userMsg.timestamp }];
    const assistantVersions = assistantMsg.versions?.length
      ? [...assistantMsg.versions]
      : [{
          content: assistantMsg.content,
          reasoning_content: assistantMsg.reasoning_content,
          evidence: assistantMsg.evidence,
          timestamp: assistantMsg.timestamp
        }];
    const nextIndex = userVersions.length;
    const now = Date.now();

    userVersions.push({ content: nextQuestion, timestamp: now });
    assistantVersions.push({ content: '', reasoning_content: '', timestamp: now });

    onUpdateMessage(userMsg.id, msg => ({
      ...msg,
      versions: userVersions,
      activeVersion: nextIndex,
      content: nextQuestion,
      timestamp: now
    }));
    onUpdateMessage(assistantMsg.id, msg => ({
      ...msg,
      versions: assistantVersions,
      activeVersion: nextIndex,
      content: '',
      reasoning_content: '',
      evidence: undefined,
      timestamp: now
    }));

    await streamBranchAnswer(userMsg.id, assistantMsg.id, nextQuestion, nextIndex);
  };

  const findPreviousUserQuestion = (assistantIndex: number) => {
    for (let i = assistantIndex - 1; i >= 0; i -= 1) {
      const msg = activeSessionMessages[i];
      if (msg?.role === 'user') return getMessageView(msg).content;
    }
    return '';
  };

  const handleEditAsBranch = (text: string) => {
    setInputText(text);
    message.info('已载入输入框。修改后发送会保留原问答，并生成新的分支回答。');
  };

  const handleRetryAsBranch = (assistantIndex: number) => {
    const question = findPreviousUserQuestion(assistantIndex);
    if (!question) {
      message.warning('未找到可重试的上游问题');
      return;
    }
    message.info('正在基于原问题生成新的分支回答，原回答会保留。');
    handleSend(question);
  };
  void handleRetryAsBranch;

  const handleStartInlineEdit = (msg: Message) => {
    setEditingMessageId(msg.id);
    setEditingText(getMessageView(msg).content);
  };

  const handleCancelInlineEdit = () => {
    setEditingMessageId(null);
    setEditingText('');
  };

  const handleSaveInlineEditBranch = async (msg: Message, msgIndex: number) => {
    const nextQuestion = editingText.trim();
    if (!nextQuestion) return;
    setEditingMessageId(null);
    setEditingText('');
    await addBranchVersion(msg, msgIndex, nextQuestion);
  };

  const handleRetryUserBranch = async (msg: Message, msgIndex: number) => {
    await addBranchVersion(msg, msgIndex, getMessageView(msg).content);
  };

  const findPairedUser = (assistantIndex: number) => {
    for (let i = assistantIndex - 1; i >= 0; i -= 1) {
      const msg = activeSessionMessages[i];
      if (msg.role === 'user') return msg;
      if (msg.role === 'assistant') return undefined;
    }
    return undefined;
  };

  const switchBranchVersion = (msg: Message, msgIndex: number, nextVersion: number) => {
    onUpdateMessage(msg.id, item => setMessageVersion(item, nextVersion));
    const paired = msg.role === 'user' ? findPairedAssistant(msgIndex) : findPairedUser(msgIndex);
    if (paired?.versions?.[nextVersion]) {
      onUpdateMessage(paired.id, item => setMessageVersion(item, nextVersion));
    }
    const evidence =
      msg.role === 'assistant'
        ? msg.versions?.[nextVersion]?.evidence
        : paired?.versions?.[nextVersion]?.evidence;
    if (evidence) {
      onSelectEvidence(evidence, evidence.status === 'EMPTY' ? 'trace' : 'triples');
    }
  };

  const renderVersionSwitcher = (msg: Message, msgIndex: number) => {
    const total = msg.versions?.length || 0;
    if (total <= 1) return null;
    const active = getActiveVersionIndex(msg);
    return (
      <div className="mt-1 flex items-center gap-1 text-[10px] text-slate-400 font-mono">
        <Button
          size="small"
          type="text"
          icon={<LeftOutlined />}
          className="h-5 w-5 p-0 text-slate-400"
          disabled={active <= 0 || isGenerating}
          onClick={() => switchBranchVersion(msg, msgIndex, active - 1)}
        />
        <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-500">{active + 1}/{total}</span>
        <Button
          size="small"
          type="text"
          icon={<RightOutlined />}
          className="h-5 w-5 p-0 text-slate-400"
          disabled={active >= total - 1 || isGenerating}
          onClick={() => switchBranchVersion(msg, msgIndex, active + 1)}
        />
      </div>
    );
  };

  const generateMarkdownReport = (msg: Message) => {
    const view = getMessageView(msg);
    if (!view.evidence) return;
    
    let md = `# 化工知识图谱智能问答报告\n\n`;
    md += `## 1. 原始问题\n${activeSessionMessages.find(m => m.id.replace('user-', 'assistant-') === msg.id)?.content || '未知提问'}\n\n`;
    md += `## 2. 思考机理\n\`\`\`\n${view.reasoning_content || '未记录推理'}\n\`\`\`\n\n`;
    md += `## 3. 专业答复\n${view.content}\n\n`;
    md += `## 4. 知识图谱事实溯源证据\n`;
    
    view.evidence.triples.forEach(t => {
      md += `- **[${t.id}]** ${t.head} —(${t.relation})—> ${t.tail} (条件: ${t.condition || '无'}) | DOI: ${typeof t.source === 'string' ? t.source : t.source?.doi || 'NA'}\n`;
    });
    
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `ChemGPT_QA_Report_${msg.id}.md`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    message.success('📝 学术问答 Markdown 报表导出成功！');
  };

  return (
    <div className="h-full flex flex-col bg-white">
      {/* 问答流主体 */}
      <div className="flex-1 overflow-y-auto px-6 py-4 space-y-6">
        {visibleMessages.length === 0 ? (
          <div className="max-w-2xl mx-auto py-12 space-y-8">
            <div className="text-center space-y-3">
              <div className="inline-flex items-center justify-center w-16 h-16 rounded-3xl bg-brand-50 border border-brand-100 shadow-sm">
                <ExperimentOutlined className="text-3xl text-brand-600 animate-pulse" />
              </div>
              <Title level={2} style={{ margin: '14px 0 0 0', fontWeight: 800 }} className="text-gray-800">
                化学工程问答系统
              </Title>
              <Paragraph type="secondary" style={{ fontSize: '14px' }}>
                基于通识语料与思维链（CoT）推理，提供原文、子图溯源及可点击的角标关联功能。
              </Paragraph>
            </div>

            <div className="space-y-4">
              <div className="text-xs font-bold text-gray-400 uppercase tracking-widest flex items-center gap-1">
                <BulbOutlined className="text-amber-500" /> 试试问问：
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {RECOMMEND_QUESTIONS.map((q, idx) => (
                  <Card 
                    key={idx} 
                    hoverable
                    size="small"
                    onClick={() => handleSend(q)}
                    className="border-gray-100 hover:border-brand-200 bg-slate-50/50 hover:bg-brand-50/20 transition-all text-left group rounded-xl"
                  >
                    <div className="flex justify-between items-start gap-2 h-full">
                      <span className="text-xs text-gray-700 font-medium leading-relaxed group-hover:text-brand-600 transition-colors">
                        {q}
                      </span>
                      <ArrowRightOutlined className="text-gray-300 group-hover:text-brand-500 transition-colors text-[10px] mt-1 shrink-0" />
                    </div>
                  </Card>
                ))}
              </div>
            </div>

            <Alert 
              message={<span className="font-semibold text-xs text-brand-900">当前演示基线信息</span>}
              description={
                <div className="text-[11px] text-brand-800 space-y-0.5 mt-0.5">
                  <p>• LLM 选用: <code className="font-mono bg-blue-100/60 p-0.5 rounded text-[10px]">{config.llmModel}</code>，优先展示自主对齐思考过程。</p>
                  <p>• RAG 混合检索：Qdrant 物理召回 (Top-{config.topK}) + Qwen-Rerank 重排 (Top-{config.topN})。</p>
                </div>
              }
              type="info"
              className="rounded-xl border-blue-100 bg-brand-50/50"
              showIcon
            />
          </div>
        ) : (
          <div className="max-w-3xl mx-auto space-y-6">
            {visibleMessages.map((msg) => {
              const msgIndex = activeSessionMessages.findIndex(item => item.id === msg.id);
              const view = getMessageView(msg);
              if (msg.role === 'user') {
                return (
                  <div key={msg.id} className="flex justify-end items-start gap-3">
                    <div className="flex flex-col items-end max-w-[85%]">
                      {editingMessageId === msg.id ? (
                        <div className="w-[min(560px,80vw)] bg-brand-50 border border-brand-200 p-2 rounded-2xl rounded-tr-none shadow-sm">
                          <TextArea
                            value={editingText}
                            onChange={e => setEditingText(e.target.value)}
                            autoSize={{ minRows: 2, maxRows: 8 }}
                            className="text-sm rounded-xl"
                          />
                          <div className="mt-2 flex justify-end gap-1">
                            <Button size="small" icon={<CloseOutlined />} onClick={handleCancelInlineEdit}>
                              取消
                            </Button>
                            <Button
                              size="small"
                              type="primary"
                              icon={<CheckOutlined />}
                              onClick={() => handleSaveInlineEditBranch(msg, msgIndex)}
                            >
                              保存
                            </Button>
                          </div>
                        </div>
                      ) : (
                        <div className="bg-brand-600 text-white px-4 py-3 rounded-2xl rounded-tr-none shadow-sm text-sm whitespace-pre-wrap">
                          {view.content}
                        </div>
                      )}
                      <span className="text-[10px] text-gray-400 mt-1 font-mono">
                        {new Date(view.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      </span>
                      {renderVersionSwitcher(msg, msgIndex)}
                      {!isGenerating && (
                        <div className="mt-1 flex items-center gap-1">
                          <Button
                            size="small"
                            type="text"
                            icon={<ReloadOutlined />}
                            className="h-6 px-1.5 text-[10px] text-slate-400 hover:text-brand-600"
                            onClick={() => handleRetryUserBranch(msg, msgIndex)}
                          >
                            重试
                          </Button>
                          <Button
                            size="small"
                            type="text"
                            icon={<EditOutlined />}
                            className="h-6 px-1.5 text-[10px] text-slate-400 hover:text-brand-600"
                            onClick={() => handleStartInlineEdit(msg)}
                          >
                            编辑
                          </Button>
                        </div>
                      )}
                      {!isGenerating && (
                        <Button
                          size="small"
                          type="text"
                          icon={<EditOutlined />}
                          style={{ display: 'none' }}
                          className="mt-1 text-[10px] text-slate-400 hover:text-brand-600"
                          onClick={() => handleEditAsBranch(msg.content)}
                        >
                          编辑为新分支
                        </Button>
                      )}
                    </div>
                    <Avatar size="small" icon={<UserOutlined />} className="bg-brand-500 shrink-0 shadow-sm" />
                  </div>
                );
              }

              // 助手回复
              const hasEvidence = view.evidence && view.evidence.status !== 'EMPTY';
              const isLowConf = view.evidence?.status === 'LOW_CONF';
              const isEmpty = view.evidence?.status === 'EMPTY';
              const pairedUser = findPairedUser(msgIndex);
              const pairedUserIndex = pairedUser ? activeSessionMessages.findIndex(item => item.id === pairedUser.id) : -1;

              return (
                <div key={msg.id} className="flex justify-start items-start gap-4">
                  <Avatar 
                    size="small" 
                    icon={isGenerating && !view.content ? <Spin size="small" /> : <RobotOutlined />} 
                    className="bg-slate-700 text-white shrink-0 shadow mt-1" 
                  />
                  <div className="flex-1 max-w-[88%] space-y-3">
                    {/* 思维推理折叠折角 */}
                    {view.reasoning_content && (
                      <div className="border border-slate-100 bg-slate-50/50 rounded-xl overflow-hidden shadow-sm">
                        <div 
                          className="flex justify-between items-center px-3.5 py-2 cursor-pointer bg-slate-50 hover:bg-slate-100 transition-colors"
                          onClick={() => {
                            setIsThinkingExpanded(prev => ({
                              ...prev,
                              [msg.id]: !prev[msg.id]
                            }));
                          }}
                        >
                          <span className="text-[11px] font-bold text-slate-500 flex items-center gap-1.5 font-mono">
                            <ThunderboltOutlined className="text-amber-500 pulsing-dot" /> 
                            {isGenerating && !view.content ? 'DEEPSEEK 深度思考进行中...' : '已完成深度机理解算推理'}
                          </span>
                          <span className="text-[10px] text-slate-400">
                            {isThinkingExpanded[msg.id] ? '收起 ▴' : '展开 ▾'}
                          </span>
                        </div>
                        {isThinkingExpanded[msg.id] && (
                          <div className="px-3.5 pb-3 pt-2 text-xs text-slate-500 border-t border-slate-100 leading-relaxed border-dashed text-justify prose prose-sm max-w-none prose-p:text-slate-500 prose-p:text-xs prose-p:my-1.5 prose-headings:text-slate-600 prose-headings:font-bold prose-strong:text-slate-700 prose-code:text-rose-500 prose-code:bg-rose-50/40 prose-code:px-1 prose-code:rounded prose-code:before:content-none prose-code:after:content-none prose-li:text-xs prose-li:my-0.5">
                            <ReactMarkdown>{view.reasoning_content}</ReactMarkdown>
                          </div>
                        )}
                      </div>
                    )}

                    {/* RAG 判定层顶部浮条 */}
                    {isEmpty && (
                      <Alert 
                        message={<span className="font-bold text-xs text-amber-900">未召回 RAG 化工常识</span>}
                        description={<span className="text-[10px] text-amber-800">数据库当前检索覆盖不全。由核心通用 LLM 独立推演，内容未经真实图谱对齐，请注意幻觉。</span>}
                        type="warning" 
                        showIcon 
                        className="rounded-xl p-2.5 pb-2 border-amber-100 bg-amber-50/30"
                      />
                    )}

                    {isLowConf && (
                      <Alert 
                        message={<span className="font-bold text-xs text-amber-900">图谱召回置信度较低 ({(view.evidence?.maxScore ? (view.evidence.maxScore * 100).toFixed(0) : '25')}%)</span>}
                        description={<span className="text-[10px] text-amber-800">命中的实体亲和度较低。已附召回关联供参考，回答融合了通用大模型经验。</span>}
                        type="info" 
                        showIcon 
                        className="rounded-xl p-2.5 pb-2 border-orange-100 bg-orange-50/20"
                      />
                    )}

                    {/* 正文气泡 */}
                    <div className="bg-slate-50/40 border border-slate-100 rounded-2xl rounded-tl-none p-4 shadow-sm relative group/bubble">
                      {renderMessageContent(msg)}

                      {/* 辅助按钮层 */}
                      {!isGenerating && view.content && (
                        <div className="flex gap-2 justify-end mt-3 pt-2.5 border-t border-dashed border-gray-100 opacity-0 group-hover/bubble:opacity-100 transition-opacity">
                          <Button 
                            size="small" 
                            type="text" 
                            icon={<CopyOutlined />} 
                            className="text-xs text-slate-400 hover:text-brand-500"
                            onClick={() => handleCopyMessage(view.content)}
                          >
                            复制
                          </Button>
                          {hasEvidence && (
                            <Button 
                              size="small" 
                              type="text" 
                              icon={<DownloadOutlined />} 
                              className="text-xs text-slate-400 hover:text-brand-500"
                              onClick={() => generateMarkdownReport(msg)}
                            >
                              导出学术报告
                            </Button>
                          )}
                          {!isGenerating && view.content && (
                            <Button
                              size="small"
                              type="text"
                              icon={<ReloadOutlined />}
                              className="text-xs text-slate-400 hover:text-brand-500"
                              onClick={() => pairedUser && pairedUserIndex >= 0 && handleRetryUserBranch(pairedUser, pairedUserIndex)}
                            >
                              重试为新分支
                            </Button>
                          )}
                        </div>
                      )}
                    </div>

                    {/* 底部署名 */}
                    <div className="flex justify-between items-center px-1">
                      <span className="text-[10px] text-gray-400 font-mono">
                        {new Date(view.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      </span>
                      {renderVersionSwitcher(msg, msgIndex)}
                      {hasEvidence && !isGenerating && view.content && (
                        <span 
                          onClick={() => onSelectEvidence(view.evidence, 'triples')}
                          className="text-[10px] text-brand-600 hover:text-brand-700 cursor-pointer font-bold select-none border-b border-dashed border-brand-300"
                        >
                          🔍 溯源引回 {view.evidence?.triples.length} 个三元组 / {view.evidence?.cots.length} 条思维链
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      {/* 底部输入框 */}
      <div className="p-4 border-t border-gray-100 bg-white shadow-lg relative">
        <div className="max-w-3xl mx-auto flex items-end gap-3">
          <div className="flex-1 relative bg-slate-50 border border-gray-200/80 focus-within:border-brand-500 focus-within:bg-white rounded-2xl px-4 py-2.5 transition-all shadow-inner">
            <TextArea
              autoSize={{ minRows: 1.2, maxRows: 6 }}
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  handleSend(inputText);
                }
              }}
              placeholder={`输入化工学术问题... (Shift+Enter换行)`}
              className="border-none bg-transparent shadow-none hover:bg-transparent focus:bg-transparent text-slate-800 text-sm p-0 resize-none outline-none focus:outline-none w-full !shadow-none"
              style={{ boxShadow: 'none', border: 'none', minHeight: '28px', background: 'transparent' }}
              maxLength={1500}
              disabled={isGenerating}
            />
            {inputText.length > 200 && (
              <span className="absolute bottom-2 right-3 text-[10px] text-slate-400 font-mono">
                {inputText.length}/1500
              </span>
            )}
          </div>
          {isGenerating ? (
            <Button
              type="primary"
              danger
              shape="circle"
              size="large"
              icon={<StopOutlined />}
              onClick={handleStopGeneration}
              style={{ height: '42px', width: '42px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
              className="shrink-0 shadow shadow-red-200 ant-btn"
            />
          ) : (
            <Button
              type="primary"
              shape="circle"
              size="large"
              icon={<SendOutlined />}
              onClick={() => handleSend(inputText)}
              disabled={!inputText.trim()}
              style={{ 
                height: '42px', 
                width: '42px', 
                display: 'flex', 
                alignItems: 'center', 
                justifyContent: 'center', 
                background: inputText.trim() ? '#0e90eb' : '#e4e4e7',
                color: inputText.trim() ? '#ffffff' : '#a1a1aa',
                boxShadow: inputText.trim() ? '0 4px 12px rgba(14, 144, 235, 0.25)' : 'none',
              }}
              className="hover:bg-brand-700 shrink-0 border-none ant-btn transition-transform active:scale-95 flex items-center justify-center"
            />
          )}
        </div>
      </div>
    </div>
  );
};
