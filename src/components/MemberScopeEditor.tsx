import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '@/data/db';
import type { MemberDiscountScope } from '@/domain/types';
import { Field } from '@/components/ui';

interface Props {
  value: MemberDiscountScope;
  onChange: (value: MemberDiscountScope) => void;
  disabled?: boolean;
  compact?: boolean;
}

/** 收费项目 / 分类共用选择器；只保存稳定 ID 和显示快照，不做名称模糊匹配。 */
export function MemberScopeEditor({ value, onChange, disabled, compact }: Props) {
  const items = useLiveQuery(() => db.treatmentItems.filter((item) => !item.deletedAt && item.active).toArray(), [], []) ?? [];
  const [search, setSearch] = useState('');
  const categories = useMemo(() => [...new Set(items.map((item) => item.category).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-CN')), [items]);
  const filtered = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    return items.filter((item) => !keyword || `${item.name} ${item.code ?? ''} ${item.category}`.toLowerCase().includes(keyword));
  }, [items, search]);
  const selectedIds = value.treatmentItemIds ?? [];
  const selectedCategories = value.categories ?? [];

  const toggleItem = (id: string) => {
    const ids = selectedIds.includes(id) ? selectedIds.filter((candidate) => candidate !== id) : [...selectedIds, id];
    onChange({ mode: 'ITEMS', treatmentItemIds: ids });
  };

  return <div className={`member-scope-editor ${compact ? 'compact' : ''}`}>
    <div className="form-grid two-columns">
      <Field label="适用项目范围">
        <select className="form-control" disabled={disabled} value={value.mode} onChange={(event) => onChange({ mode: event.target.value as MemberDiscountScope['mode'] })}>
          <option value="ALL">全部治疗收费项目</option>
          <option value="ITEMS">指定收费项目</option>
          <option value="CATEGORIES">指定项目分类</option>
        </select>
      </Field>
      {value.mode === 'ITEMS' && <Field label="搜索项目"><input className="form-control" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="名称、编码或分类" /></Field>}
    </div>
    {value.mode === 'ITEMS' && <>
      <div className="member-scope-summary">已选择 {selectedIds.length} 个项目{selectedIds.length > 0 && <button type="button" disabled={disabled} onClick={() => onChange({ mode: 'ITEMS', treatmentItemIds: [] })}>清空</button>}</div>
      <div className="member-scope-list">
        {filtered.slice(0, 160).map((item) => <label key={item.id} className="member-scope-item">
          <input type="checkbox" disabled={disabled} checked={selectedIds.includes(item.id)} onChange={() => toggleItem(item.id)} />
          <span><strong>{item.name}</strong><small>{item.category}{item.code ? ` · ${item.code}` : ''}</small></span>
        </label>)}
        {!filtered.length && <div className="form-hint-box">没有匹配的启用收费项目。可先到“设置 → 收费项目”维护目录。</div>}
      </div>
      {filtered.length > 160 && <div className="form-hint-box">仅显示前 160 项，请输入名称或编码缩小范围；已选项目不会因筛选被移除。</div>}
    </>}
    {value.mode === 'CATEGORIES' && <div className="member-category-list">
      {categories.map((category) => <label key={category} className="checkbox-line">
        <input type="checkbox" disabled={disabled} checked={selectedCategories.includes(category)} onChange={() => onChange({
          mode: 'CATEGORIES', categories: selectedCategories.includes(category)
            ? selectedCategories.filter((candidate) => candidate !== category)
            : [...selectedCategories, category],
        })} />
        <span>{category}</span>
      </label>)}
      {!categories.length && <div className="form-hint-box">暂无可用项目分类。</div>}
    </div>}
    {value.mode === 'ALL' && <div className="form-hint-box">适用于允许会员优惠的全部治疗收费项目；计价或标记为不参与会员折扣的项目仍会排除。</div>}
  </div>;
}

export function scopeSummary(scope: MemberDiscountScope | undefined, itemCount?: number): string {
  if (!scope || scope.mode === 'ALL') return '全部项目';
  if (scope.mode === 'CATEGORIES') return `分类：${scope.categories?.join('、') || '未选择'}`;
  const count = scope.treatmentItemIds?.length ?? scope.items?.length ?? itemCount ?? 0;
  const names = scope.items?.slice(0, 2).map((item) => item.name).join('、');
  return `指定 ${count} 项${names ? `：${names}${(scope.items?.length ?? 0) > 2 ? ' 等' : ''}` : ''}`;
}
