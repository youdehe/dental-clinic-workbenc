import {
  AI_MAX_MESSAGE_LENGTH, parseAiAction, extractAiActionJson,
  type AiAction, type AiChatMessage, type AiPagePath,
} from '@/domain/aiAssistant';
import { nowIso } from './id';
import {
  buildAiAnalysisSnapshot, buildCurrentPatientContext, chatWithAiProvider,
  newAiMessage,
} from './aiAssistantService';
import { recordAudit } from './audit';

export interface AiAssistantRequestContext {
  actorId: string;
  pathname: string;
  currentPatientId?: string;
  includePatientContext: boolean;
  history: AiChatMessage[];
}

export interface AiAssistantRunResult {
  message: AiChatMessage;
  navigation?: string;
  autoExecuted?: boolean;
}

const ACTION_CONTRACT = `可选择的 action 只能是以下 JSON 结构：
{"type":"navigate","path":"/today"}
{"type":"analyze","range":"today|7d|30d","focus":"可选关注点"}
{"type":"findPatient","query":"姓名/病历号/手机号"}
{"type":"setPatientFilters","filters":{"q":"可选","gender":"ALL|MALE|FEMALE|UNKNOWN","createdRange":"ALL|TODAY|7|30","arrears":true}}
{"type":"setAssetFilters","filters":{"category":"ALL|PANORAMIC|CEPHALOGRAM|PERIAPICAL|CBCT|INTRAORAL_CAMERA|SCAN|WHITENING|ORTHODONTIC|LAB_WORK|OTHER","patientId":"可选","unmatched":true}}
{"type":"preparePatient","input":{"name":"姓名","gender":"MALE|FEMALE|UNKNOWN","phone":"可选","birthDate":"YYYY-MM-DD可选","age":0,"notes":"可选"}}
{"type":"prepareAppointment","input":{"patientId":"优先使用已知ID","patientName":"无ID时提供","dentistId":"可选","dentistName":"可选医生姓名，重名时需明确ID","dateTime":"YYYY-MM-DDTHH:mm","durationMinutes":30,"visitType":"NEW|FOLLOW_UP|EMERGENCY|HYGIENE","notes":"可选"}}
{"type":"prepareFollowUp","input":{"patientId":"优先","patientName":"无ID时提供","dueDate":"YYYY-MM-DD或YYYY-MM-DDTHH:mm","type":"PERIODONTAL|VISIT|MATERIAL|REPORT|POST_OP","note":"可选"}}
{"type":"updatePreferences","patch":{"hiddenHomeMetrics":["newPatients|appointments|visits|records|followUps|income"],"homeShortcuts":["newAppointment|newVisit|newPatient|newFollowUp|uploadAsset|finance"],"defaultFilters":{"patient":{},"assets":{}}}}
{"type":"draftChangeProposal","title":"功能标题","requirement":"原始需求摘要"}`;

const SYSTEM_PROMPT = `你是口腔门诊工作台的 AI 助手，可以分析经营与待办、查找患者、导航、设置列表筛选、起草患者建档/预约/随访、调整个人首页偏好，以及整理功能修改方案。
你只能返回一个 JSON 对象：{"reply":"给用户的简洁中文说明","action":{...}}。不要输出 Markdown 代码围栏，不要编造已执行的操作。
${ACTION_CONTRACT}
规则：
1. 只要用户请求对应下方任一动作（打开页面、查找/筛选患者或影像、分析经营、起草建档/预约/随访、调整偏好、整理修改方案），就必须在 action 字段返回对应动作，不能只在 reply 里描述或让用户自己去操作；只有在缺少关键信息时，才省略 action 并在 reply 中追问最少的必要信息。
2. 创建患者、预约、随访和保存偏好必须使用 prepare*/updatePreferences；这些只是待确认草稿，用户确认后才执行。不得声称已经创建或保存。
3. 没有明确要求修改偏好时，不要执行 updatePreferences。隐藏卡片时保留用户未提及的卡片；快捷入口数组是完整的最终顺序。
4. 患者存在歧义时不要编造 patientId，可先 findPatient 或要求提供病历号。当前患者上下文只可用于当前患者相关问题。
5. 不得提供收费、退款、改价、病历签署、删除、库存出库等未开放动作；遇到此类要求，说明第一期不支持，并可转为 draftChangeProposal。
6. 不输出任意 URL、HTML、CSS、脚本、SQL 或代码修改。功能修改只整理需求、影响范围、验收标准、风险和待确认项。
7. 涉及医疗诊断时只做信息整理和就医/复查提示，不能替代医生判断。`;

