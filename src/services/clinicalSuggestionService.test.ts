import { describe, expect, it } from 'vitest';
import {
  applySuggestionText, buildSuggestionIndex, detectSpecialties, getInlineGhost, getNextFieldPrefill, getSuggestionQuery, getSuggestions,
  nextCompletionChunk, splitSuggestionSegments,
} from './clinicalSuggestionService';

describe('clinicalSuggestionService', () => {
  it('同一段病历可同时识别外科、种植和牙周多个专科', () => {
    const result = detectSpecialties('__ 牙拔除后拟行种植修复；患者有慢性牙周炎，需先完成龈下刮治。');
    const keys = result.map((item) => item.key);
    expect(keys).toContain('surgery');
    expect(keys).toContain('implant');
    expect(keys).toContain('periodontics');
    expect(result[0].score).toBeGreaterThan(0);
  });

  it('普通阴性描述不会因为“牙龈”等弱词误判为牙周专科', () => {
    expect(detectSpecialties('牙龈无明显红肿，口腔卫生可。')).toEqual([]);
  });

  it('模板、词条与内置规范词库统一去重并保留来源', () => {
    const index = buildSuggestionIndex({
      templates: [{
        id: 't1', name: '根管初诊', category: '牙体牙髓病学',
        orders: '1. 治疗后避免患侧咀嚼硬物。\n2. 如出现自发痛请及时复诊。',
      }],
      phrases: [{
        id: 'p1', field: 'orders', category: '术后叮嘱',
        content: '如出现自发痛、夜间痛或咬合痛加重，请及时复诊。',
      }],
    });
    expect(index.some((item) => item.source === '模板')).toBe(true);
    expect(index.some((item) => item.source === '词条')).toBe(true);
    expect(index.some((item) => item.source === '规范词库')).toBe(true);
    expect(index.filter((item) => item.field === 'orders').length).toBeGreaterThan(3);
  });

  it('下一段预填根据主诉关键词选择现病史，并带入明确牙位', () => {
    const index = buildSuggestionIndex({ templates: [], phrases: [] });
    const prefill = getNextFieldPrefill(index, {
      field: 'presentIllness',
      previousText: '16牙冷热刺激痛 3 天',
      specialties: ['endodontics'],
    });
    expect(prefill).not.toBeNull();
    expect(prefill?.field).toBe('presentIllness');
    expect(prefill?.content).toContain('冷热刺激');
    expect(prefill?.content).toContain('16牙');
  });

  it('没有前序病历时不生成下一段预填，避免无依据填写', () => {
    const index = buildSuggestionIndex({ templates: [], phrases: [] });
    expect(getNextFieldPrefill(index, { field: 'presentIllness', previousText: '' })).toBeNull();
  });

  it('按当前字段和关键词给出候选，专科候选优先', () => {
    const index = buildSuggestionIndex({ templates: [], phrases: [] });
    const query = getSuggestions(index, {
      field: 'treatment', query: '根管', specialties: ['endodontics'], limit: 5,
    });
    expect(query.length).toBeGreaterThan(0);
    expect(query.every((item) => item.field === 'treatment' || item.field === 'all')).toBe(true);
    expect(query[0].content).toContain('根管');
  });

  it('长句末尾的关键词也能触发联想，并只替换关键词', () => {
    const value = '患者今出现自发痛';
    const query = getSuggestionQuery(value, value.length);
    expect(query.query).toBe('患者今出现自发痛');
    const index = buildSuggestionIndex({ templates: [], phrases: [] });
    const suggestions = getSuggestions(index, {
      field: 'chiefComplaint', query: query.query, specialties: ['endodontics'],
    });
    // 主诉内置短语包含“自发痛”，通过尾部匹配进入候选。
    expect(suggestions.length).toBeGreaterThan(0);
    const applied = applySuggestionText(value, value.length, value.length, suggestions[0].content, suggestions[0].matchedLength);
    expect(applied.value.startsWith('患者今出现')).toBe(true);
    expect(applied.caret).toBe(applied.value.length);
  });

  it('有选区时整体替换选区内容', () => {
    const result = applySuggestionText('abcdef', 1, 4, 'X', 0);
    expect(result.value).toBe('aXef');
    expect(result.caret).toBe(2);
  });

  it('医嘱按编号和换行拆成可独立引用的短句', () => {
    const segments = splitSuggestionSegments('1. 咬紧棉卷 30 分钟。\n2. 24 小时内不漱口。');
    expect(segments).toEqual(['咬紧棉卷 30 分钟。', '24 小时内不漱口。']);
  });

  it('个人采纳记录会提升相同短语的排序', () => {
    const index = buildSuggestionIndex({ templates: [], phrases: [] });
    const withoutLearning = getSuggestions(index, {
      field: 'orders', query: '复诊', limit: 8,
    });
    const target = withoutLearning[withoutLearning.length - 1];
    const learned = getSuggestions(index, {
      field: 'orders', query: '复诊', limit: 8,
      learning: { [`orders|${target.content}`]: { count: 20, lastUsed: Date.now() } },
      learningKey: (field, content) => `${field}|${content}`,
    });
    expect(learned[0].content).toBe(target.content);
  });

  it('行内虚影只返回输入词之后的小段，支持长句尾部命中', () => {
    const index = buildSuggestionIndex({ templates: [], phrases: [] });
    const suggestions = getSuggestions(index, { field: 'treatment', query: '开髓', specialties: ['endodontics'] });
    const ghost = getInlineGhost(suggestions, '开髓');
    expect(ghost).not.toBeNull();
    expect(ghost?.word).toBe('开髓');
    expect(ghost?.suffix.startsWith('、拔髓')).toBe(true);
    expect(ghost?.suffix.length).toBeLessThan(96);

    const tailSuggestions = getSuggestions(index, { field: 'treatment', query: '本次已完成开髓', specialties: ['endodontics'] });
    const tailGhost = getInlineGhost(tailSuggestions, '本次已完成开髓');
    expect(tailGhost?.matchedLength).toBeGreaterThanOrEqual(2);
    expect(tailGhost?.suffix).toBeTruthy();
  });

  it('连续补全按标点拆段，不会一次喷出整段长医嘱', () => {
    const chunk = nextCompletionChunk('局部麻醉生效后，开髓、拔髓，根管冲洗，暂封。后续按约复诊。');
    expect(chunk).toBe('局部麻醉生效后，');
    const rest = nextCompletionChunk('开髓、拔髓，根管冲洗，暂封。后续按约复诊。');
    expect(rest).toBe('开髓、拔髓，');
  });
});
