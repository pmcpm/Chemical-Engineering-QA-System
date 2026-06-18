import React, { useState, useEffect } from 'react';
import { 
  ExperimentOutlined, 
  SettingOutlined, 
  MessageOutlined, 
  PlusOutlined, 
  DeleteOutlined, 
  LeftCircleOutlined, 
  RightCircleOutlined,
  CloseOutlined
} from '@ant-design/icons';
import { Button, Layout, message, Modal, Popconfirm, Divider, Tooltip } from 'antd';
import { AppConfig, loadConfig, DEFAULT_CONFIG } from './services/api';
import { ChatSession, Message, Evidence } from './types';
import { SettingsPage } from './components/SettingsPage';
import { ChatPage } from './components/ChatPage';
import { EvidencePanel } from './components/EvidencePanel';

const { Sider, Content } = Layout;

export const App: React.FC = () => {
  const [currentMenu, setCurrentMenu] = useState<'chat' | 'settings'>('chat');
  const [config, setConfig] = useState<AppConfig>(DEFAULT_CONFIG);
  
  // 会话列表状态
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string>('');
  
  // 右侧证据追踪面板控制
  const [isEvidenceVisible, setIsEvidenceVisible] = useState(true);
  const [currentEvidence, setCurrentEvidence] = useState<Evidence | undefined>(undefined);
  const [evidenceTabKey, setEvidenceTabKey] = useState<string>('triples');
  
  // 面板三元组悬浮联动高亮 ID
  const [hoveredTripleId, setHoveredTripleId] = useState<string | null>(null);
  const [hoveredCotId, setHoveredCotId] = useState<string | null>(null);

  // 右侧面板宽度拖拽调整控制
  const [evidencePanelWidth, setEvidencePanelWidth] = useState(480);
  const [isResizing, setIsResizing] = useState(false);

  const handleMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    setIsResizing(true);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  };

  useEffect(() => {
    if (!isResizing) return;

    const handleMouseMove = (e: MouseEvent) => {
      // 因为溯源面板靠屏幕右侧，当鼠标向左移动（clientX 减小）时，面板宽度增加
      const computedWidth = window.innerWidth - e.clientX;
      if (computedWidth >= 340 && computedWidth <= 900) {
        setEvidencePanelWidth(computedWidth);
      }
    };

    const handleMouseUp = () => {
      setIsResizing(false);
      document.body.style.cursor = 'default';
      document.body.style.userSelect = 'auto';
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);

    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [isResizing]);

  // 1. 初始化，加载配置和会话
  useEffect(() => {
    const loadedConfig = loadConfig();
    setConfig(loadedConfig);

    // 默认创建一个初始学术问答会话
    const defaultSession: ChatSession = {
      id: 'session-default',
      title: '化工知识图谱 RAG 演示',
      messages: [
        {
          id: 'welcome',
          role: 'assistant',
          content: '您好！我是化学工程问答助手 🧪\n\n您可以点击下方的“试试问问：”快速发起提问。当前演示使用真实 Qdrant 向量库、思维链和原文证据进行 RAG 召回。',
          timestamp: Date.now()
        }
      ],
      createdTime: Date.now()
    };

    setSessions([defaultSession]);
    setActiveSessionId(defaultSession.id);
  }, []);

  const handleConfigChange = (newConfig: AppConfig) => {
    setConfig(newConfig);
  };

  // 2. 创建新会话
  const handleCreateSession = () => {
    const newId = `session-${Date.now()}`;
    const newSession: ChatSession = {
      id: newId,
      title: `新建会话 ${sessions.length + 1}`,
      messages: [
        {
          id: `welcome-${Date.now()}`,
          role: 'assistant',
          content: '新会话已开启。请向我提问关于 Cu2O 光热催化、CHA-ZIF 吸附、CNF 湿法纺丝或传热储热材料等化工知识图谱课题。',
          timestamp: Date.now()
        }
      ],
      createdTime: Date.now()
    };
    setSessions(prev => [newSession, ...prev]);
    setActiveSessionId(newId);
    setCurrentEvidence(undefined);
    setCurrentMenu('chat');
    message.success('已新建会话');
  };

  // 3. 删除会话
  const handleDeleteSession = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (sessions.length <= 1) {
      message.error('请至少保留一个学术研讨会话');
      return;
    }
    const filtered = sessions.filter(s => s.id !== id);
    setSessions(filtered);
    if (activeSessionId === id) {
      setActiveSessionId(filtered[0].id);
      // 恢复对应的证据面板
      const lastMsg = filtered[0].messages[filtered[0].messages.length - 1];
      setCurrentEvidence(lastMsg?.evidence);
    }
    message.info('会话已关闭');
  };

  // 4. 重置/清除所有会话
  const handleClearAllSessions = () => {
    Modal.confirm({
      title: '确认清空所有历史对话记录吗？',
      content: '这将清空所有会话中的消息、流式思考和 RAG 召回数据。',
      okText: '确认清空',
      cancelText: '取消',
      onOk: () => {
        const resetId = `session-${Date.now()}`;
        const resetSession: ChatSession = {
          id: resetId,
          title: '化工知识图谱 RAG 演示',
          messages: [
            {
              id: 'welcome-reset',
              role: 'assistant',
              content: '历史会话已被学者清空重置。随时向我提出有关化工常识性的问题。',
              timestamp: Date.now()
            }
          ],
          createdTime: Date.now()
        };
        setSessions([resetSession]);
        setActiveSessionId(resetId);
        setCurrentEvidence(undefined);
        message.success('已清空全部学术档案');
      }
    });
  };

  // 5. 消息追加
  const handleAddMessage = (msg: Message) => {
    setSessions(prev => prev.map(s => {
      if (s.id === activeSessionId) {
        // 如果是该会话第三句（第一句为用户），可以拿前一句的简写充当其 Title
        let updatedTitle = s.title;
        if (s.messages.length === 1 && msg.role === 'user') {
          updatedTitle = msg.content.length > 15 ? `${msg.content.slice(0, 14)}...` : msg.content;
        }
        return {
          ...s,
          title: updatedTitle,
          messages: [...s.messages, msg]
        };
      }
      return s;
    }));
  };

  // 6. 流式修改最后一个消息
  const handleUpdateLastMessage = (updater: (lastMsg: Message) => Message) => {
    setSessions(prev => prev.map(s => {
      if (s.id === activeSessionId) {
        const msgs = [...s.messages];
        if (msgs.length === 0) return s;
        const last = msgs[msgs.length - 1];
        msgs[msgs.length - 1] = updater(last);
        return {
          ...s,
          messages: msgs
        };
      }
      return s;
    }));
  };

  const handleUpdateMessage = (messageId: string, updater: (msg: Message) => Message) => {
    setSessions(prev => prev.map(s => {
      if (s.id === activeSessionId) {
        return {
          ...s,
          messages: s.messages.map(msg => msg.id === messageId ? updater(msg) : msg)
        };
      }
      return s;
    }));
  };

  // 寻找当下选定的会话
  const activeSession = sessions.find(s => s.id === activeSessionId) || sessions[0];

  useEffect(() => {
    // 切换会话时，自动让右侧证据面板同步为当下最后一个 AI 消息带的证据
    if (activeSession) {
      const aiMsgs = activeSession.messages.filter(m => m.role === 'assistant');
      const latestAiMsg = aiMsgs[aiMsgs.length - 1];
      if (latestAiMsg && latestAiMsg.evidence) {
        setCurrentEvidence(latestAiMsg.evidence);
      } else {
        setCurrentEvidence(undefined);
      }
    }
  }, [activeSessionId]);

  return (
    <Layout className="h-screen w-screen overflow-hidden flex flex-row">
      
      {/* 左侧栏：会话及功能切换 */}
      <Sider 
        width={260} 
        theme="light" 
        className="border-r border-gray-100 flex flex-col h-full bg-slate-900 justify-between shrink-0" 
        style={{ background: '#0b1329' }} // 深海暗色调
      >
        <div className="h-full flex flex-col justify-between">
          <div className="p-4 space-y-4">
            {/* 系统Logo */}
            <div className="flex items-center gap-3 px-1 bg-white/5 py-3.5 rounded-xl border border-white/10 shadow shadow-slate-950/20">
              <span className="text-2xl ml-3">🧪</span>
              <div>
                <div className="text-xs text-brand-300 font-bold tracking-wider font-mono">CHEMISTRY TRIPLE & COT</div>
                <div className="text-sm text-white font-black">化工 RAG 溯源问答</div>
              </div>
            </div>

            {/* 新建会话 */}
            <Button 
              type="primary" 
              icon={<PlusOutlined />} 
              onClick={handleCreateSession}
              style={{ background: '#0e90eb', borderColor: '#0e90eb' }}
              className="w-full h-10 rounded-xl font-bold flex items-center justify-center shadow shadow-brand-500/20"
            >
              新建会话
            </Button>

            {/* 功能菜单区 */}
            <div className="space-y-1">
              <div className="text-[10px] text-slate-500 font-bold uppercase tracking-widest pl-2 mb-2">主控功能</div>
              <Button 
                onClick={() => setCurrentMenu('chat')}
                style={{ 
                  color: currentMenu === 'chat' ? '#ffffff' : '#94a3b8',
                  background: currentMenu === 'chat' ? 'rgba(255,255,255,0.1)' : 'transparent',
                  border: currentMenu === 'chat' ? '1px solid rgba(255,255,255,0.15)' : 'none',
                }}
                icon={<MessageOutlined style={{ color: currentMenu === 'chat' ? '#38bdf8' : '#64748b' }} />} 
                className={`w-full justify-start h-9 rounded-lg text-left pl-3 flex items-center transition-all ${
                  currentMenu === 'chat' 
                    ? 'shadow shadow-sky-500/10' 
                    : 'hover:!text-white hover:bg-white/5'
                }`}
              >
                智能问答工作台
              </Button>
              <Button 
                onClick={() => setCurrentMenu('settings')}
                style={{ 
                  color: currentMenu === 'settings' ? '#ffffff' : '#94a3b8',
                  background: currentMenu === 'settings' ? 'rgba(255,255,255,0.1)' : 'transparent',
                  border: currentMenu === 'settings' ? '1px solid rgba(255,255,255,0.15)' : 'none',
                }}
                icon={<SettingOutlined style={{ color: currentMenu === 'settings' ? '#38bdf8' : '#64748b' }} />} 
                className={`w-full justify-start h-9 rounded-lg text-left pl-3 flex items-center transition-all ${
                  currentMenu === 'settings' 
                    ? 'shadow shadow-sky-500/10' 
                    : 'hover:!text-white hover:bg-white/5'
                }`}
              >
                算法与模型配置
              </Button>
            </div>

            <Divider style={{ margin: '14px 0', borderColor: 'rgba(255,255,255,0.08)' }} />

            {/* 会话历史列表 */}
            <div className="space-y-1">
              <div className="text-[10px] text-slate-500 font-bold uppercase tracking-widest pl-2 mb-2 flex justify-between items-center">
                <span>会话历史 ({sessions.length})</span>
                {sessions.length > 1 && (
                  <Tooltip title="清空所有记录">
                    <DeleteOutlined 
                      onClick={handleClearAllSessions}
                      className="text-slate-500 hover:text-red-400 cursor-pointer text-xs" 
                    />
                  </Tooltip>
                )}
              </div>
              
              <div className="max-h-[calc(100vh-390px)] overflow-y-auto space-y-1 scrollbar-thin pr-1">
                {sessions.map(s => {
                  const isActive = s.id === activeSessionId;
                  return (
                    <div
                      key={s.id}
                      onClick={() => {
                        setActiveSessionId(s.id);
                        setCurrentMenu('chat');
                      }}
                      className={`group relative flex items-center justify-between p-2.5 rounded-xl cursor-pointer transition-all border ${
                        isActive 
                          ? 'bg-brand-500/10 border-brand-500/30 text-white shadow shadow-brand-500/5' 
                          : 'bg-transparent border-transparent text-slate-400 hover:text-slate-200 hover:bg-white/5'
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0 pr-6 pl-1.5">
                        <ExperimentOutlined className={`text-xs shrink-0 ${isActive ? 'text-brand-400' : 'text-slate-500'}`} />
                        <span className="text-xs truncate font-medium">{s.title}</span>
                      </div>
                      {isActive && (
                        <div className="absolute right-2 flex items-center gap-1">
                          <span className="w-1.5 h-1.5 rounded-full bg-brand-400 animate-pulse" />
                          <Popconfirm
                            title="确认删除该学术会话？"
                            onConfirm={(e) => handleDeleteSession(s.id, e as any)}
                            okText="删除"
                            cancelText="取消"
                            className="text-white bg-slate-800"
                          >
                            <CloseOutlined 
                              onClick={(e) => e.stopPropagation()} 
                              className="text-[10px] text-slate-400 hover:text-red-400 p-1 rounded-md transition-colors"
                            />
                          </Popconfirm>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* 底部信息：作者卡片 */}
          <div className="p-4 border-t border-white/5 bg-slate-950/20 space-y-2">
            <div className="text-[10px] text-slate-500 font-mono tracking-wide">
              SYSTEM INFRASTRUCTURE
            </div>
            <div className="flex gap-2 items-center bg-white/5 p-2 rounded-lg border border-white/10">
              <span className="text-xs text-brand-300 font-bold bg-brand-500/20 px-1.5 py-0.5 rounded-md font-mono">Active</span>
              <div className="text-slate-300 font-mono text-[11px] truncate">
                {config.llmModel.slice(0, 18)}...
              </div>
            </div>
          </div>
        </div>
      </Sider>

      {/* 主工作区 */}
      <Layout className="flex-1 bg-white flex flex-row min-w-0 h-full overflow-hidden">
        
        {/* 中间区：智能视图或配置页 */}
        <Content className="flex-1 flex flex-col h-full min-w-0 bg-white shadow-lg relative">
          <div className="p-4 border-b border-gray-100 flex items-center justify-between bg-white z-10 shrink-0">
            <div className="flex items-center gap-2.5">
              <span className="text-lg">{currentMenu === 'chat' ? '💬' : '⚙️'}</span>
              <div>
                <div className="text-xs font-bold text-gray-400 uppercase tracking-widest leading-none">CHEM GP-WORKSPACE</div>
                <div className="text-sm font-black text-gray-800 tracking-tight mt-1">
                  {currentMenu === 'chat' ? (activeSession?.title || '') : '算法超参及三方网关配置'}
                </div>
              </div>
            </div>
            
            {/* 折叠追踪面板按钮 */}
            {currentMenu === 'chat' && currentEvidence && (
              <Button 
                onClick={() => setIsEvidenceVisible(!isEvidenceVisible)}
                icon={isEvidenceVisible ? <RightCircleOutlined /> : <LeftCircleOutlined />}
                type="primary"
                ghost
                style={{ borderColor: '#bae0fd', color: '#0e90eb' }}
                className="rounded-lg text-xs font-bold flex items-center ant-btn"
              >
                {isEvidenceVisible ? '收起溯源面板' : '展开溯源面板'}
              </Button>
            )}
          </div>

          <div className="flex-1 min-h-0 relative">
            <div className={`absolute inset-0 ${currentMenu === 'chat' ? 'block' : 'hidden'}`}>
              <ChatPage 
                config={config}
                activeSessionMessages={activeSession?.messages || []}
                onAddMessage={handleAddMessage}
                onUpdateLastMessage={handleUpdateLastMessage}
                onUpdateMessage={handleUpdateMessage}
                onSelectEvidence={(ev, tabKey) => {
                  if (ev) {
                    setCurrentEvidence(ev);
                    setEvidenceTabKey(tabKey);
                    setIsEvidenceVisible(true);
                  }
                }}
                evidenceActiveTab={evidenceTabKey}
                onSelectHighlightTriple={setHoveredTripleId}
                onSelectHighlightCot={setHoveredCotId}
              />
            </div>
            <div className={`absolute inset-0 ${currentMenu === 'settings' ? 'block' : 'hidden'}`}>
              <div className="h-full overflow-y-auto">
                <SettingsPage onConfigChange={handleConfigChange} />
              </div>
            </div>
          </div>
        </Content>

        {/* 右侧证据追踪面板 */}
        {currentMenu === 'chat' && isEvidenceVisible && currentEvidence && (
          <>
            {/* 拖拽切分手柄 */}
            <div 
              onMouseDown={handleMouseDown}
              className={`w-1.5 cursor-col-resize shrink-0 transition-all z-20 hover:bg-blue-400 ${
                isResizing ? 'bg-blue-500 shadow-[0_0_10px_rgba(59,130,246,0.5)]' : 'bg-gray-200'
              }`}
              style={{
                position: 'relative',
              }}
            />
            <Sider 
              width={evidencePanelWidth} 
              theme="light" 
              className="h-full shrink-0 border-l border-gray-100 shadow shadow-gray-200 z-10"
              style={{ 
                width: `${evidencePanelWidth}px`,
                minWidth: `${evidencePanelWidth}px`,
                maxWidth: `${evidencePanelWidth}px`
              }}
            >
              <EvidencePanel 
                evidence={currentEvidence}
                activeTab={evidenceTabKey}
                onTabChange={setEvidenceTabKey}
                hoveredTripleId={hoveredTripleId}
                hoveredCotId={hoveredCotId}
                onHoverTriple={setHoveredTripleId}
                onHoverCot={setHoveredCotId}
                rerankModel={config.rerankModel}
              />
            </Sider>
          </>
        )}
      </Layout>
    </Layout>
  );
};
export default App;
