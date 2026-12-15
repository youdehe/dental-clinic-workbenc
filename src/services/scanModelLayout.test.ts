import { describe, expect, it } from 'vitest';
import type { ModelFile } from '@/services/scanArchiveService';
import { createDefaultHidden, hiddenForView, scanLayerInfo } from './scanModelLayout';

function model(path: string): ModelFile {
  return { path, name: path.split('/').pop()!, bytes: new Uint8Array(), size: 0, format: 'stl' };
}

describe('通用口扫图层与视角', () => {
  it('识别各品牌上下颌、原位、全颌与咬合记录', () => {
    expect(scanLayerInfo('Case-UpperJaw.stl')).toMatchObject({ jaw: 'upper', secondary: false, biteRecord: false });
    expect(scanLayerInfo('Case-LowerJaw.ply')).toMatchObject({ jaw: 'lower', secondary: false });
    expect(scanLayerInfo('Case-UpperJaw-Situ.stl')).toMatchObject({ jaw: 'upper', secondary: true });
    expect(scanLayerInfo('Case-TotalJaw0.stl')).toMatchObject({ jaw: 'other', secondary: true });
    expect(scanLayerInfo('BiteRecord.stl')).toMatchObject({ jaw: 'other', secondary: true, biteRecord: true });
    expect(scanLayerInfo('上颌扫描.stl')).toMatchObject({ jaw: 'upper' });
    expect(scanLayerInfo('下颌咬合记录.stl')).toMatchObject({ jaw: 'lower', biteRecord: true });
  });

  it('同一颌位只默认显示主模型，重复层与咬合层不叠加', () => {
    const models = [
      model('Case-UpperJaw.stl'),
      model('Case-UpperJaw-Situ.stl'),
      model('Case-LowerJaw.stl'),
      model('Case-TotalJaw0.stl'),
      model('BiteRecord.stl'),
    ];
    const hidden = createDefaultHidden(models);
    expect(hidden['Case-UpperJaw.stl']).toBeUndefined();
    expect(hidden['Case-LowerJaw.stl']).toBeUndefined();
    expect(hidden['Case-UpperJaw-Situ.stl']).toBe(true);
    expect(hidden['Case-TotalJaw0.stl']).toBe(true);
    expect(hidden['BiteRecord.stl']).toBe(true);
  });

  it('上颌/下颌视角只保留对应颌，咬合视角隐藏其他记录', () => {
    const models = [model('UpperJaw.stl'), model('LowerJaw.stl'), model('Bite.stl')];
    const defaults = createDefaultHidden(models);
    expect(hiddenForView(models, defaults, 'upper')).toMatchObject({ 'LowerJaw.stl': true, 'Bite.stl': true });
    expect(hiddenForView(models, defaults, 'lower')).toMatchObject({ 'UpperJaw.stl': true, 'Bite.stl': true });
    expect(hiddenForView(models, defaults, 'bite')).toMatchObject({ 'Bite.stl': true });
    expect(hiddenForView(models, defaults, 'bite')['UpperJaw.stl']).toBeUndefined();
  });
});