function pageDescription(pathname: string): string {
  if (pathname.startsWith('/patients/')) return '当前正在查看一位患者详情';
  const known: Record<string, string> = {
    '/today': '今日工作台', '/appointments': '预约看板', '/patients': '患者列表', '/assets': '影像管理',
    '/management/assets': '设置中的影像管理', '/finance': '财务分析', '/follow-ups': '随访列表',
    '/inventory/stock': '库存台账', '/ai-theme': 'AI 配置',
  };
  if (/^\/patients\/[^/]+/.test(pathname)) return '当前正在查看一位患者详情';
  return known[pathname] ?? '其他业务页面';
}

function patientQuery(filters: Record<string, unknown>): string {
  const params = new URLSearchParams();
  Object.entries(filters).forEach(([key, value]) => {
    if (value === undefined || value === null || value === '' || value === 'ALL') return;
    if (key === 'arrears') { if (value === true) params.set('arrears', '1'); return; }
    params.set(key, String(value));
  });
  const query = params.toString();
  return `/patients${query ? `?${query}` : ''}`;
}

function assetQuery(filters: Record<string, unknown>): string {
  const params = new URLSearchParams();
  Object.entries(filters).forEach(([key, value]) => {
    if (value === undefined || value === null || value === '' || value === 'ALL') return;
    if (key === 'unmatched') { if (value === true) params.set('patientId', 'UNMATCHED'); return; }
    params.set(key, String(value));
  });
  const query = params.toString();
  return `/assets${query ? `?${query}` : ''}`;
}

/** 判断用户是否在要求执行动作，用于模型漏掉 action 时触发一次纠正重试。 */
function looksActionable(question: string): boolean {
  return /(打开|进入|跳转|查找|搜索|查一下|筛选|列出|查看|分析|统计|新建|新增|创建|添加|建档|预约|挂号|随访|回访|隐藏|调整|设置|修改|安排|帮我|生成|整理|方案|偏好|快捷入口)/.test(question);
}

export function navigationForAutomaticAction(action: AiAction): string | undefined {
  switch (action.type) {
    case 'navigate': return action.path;
    case 'findPatient': return `/patients?q=${encodeURIComponent(action.query)}`;
    case 'setPatientFilters': return patientQuery(action.filters ?? {});
    case 'setAssetFilters': return assetQuery(action.filters ?? {});
    default: return undefined;
  }
}

async function interpretAnalysis(actorId: string, question: string, snapshot: unknown): Promise<string> {
  const content = await chatWithAiProvider([
    { role: 'system', content: '你是门诊经营分析助手。只能依据用户提供的本机统计 JSON 计算和比较，不得编造患者数、收入、趋势或诊断。输出简洁中文 Markdown 段落，包含：关键发现、需要优先处理的事项、建议下一步。若只有单日数据，不得声称环比或趋势；没有上期数据时明确说明。金额单位为分，需转换为元。不得提供具体患者隐私。' },
    { role: 'user', content: `操作员 ID：${actorId}\n用户问题：${question}\n本机统计 JSON：${JSON.stringify(snapshot)}\n请给出分析。` },
  ], 1600);
  const parsed = extractAiActionJson(content);
  return parsed.reply || content;
}

async function draftProposal(requirement: string): Promise<string> {
  const content = await chatWithAiProvider([
    { role: 'system', content: '你是医疗工作台产品与业务分析助手，不修改源代码。请根据需求输出纯文本 Markdown，固定包含：功能目标、使用角色与入口、主要流程、数据与权限影响、验收标准（3-6条）、风险与待确认项。不得承诺已经开发完成，不输出代码。' },
    { role: 'user', content: requirement },
  ], 1800);
  return content.trim();
}

