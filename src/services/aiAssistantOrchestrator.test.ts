import { afterEach, describe, expect, it, vi } from 'vitest';
import * as assistant from './aiAssistantService';
import { runAiAssistantRequest } from './aiAssistantOrchestrator';

const context = { actorId: 'u1', pathname: '/today', includePatientContext: false, history: [] };

afterEach(() => { vi.restoreAllMocks(); });

describe('AI request orchestration', () => {
  it('turns a valid navigation response into an allowlisted route without claiming a write', async () => {
    vi.spyOn(assistant, 'chatWithAiProvider').mockResolvedValue(JSON.stringify({ reply: '已为你查找。', action: { type: 'findPatient', query: '张 三' } }));
    const result = await runAiAssistantRequest(context, '查找张三');
    expect(result.navigation).toBe('/patients?q=%E5%BC%A0%20%E4%B8%89');
    expect(result.message.status).toBe('executed');
    expect(result.message.resultTitle).toContain('已在工作台');
  });

  it('rejects a model action outside the protocol before any execution', async () => {
    vi.spyOn(assistant, 'chatWithAiProvider').mockResolvedValue(JSON.stringify({ reply: '好的', action: { type: 'navigate', path: '/management/security', extra: 'x' } }));
    await expect(runAiAssistantRequest(context, '打开')).rejects.toThrow('未通过安全校验');
  });

  it('retries once when the model replies with prose but omits the action', async () => {
    const chat = vi.spyOn(assistant, 'chatWithAiProvider')
      .mockResolvedValueOnce('好的，我来帮你查找患者张三。')
      .mockResolvedValueOnce(JSON.stringify({ reply: '已为你查找。', action: { type: 'findPatient', query: '张三' } }));
    const result = await runAiAssistantRequest(context, '帮我查找患者张三');
    expect(chat).toHaveBeenCalledTimes(2);
    expect(chat.mock.calls[0][2]).toEqual({ jsonMode: true });
    expect(result.navigation).toBe('/patients?q=%E5%BC%A0%E4%B8%89');
  });

  it('does not retry for a plain conversational question', async () => {
    const chat = vi.spyOn(assistant, 'chatWithAiProvider')
      .mockResolvedValueOnce(JSON.stringify({ reply: '种植牙是一种修复方式。' }));
    const result = await runAiAssistantRequest(context, '种植牙是什么');
    expect(chat).toHaveBeenCalledTimes(1);
    expect(result.message.content).toContain('种植牙');
  });

  it('uses local aggregate data for analysis and never navigates away', async () => {
    const snapshot = { range: 'today', metrics: { incomeFen: 12345 }, notes: [] };
    vi.spyOn(assistant, 'buildAiAnalysisSnapshot').mockResolvedValue(snapshot as never);
    const chat = vi.spyOn(assistant, 'chatWithAiProvider')
      .mockResolvedValueOnce(JSON.stringify({ reply: '我来分析', action: { type: 'analyze', range: 'today' } }))
      .mockResolvedValueOnce('今日收入为 123.45 元。');
    const result = await runAiAssistantRequest(context, '分析今日收入');
    expect(result.navigation).toBeUndefined();
    expect(result.message.content).toContain('123.45');
    expect(chat).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(chat.mock.calls[1][0])).toContain('12345');
  });
});
