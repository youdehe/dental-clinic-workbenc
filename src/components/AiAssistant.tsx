import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  AlertCircle, ArrowRight, Bot, CalendarPlus, Check, ChevronRight, LoaderCircle,
  Plus, Send, ShieldCheck, Sparkles, Trash2, UserRoundPlus, X,
} from 'lucide-react';
import { useSession } from '@/services/session';
import {
  listAiChatMessages, newAiMessage, prepareAiConfirmation, saveAiChatMessages,
  type AiConfirmation,
} from '@/services/aiAssistantService';
import { isWriteConfirmationAction, runAiAssistantRequest } from '@/services/aiAssistantOrchestrator';
import type { AiChatMessage } from '@/domain/aiAssistant';

const SUGGESTIONS = [
  { label: '分析今日经营与待办', prompt: '请分析今日工作台的关键数据、异常和优先待办。' },
  { label: '近 7 天经营情况', prompt: '请分析近 7 天的就诊、病历、随访和收费情况。' },
  { label: '查找患者', prompt: '帮我查找患者：请输入姓名、病历号或手机号。' },
  { label: '新建随访', prompt: '帮我为一位患者新建随访计划，先询问必要信息。' },
  { label: '调整首页卡片', prompt: '请帮我隐藏不需要的首页统计卡片，先告诉我可以调整哪些。' },
];

function actionLabel(message: AiChatMessage): string {
  switch (message.action?.type) {
    case 'preparePatient': return '患者建档草稿';
    case 'prepareAppointment': return '预约草稿';
    case 'prepareFollowUp': return '随访草稿';
    case 'updatePreferences': return '个人偏好变更';
    case 'draftChangeProposal': return '功能修改方案';
    case 'analyze': return '本机汇总分析';
    default: return '';
  }
}