export async function runAiAssistantRequest(context: AiAssistantRequestContext, input: string): Promise<AiAssistantRunResult> {
  const question = input.trim();
  if (!question) throw new Error('请输入问题或希望 AI 执行的操作。');
  if (question.length > AI_MAX_MESSAGE_LENGTH) throw new Error(`单次输入不能超过 ${AI_MAX_MESSAGE_LENGTH} 字。`);
  const patientContext = context.includePatientContext && context.currentPatientId
    ? await buildCurrentPatientContext(context.currentPatientId)
    : undefined;
  if (patientContext) {
    await recordAudit({ actorId: context.actorId, action: 'VIEW', entityType: 'AiPatientContext', entityId: context.currentPatientId!, summary: 'AI 分析使用了当前患者的最小必要上下文，未发送病历正文', metadata: { source: 'AI_ASSISTANT' } });
  }
  const history = context.history
    .filter((m) => !m.patientContextId || (context.includePatientContext && m.patientContextId === context.currentPatientId))
    .slice(-12)
    .map((m) => ({ role: m.role === 'assistant' ? 'assistant' as const : 'user' as const, content: m.content.slice(0, 4000) }));
  const requestContext = `今天是 ${nowIso().slice(0, 10)}。当前页面：${pageDescription(context.pathname)}（${context.pathname}）。${patientContext ? `当前患者最小上下文 JSON：${JSON.stringify(patientContext)}` : '未提供当前患者资料；如需分析某位患者，请先打开其档案或提供精确身份信息。'}`;
  const response = await chatWithAiProvider([
    { role: 'system', content: SYSTEM_PROMPT },
    ...history,
    { role: 'user', content: `${requestContext}\n用户请求：${question}` },
  ], 1800, { jsonMode: true });
  let extracted = extractAiActionJson(response);
  if (extracted.action === undefined && looksActionable(question)) {
    // 模型偶发只回纯文字、漏掉 action：追加一次纠偏请求，要求按协议重新输出；仍失败则保留原始文字答复。
    try {
      const repaired = await chatWithAiProvider([
        { role: 'system', content: `${SYSTEM_PROMPT}\n8. 上一次回复违反了“只返回 JSON 对象”的约定。此次必须只输出 JSON，且若用户请求可执行动作，必须在 action 字段给出前缀清单中的动作。` },
        { role: 'user', content: `${requestContext}\n用户请求：${question}\n你上一次只返回了文字：${response.slice(0, 1200)}\n请重新输出包含 reply 与 action（如适用）的 JSON 对象。` },
      ], 1200, { jsonMode: true });
      const retried = extractAiActionJson(repaired);
      if (retried.action !== undefined) extracted = retried;
    } catch { /* 纠偏失败时保留首次答复 */ }
  }
  let action: AiAction | undefined;
  if (extracted.action !== undefined) {
    const parsed = parseAiAction(extracted.action);
    if (!parsed.ok) throw new Error(`AI 动作未通过安全校验：${parsed.errors.join('；')}`);
    action = parsed.action;
  }
  let content = extracted.reply;
  let navigation = action ? navigationForAutomaticAction(action) : undefined;
  let autoExecuted = false;

  if (action?.type === 'analyze') {
    const snapshot = await buildAiAnalysisSnapshot(action.range);
    content = await interpretAnalysis(context.actorId, question + (action.focus ? `\n关注点：${action.focus}` : ''), snapshot);
    navigation = undefined;
  } else if (action?.type === 'draftChangeProposal') {
    content = await draftProposal(`${action.title}\n${action.requirement}`);
    navigation = undefined;
  } else if (navigation) {
    autoExecuted = true;
  }

  const message: AiChatMessage = {
    ...newAiMessage('assistant', content),
    ...(action ? { action } : {}),
    ...(patientContext && context.currentPatientId ? { patientContextId: context.currentPatientId } : {}),
    ...(action && !navigation && action.type !== 'analyze' && action.type !== 'draftChangeProposal' ? { status: 'proposed' as const } : {}),
    ...(autoExecuted ? { status: 'executed' as const, resultTitle: '已在工作台打开对应页面或应用筛选。' } : {}),
  };
  return { message, ...(navigation ? { navigation } : {}), autoExecuted };
}

export function isWriteConfirmationAction(action?: AiAction): boolean {
  return ['preparePatient', 'prepareAppointment', 'prepareFollowUp', 'updatePreferences'].includes(action?.type ?? '');
}

export const AI_NAVIGATION_PATHS: AiPagePath[] = [
  '/today', '/appointments', '/patients', '/follow-ups', '/assets', '/finance', '/inventory/stock', '/management/data',
];