export function AiAssistant() {
  const location = useLocation();
  const navigate = useNavigate();
  const { currentUser, can } = useSession();
  const isAdmin = can('action.aiAdmin');
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<AiChatMessage[]>([]);
  const [hydrated, setHydrated] = useState(false);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [includePatient, setIncludePatient] = useState(false);
  const [confirmations, setConfirmations] = useState<Record<string, AiConfirmation>>({});
  const [preparingId, setPreparingId] = useState<string>();
  const [executingId, setExecutingId] = useState<string>();
  const [clearArmed, setClearArmed] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const currentPatientId = location.pathname.match(/^\/patients\/([^/]+)/)?.[1];

  useEffect(() => {
    if (!currentUser) return;
    let active = true;
    setHydrated(false);
    void listAiChatMessages(currentUser.id).then((saved) => {
      if (active) { setMessages(saved); setHydrated(true); }
    });
    return () => { active = false; };
  }, [currentUser?.id]);

  useEffect(() => {
    if (hydrated && currentUser) void saveAiChatMessages(currentUser.id, messages);
  }, [messages, hydrated, currentUser?.id]);

  useEffect(() => {
    setIncludePatient(false);
  }, [currentPatientId]);

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => inputRef.current?.focus(), 120);
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => { window.clearTimeout(timer); window.removeEventListener('keydown', onKey); };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages, busy, open]);

  if (!currentUser) return null;

  const updateMessage = (id: string, patch: Partial<AiChatMessage>) => {
    setMessages((previous) => previous.map((m) => m.id === id ? { ...m, ...patch } : m));
  };

  const prepareConfirmation = async (message: AiChatMessage) => {
    if (!message.action || !isWriteConfirmationAction(message.action)) return;
    setPreparingId(message.id);
    setError('');
    try {
      const confirmation = await prepareAiConfirmation(currentUser.id, message.action);
      if (confirmation) setConfirmations((previous) => ({ ...previous, [message.id]: confirmation }));
    } catch (reason) {
      updateMessage(message.id, { status: 'failed' });
      setError(reason instanceof Error ? reason.message : '无法生成确认单');
    } finally { setPreparingId(undefined); }
  };

  const send = async (preset?: string) => {
    const question = (preset ?? input).trim();
    if (!question || busy) return;
    if (question.includes('请输入姓名') || question.includes('先询问必要信息') || question.includes('先告诉我可以调整哪些')) {
      setInput(question);
      inputRef.current?.focus();
      return;
    }
    const userMessage = { ...newAiMessage('user', question), ...(includePatient && currentPatientId ? { patientContextId: currentPatientId } : {}) };
    const history = messages;
    setMessages((previous) => [...previous, userMessage]);
    setInput('');
    setBusy(true);
    setError('');
    try {
      const result = await runAiAssistantRequest({
        actorId: currentUser.id,
        pathname: location.pathname,
        currentPatientId,
        includePatientContext: includePatient && !!currentPatientId,
        history,
      }, question);
      setMessages((previous) => [...previous, result.message]);
      if (result.navigation) navigate(result.navigation);
      if (result.message.action && isWriteConfirmationAction(result.message.action)) {
        await prepareConfirmation(result.message);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'AI 请求失败，请稍后重试。');
    } finally { setBusy(false); }
  };

  const execute = async (message: AiChatMessage) => {
    const confirmation = confirmations[message.id];
    if (!confirmation) return;
    setExecutingId(message.id);
    setError('');
    try {
      const result = await confirmation.execute();
      updateMessage(message.id, { status: 'executed', resultTitle: result.resultTitle });
      setConfirmations((previous) => {
        const next = { ...previous };
        delete next[message.id];
        return next;
      });
      if (result.navigateTo) navigate(result.navigateTo);
    } catch (reason) {
      updateMessage(message.id, { status: 'failed' });
      setError(reason instanceof Error ? reason.message : '执行失败，业务数据未确认写入。');
    } finally { setExecutingId(undefined); }
  };

  const cancel = (message: AiChatMessage) => {
    updateMessage(message.id, { status: 'cancelled' });
    setConfirmations((previous) => {
      const next = { ...previous };
      delete next[message.id];
      return next;
    });
  };

  const clearConversation = () => {
    if (!clearArmed) { setClearArmed(true); return; }
    setMessages([]);
    setConfirmations({});
    setClearArmed(false);
    setError('');
  };

  return <>
    <button type="button" className={`topbar-text-action topbar-ai-assistant ${open ? 'is-active' : ''}`} aria-label="打开 AI 工作台助手" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
      <Sparkles size={20} /><span>AI 助手</span>
    </button>
    {open && createPortal(<aside className="ai-assistant-panel" aria-label="AI 工作台助手">
      <header className="ai-assistant-head">
        <span className="ai-assistant-icon"><Bot size={20} /></span>
        <div><strong>AI 工作台助手</strong><span>分析 · 查找 · 调用 · 个性化</span></div>
        <button type="button" className="ai-assistant-icon-btn" onClick={() => setOpen(false)} aria-label="关闭 AI 助手"><X size={17} /></button>
      </header>

      <div className="ai-assistant-privacy">
        <ShieldCheck size={13} />
        <span>对话与汇总指标会发送至已配置的 AI 服务；写入必须确认。</span>
        <button type="button" onClick={() => { setOpen(false); navigate('/ai-theme'); }}>个人偏好</button>
        {isAdmin && <button type="button" onClick={() => { setOpen(false); navigate('/ai-theme'); }}>模型设置</button>}
      </div>

      {currentPatientId && <label className="ai-patient-context">
        <input type="checkbox" checked={includePatient} onChange={(event) => setIncludePatient(event.target.checked)} />
        <span>允许使用当前患者的匿名记录引用、年龄、过敏史及就诊/随访/欠费计数；不发送姓名、联系方式或病历正文。</span>
      </label>}

      <div className="ai-assistant-messages" ref={scrollRef}>
        {messages.length === 0 && <div className="ai-assistant-welcome">
          <span className="ai-welcome-mark"><Sparkles size={25} /></span>
          <h2>今天需要先处理什么？</h2>
          <p>我可以基于本机数据解读经营情况，帮你查找患者、打开功能，或起草预约、随访和档案。对话及汇总指标会发送至管理员配置的 AI 服务。</p>
          <div className="ai-suggestion-list">
            {SUGGESTIONS.map((suggestion) => <button key={suggestion.label} type="button" onClick={() => void send(suggestion.prompt)}>
              <span>{suggestion.label}</span><ChevronRight size={14} />
            </button>)}
          </div>
          <small>AI 内容仅供参考，不会替代医生诊断；不会直接收费、退款、改价或签署病历。</small>
        </div>}

        {messages.map((message) => <div key={message.id} className={`ai-message ai-message-${message.role}`}>
          {message.role === 'user' && <div className="ai-message-bubble">{message.content}</div>}
          {message.role === 'assistant' && <div className="ai-message-bubble">
            {message.action && <span className={`ai-action-chip${message.status === 'executed' ? ' is-done' : ''}`}>
              {message.status === 'executed' ? <Check size={12} /> : message.action.type === 'preparePatient' ? <UserRoundPlus size={12} /> : message.action.type === 'prepareAppointment' ? <CalendarPlus size={12} /> : <Sparkles size={12} />}
              {actionLabel(message)}
            </span>}
            <div className="ai-message-text">{message.content}</div>
            {message.status === 'executed' && message.resultTitle && <div className="ai-result-success"><Check size={14} />{message.resultTitle}</div>}
            {message.status === 'cancelled' && <div className="ai-result-muted">已取消，未写入业务数据。</div>}
            {message.status === 'failed' && <div className="ai-result-error"><AlertCircle size={14} />本次未完成，请根据上方提示核对后重试。</div>}

            {isWriteConfirmationAction(message.action) && message.status !== 'executed' && message.status !== 'cancelled' && <div className="ai-confirmation-card">
              {!confirmations[message.id] && <div className="ai-confirmation-loading">
                {preparingId === message.id ? <><LoaderCircle size={14} className="spin" />正在本机核对患者、医生和必填信息…</> : <button type="button" className="ai-secondary-btn" onClick={() => void prepareConfirmation(message)}>重新生成确认单</button>}
              </div>}
              {confirmations[message.id] && <>
                <strong>{confirmations[message.id].title}</strong>
                <dl>{confirmations[message.id].summary.map((item) => <div key={item.label}><dt>{item.label}</dt><dd>{item.value}</dd></div>)}</dl>
                {confirmations[message.id].warning && <p>{confirmations[message.id].warning}</p>}
                <div className="ai-confirmation-actions">
                  <button type="button" className="ai-primary-btn" disabled={executingId === message.id || !!executingId} onClick={() => void execute(message)}>
                    {executingId === message.id ? <LoaderCircle size={14} className="spin" /> : <Check size={14} />}确认执行
                  </button>
                  <button type="button" className="ai-ghost-btn" disabled={executingId === message.id} onClick={() => cancel(message)}>取消</button>
                </div>
              </>}
            </div>}
            {message.action?.type === 'draftChangeProposal' && message.status !== 'executed' && <button type="button" className="ai-text-action" onClick={() => navigate('/ai-theme')}>前往 AI 配置查看模型与主题设置<ArrowRight size={13} /></button>}
          </div>}
        </div>)}
        {busy && <div className="ai-message ai-message-assistant"><div className="ai-message-bubble ai-thinking"><i /><i /><i /><span>正在核对并生成回复…</span></div></div>}
      </div>

      {error && <div className="ai-assistant-error" role="alert"><AlertCircle size={14} /><span>{error}</span><button type="button" onClick={() => setError('')} aria-label="关闭错误提示"><X size={13} /></button></div>}

      <footer className="ai-assistant-composer">
        {messages.length > 0 && <div className="ai-composer-tools">
          <button type="button" className={clearArmed ? 'is-danger' : ''} onClick={clearConversation}><Trash2 size={12} />{clearArmed ? '再次点击确认清空对话' : '新对话'}</button>
          <span>保留最近 20 条本机对话</span>
        </div>}
        <div className="ai-composer-input">
          <textarea
            ref={inputRef}
            value={input}
            maxLength={2000}
            rows={2}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void send();
              }
            }}
            placeholder="分析数据、查找患者，或告诉我要办理什么…"
            aria-label="向 AI 工作台助手提问"
          />
          <button type="button" className="ai-send-btn" disabled={!input.trim() || busy} onClick={() => void send()} aria-label="发送"><Send size={16} /></button>
        </div>
        <div className="ai-composer-hint"><Plus size={11} />Enter 发送 · Shift+Enter 换行 · 写操作需二次确认</div>
      </footer>
    </aside>, document.body)}
  </>;
}
