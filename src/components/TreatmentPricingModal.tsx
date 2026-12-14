import React, { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Check, ChevronDown, ChevronRight, Info, Trash2, X } from 'lucide-react';
import { db } from '@/data/db';
import type { ChargePackage, Encounter, Patient } from '@/domain/types';
import { VISIT_TYPE_LABELS } from '@/domain/labels';
import { ageFromBirthDate } from '@/services/id';
import { saveEncounter } from '@/services/patientService';
import { createOrAppendReceivable } from '@/services/checkoutService';
import { currentMembership, effectiveMembershipDiscount, getMemberSettings } from '@/services/membershipService';
import type { Membership, MemberSettings } from '@/domain/types';
import { useSession } from '@/services/session';
import { useToast } from '@/components/ui';
import { DateTimePicker } from '@/components/DateTimePicker';
import { TOOTH_RANGES, ToothQuadrantChart, ToothQuadrantMap, toothRangeCodes } from '@/components/ToothQuadrant';

interface CatalogItem {
  code: string;
  name: string;
  price: number;
  unit: string;
}

interface CatalogGroup {
  key: string;
  name: string;
  items: CatalogItem[];
}

/** 处置项目目录：在「设置 → 收费项目」中维护，组件按分类读取启用项（见 catalogGroups）。 */

interface LineItem {
  key: string;
  code: string;
  name: string;
  price: number;
  unit: string;
  tooth: string;
  region: string;
  quantity: number;
  discount: number;
  nurseId: string;
  dentistId: string;
}

const REGION_OPTIONS = [
  { code: 'B', label: '颊' },
  { code: 'L', label: '舌' },
  { code: 'O', label: '牙合' },
  { code: 'M', label: '近中' },
  { code: 'D', label: '远中' },
];

function parseTooth(value: string) {
  return value.split(/[,，\s]+/).map((item) => item.trim()).filter(Boolean);
}

/** 牙位按 FDI 编号去重排序，存储格式仍为逗号分隔的编码串。 */
function normalizeTeeth(codes: string[]) {
  return Array.from(new Set(codes.filter(Boolean))).sort((a, b) => Number(a) - Number(b));
}

function money(value: number) {
  return value.toFixed(2);
}

function toInputDateTime(value?: string) {
  const date = value ? new Date(value) : new Date();
  const pad = (input: number) => String(input).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function TreatmentPricingModal({ open, patient, encounter, mode = 'TREAT', onClose, onCharged }: {
  open: boolean;
  patient?: Patient;
  encounter?: Encounter | null;
  /** TREAT：从「处置」进入，仅保存处置；CHARGE：划价生成应收单后进入项目收款页。 */
  mode?: 'TREAT' | 'CHARGE';
  onClose: () => void;
  onCharged: (receivableId: string) => void;
}) {
  const { currentUser } = useSession();
  const { toast } = useToast();
  const [staff, setStaff] = useState<Array<{ id: string; name: string; role: string }>>([]);
  const [incomeType, setIncomeType] = useState<'TREATMENT' | 'GOODS'>('TREATMENT');
  const [catalogTab, setCatalogTab] = useState<'items' | 'combo'>('items');
  const [visitType, setVisitType] = useState<Encounter['visitType']>('FOLLOW_UP');
  const [visitedAt, setVisitedAt] = useState(toInputDateTime());
  const [keyword, setKeyword] = useState('');
  const [expanded, setExpanded] = useState<string[]>(['exam']);
  const [items, setItems] = useState<LineItem[]>([]);
  const [wholeDiscount, setWholeDiscount] = useState(100);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [picker, setPicker] = useState<{ key: string; x: number; y: number } | null>(null);
  const [membership, setMembership] = useState<Membership>();
  const [memberSettings, setMemberSettings] = useState<MemberSettings>();
  const [useMemberDiscount, setUseMemberDiscount] = useState(true);

  useEffect(() => {
    if (!open) return;
    setIncomeType('TREATMENT');
    setCatalogTab('items');
    setVisitType(encounter?.visitType ?? 'NEW');
    setVisitedAt(toInputDateTime(encounter?.scheduledAt));
    setKeyword('');
    setExpanded([]);
    setItems([]);
    setWholeDiscount(100);
    setNote('');
    setSubmitError('');
    setPicker(null);
    setUseMemberDiscount(true);
    if (patient?.id) {
      void Promise.all([
        db.memberships.where('patientId').equals(patient.id).toArray(), getMemberSettings(),
      ]).then(([rows, settings]) => {
        setMembership(currentMembership(rows)); setMemberSettings(settings);
      }).catch(() => { setMembership(undefined); });
    } else { setMembership(undefined); setMemberSettings(undefined); }
  }, [open, encounter?.id, encounter?.visitType, encounter?.scheduledAt, patient?.id]);

  useEffect(() => {
    let alive = true;
    db.users.toArray().then((list) => {
      if (alive) setStaff(list.map((user) => ({ id: user.id, name: user.name, role: user.role })));
    });
    return () => { alive = false; };
  }, []);

  const nurses = staff.filter((user) => user.role === 'ASSISTANT');
  const dentists = staff.filter((user) => ['DENTIST', 'ADMIN'].includes(user.role));
  const defaultDentistId = encounter?.dentistId ?? dentists[0]?.id ?? '';
  const defaultNurseId = nurses[0]?.id ?? '';

  const catalogItems = useLiveQuery(() => db.treatmentItems.filter((item) => item.active).sortBy('sortOrder'), [], []) ?? [];
  const catalogCategories = useLiveQuery(() => db.chargeCategories.orderBy('sortOrder').toArray(), [], []) ?? [];
  const catalogPackages = useLiveQuery(() => db.chargePackages.orderBy('sortOrder').toArray(), [], []) ?? [];
  const catalogGroups = useMemo<CatalogGroup[]>(() => catalogCategories.map((cat) => ({
    key: cat.id,
    name: cat.name,
    items: catalogItems
      .filter((item) => item.category === cat.id)
      .map((item) => ({ code: item.code, name: item.name, price: item.price, unit: item.unit })),
  })), [catalogCategories, catalogItems]);
  const filteredGroups = useMemo(() => {
    const value = keyword.trim().toLowerCase();
    if (!value) return catalogGroups;
    return catalogGroups
      .map((group) => ({ ...group, items: group.items.filter((item) => item.name.toLowerCase().includes(value) || item.code.toLowerCase().includes(value)) }))
      .filter((group) => group.items.length > 0);
  }, [catalogGroups, keyword]);

  const totals = useMemo(() => {
    // 与 checkoutService 一致：每项先四舍五入到分，再计算整单折扣，避免界面与账单相差 1 分。
    const originalFen = items.reduce((sum, item) => (
      sum + Math.round(item.price * 100) * Math.max(1, Math.round(item.quantity))
    ), 0);
    const lineNetFen = items.map((item) => Math.round(
      Math.round(item.price * 100) * Math.max(1, Math.round(item.quantity)) * item.discount / 100,
    ));
    const afterItemDiscountFen = lineNetFen.reduce((sum, value) => sum + value, 0);
    const afterWholeFen = Math.round(afterItemDiscountFen * wholeDiscount / 100);
    const memberDiscountPercent = membership && useMemberDiscount
      ? effectiveMembershipDiscount(membership, memberSettings)
      : 100;
    const receivableFen = Math.round(afterWholeFen * memberDiscountPercent / 100);
    return {
      original: originalFen / 100,
      single: afterItemDiscountFen / 100,
      wholeDiscountValue: (afterItemDiscountFen - afterWholeFen) / 100,
      memberDiscountValue: (afterWholeFen - receivableFen) / 100,
      discountValue: (originalFen - receivableFen) / 100,
      receivable: receivableFen / 100,
      memberDiscountPercent,
    };
  }, [items, wholeDiscount, membership, memberSettings, useMemberDiscount]);

  useEffect(() => {
    if (!picker) return;
    const closeOnOutside = (event: MouseEvent) => {
      const target = event.target as HTMLElement;
      if (!target.closest('.txp-tooth-pop') && !target.closest('.txp-tooth-cell')) setPicker(null);
    };
    document.addEventListener('mousedown', closeOnOutside);
    return () => document.removeEventListener('mousedown', closeOnOutside);
  }, [picker]);

  if (!open) return null;

  const toggleGroup = (key: string) => {
    setExpanded((before) => before.includes(key) ? before.filter((item) => item !== key) : [...before, key]);
  };

  const addItem = (item: CatalogItem) => {
    setSubmitError('');
    setItems((before) => {
      const existing = before.find((line) => line.code === item.code);
      if (existing) return before.map((line) => line.code === item.code ? { ...line, quantity: line.quantity + 1 } : line);
      return [...before, {
        key: `${item.code}-${Date.now()}`,
        code: item.code,
        name: item.name,
        price: item.price,
        unit: item.unit,
        tooth: '',
        region: '',
        quantity: 1,
        discount: 100,
        nurseId: defaultNurseId,
        dentistId: defaultDentistId,
      }];
    });
  };

  const patchItem = (key: string, patch: Partial<LineItem>) => {
    setItems((before) => before.map((line) => line.key === key ? { ...line, ...patch } : line));
  };

  /** 按组合收费清单一次性加入项目，数量按组合内设定累加。 */
  const addPackage = (pack: ChargePackage) => {
    setSubmitError('');
    setItems((before) => {
      const next = [...before];
      pack.lines.forEach((line, index) => {
        const source = catalogItems.find((item) => item.id === line.itemId);
        if (!source) return;
        const existing = next.findIndex((item) => item.code === source.code);
        if (existing >= 0) {
          next[existing] = { ...next[existing], quantity: next[existing].quantity + line.quantity };
          return;
        }
        next.push({
          key: `${source.code}-${Date.now()}-${index}`,
          code: source.code, name: source.name, price: source.price, unit: source.unit,
          tooth: '', region: '', quantity: line.quantity, discount: 100,
          nurseId: defaultNurseId, dentistId: defaultDentistId,
        });
      });
      return next;
    });
  };
  const packageTotal = (pack: ChargePackage) => pack.lines.reduce(
    (sum, line) => sum + (catalogItems.find((item) => item.id === line.itemId)?.price ?? 0) * line.quantity, 0,
  );

  const removeItem = (key: string) => setItems((before) => before.filter((line) => line.key !== key));

  const applyTooth = (key: string, tooth: string, region: string) => {
    setItems((before) => before.map((line) => line.key === key ? { ...line, tooth, region } : line));
  };

  const syncTooth = (tooth: string, region: string) => {
    setItems((before) => before.map((line) => ({ ...line, tooth, region })));
  };

  const summaryText = () => items.map((item) => `${item.name}×${item.quantity}`).join('；');

  const submit = async (charge: boolean) => {
    if (!currentUser) {
      setSubmitError('未识别当前操作人，请刷新页面后重试。');
      return;
    }
    if (!encounter) {
      setSubmitError('当前就诊信息缺失，请关闭弹窗后从患者行的处置 / 收费重新进入。');
      return;
    }
    if (!items.length) {
      setSubmitError(charge ? '请先从左侧选择处置项目，再点击划价并收费。' : '请先选择要保存的处置项目。');
      return;
    }
    setSubmitError('');
    setSaving(true);
    try {
      const summary = summaryText();
      const treatment = encounter.treatment?.includes(summary)
        ? encounter.treatment
        : [encounter.treatment?.trim(), summary].filter(Boolean).join('\n');
      await saveEncounter({ ...encounter, visitType, treatment }, currentUser.id);

      if (charge) {
        const result = await createOrAppendReceivable({
          patientId: encounter.patientId,
          encounterId: encounter.id,
          dentistId: encounter.dentistId || defaultDentistId,
          note: note.trim() || undefined,
          wholeDiscountPercent: wholeDiscount * totals.memberDiscountPercent / 100,
          membershipLevel: membership && totals.memberDiscountPercent < 100 ? membership.level : undefined,
          membershipDiscountPercent: totals.memberDiscountPercent < 100 ? totals.memberDiscountPercent : undefined,
          lines: items.map((item) => ({
            key: item.key,
            code: item.code,
            name: item.name,
            category: catalogCategories.find((category) => category.id === itemCodeCategory(item.code))?.name
              ?? '其他',
            tooth: item.tooth,
            region: item.region,
            dentistId: item.dentistId,
            nurseId: item.nurseId,
            unit: item.unit,
            quantity: item.quantity,
            unitPriceFen: Math.round(item.price * 100),
            discountPercent: item.discount,
          })),
        }, currentUser.id);
        toast(result.appended ? '已追加到当前应收单，请选择项目收款' : '划价完成，请选择要收款的项目');
        onClose();
        onCharged(result.bill.id);
      } else {
        toast('处置项目已保存到本次就诊');
        onClose();
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : '保存失败';
      setSubmitError(message);
      toast(message, 'error');
    } finally {
      setSaving(false);
    }
  };

  /** 同一编码在目录中的分类由 useMemo 数据提供；找不到时归入其他，不阻断划价。 */
  const itemCodeCategory = (code: string) => catalogItems.find((item) => item.code === code)?.category ?? '';

  return (
    <div className="txp-overlay" role="dialog" aria-modal="true" aria-label="处置划价">
      <div className="txp-panel">
        <header className="txp-head">
          <strong>处置划价</strong>
          <button type="button" className="txp-close" aria-label="关闭" onClick={onClose}><X size={18} /></button>
        </header>

        <div className="txp-patient">
          <span className="txp-field"><label>患者姓名</label><b>{patient?.name ?? '—'}</b></span>
          <span className="txp-field"><label>性别</label><b>{patient?.gender === 'FEMALE' ? '女' : patient?.gender === 'MALE' ? '男' : '—'}</b></span>
          <span className="txp-field"><label>年龄</label><b>{(() => { const value = patient ? ageFromBirthDate(patient.birthDate, patient.age) : null; return value === null ? '—' : value; })()}</b></span>
          <span className="txp-field"><label>手机号</label><b>{patient?.phone || '—'}</b></span>
          <span className="txp-field txp-field-select">
            <label><i>*</i>就诊类型</label>
            <select value={visitType} onChange={(event) => setVisitType(event.target.value as Encounter['visitType'])}>
              {Object.entries(VISIT_TYPE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </span>
          <span className="txp-field txp-field-select">
            <label><i>*</i>就诊日期</label>
            <DateTimePicker trigger="input" value={visitedAt} showTime onChange={(next) => setVisitedAt(next)} />
          </span>
        </div>

        <div className="txp-toolbar">
          <div className="txp-income-tabs">
            <button type="button" className={incomeType === 'TREATMENT' ? 'active' : ''} onClick={() => setIncomeType('TREATMENT')}>诊疗收入</button>
            <button type="button" className={incomeType === 'GOODS' ? 'active' : ''} onClick={() => setIncomeType('GOODS')}>商品售卖</button>
          </div>
          <div className="txp-search">
            <input value={keyword} onChange={(event) => setKeyword(event.target.value)} placeholder="输入处置名称或项目编码" aria-label="搜索处置项目" />
            <ChevronDown size={13} />
          </div>
          <button type="button" className="txp-help" onClick={() => toast('选择左侧项目后可在右侧调整数量与折扣，再划价收费。', 'info')}>帮助指导 <Info size={12} /></button>
        </div>

        <div className="txp-body">
          <aside className="txp-catalog">
            <div className="txp-catalog-tabs">
              <button type="button" className={catalogTab === 'items' ? 'active' : ''} onClick={() => setCatalogTab('items')}>处置项目</button>
              <button type="button" className={catalogTab === 'combo' ? 'active' : ''} onClick={() => setCatalogTab('combo')}>组合处置</button>
            </div>
            <div className="txp-catalog-list">
              {catalogTab === 'combo'
                ? (catalogPackages.length
                  ? catalogPackages.map((pack) => (
                    <button type="button" key={pack.id} className="txp-item" onClick={() => addPackage(pack)} title={`加入「${pack.name}」全部项目`}>
                      <span>{pack.name}</span>
                      <em>¥{packageTotal(pack)}</em>
                    </button>
                  ))
                  : <div className="txp-catalog-empty">暂无组合收费，可在「设置 → 收费项目 → 组合收费设置」中添加</div>)
                : filteredGroups.map((group, groupIndex) => {
                  const openGroup = expanded.includes(group.key) || !!keyword.trim() || (expanded.length === 0 && groupIndex === 0);
                  return (
                    <div className="txp-group" key={group.key}>
                      <button type="button" className={`txp-group-head ${openGroup ? 'open' : ''}`} onClick={() => toggleGroup(group.key)}>
                        {openGroup ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                        <span>{group.name}</span>
                      </button>
                      {openGroup && (
                        group.items.length
                          ? group.items.map((item) => (
                            <button type="button" key={item.code} className="txp-item" onClick={() => addItem(item)} title={`添加 ${item.name}`}>
                              <span>{item.name}</span>
                              <em>¥{item.price}</em>
                            </button>
                          ))
                          : <div className="txp-group-empty">该分组暂无项目</div>
                      )}
                    </div>
                  );
                })}
            </div>
          </aside>

          <section className="txp-main">
            <div className="txp-table-scroll">
              <table className="txp-table">
                <thead>
                  <tr>
                    <th>牙位</th><th>处置名称</th><th>单价</th><th>数量</th><th>单位</th>
                    <th>单项折扣（%）</th><th>单项金额</th><th>单项应收</th><th>护士</th><th><i>*</i>医生</th><th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((item) => (
                    <tr key={item.key}>
                      <td className={`txp-tooth-cell${picker?.key === item.key ? ' active' : ''}`}>
                        <ToothQuadrantMap
                          teeth={parseTooth(item.tooth)}
                          title={item.tooth ? `已选牙位：${item.tooth}${item.region ? ` · ${item.region}` : ''}` : '点击选择牙位'}
                          onClick={(event) => {
                            const rect = event.currentTarget.getBoundingClientRect();
                            setPicker((before) => before?.key === item.key ? null : {
                              key: item.key,
                              x: Math.max(8, Math.min(rect.left, window.innerWidth - 428)),
                              y: Math.min(rect.bottom + 6, Math.max(8, window.innerHeight - 380)),
                            });
                          }}
                        />
                        {item.region && <em className="txp-tooth-region">{item.region}</em>}
                      </td>
                      <td className="txp-name">{item.name}</td>
                      <td className="txp-num">¥{money(item.price)}</td>
                      <td><input type="number" min={1} className="txp-input txp-input-num" value={item.quantity} onChange={(event) => patchItem(item.key, { quantity: Math.max(1, Number(event.target.value) || 1) })} /></td>
                      <td>{item.unit}</td>
                      <td><input type="number" min={0} max={100} className="txp-input txp-input-num" value={item.discount} onChange={(event) => patchItem(item.key, { discount: Math.min(100, Math.max(0, Number(event.target.value) || 0)) })} /></td>
                      <td className="txp-num">¥{money(item.price * item.quantity)}</td>
                      <td className="txp-num txp-num-strong">¥{money(item.price * item.quantity * item.discount / 100)}</td>
                      <td>
                        <select className="txp-input txp-input-select" value={item.nurseId} onChange={(event) => patchItem(item.key, { nurseId: event.target.value })}>
                          <option value="">—</option>
                          {nurses.map((user) => <option key={user.id} value={user.id}>{user.name}</option>)}
                        </select>
                      </td>
                      <td>
                        <select className="txp-input txp-input-select" value={item.dentistId} onChange={(event) => patchItem(item.key, { dentistId: event.target.value })}>
                          <option value="">—</option>
                          {dentists.map((user) => <option key={user.id} value={user.id}>{user.name}</option>)}
                        </select>
                      </td>
                      <td><button type="button" className="txp-remove" aria-label={`移除 ${item.name}`} onClick={() => removeItem(item.key)}><Trash2 size={13} /></button></td>
                    </tr>
                  ))}
                  {!items.length && (
                    <tr><td colSpan={11}>
                      <div className="txp-empty">
                        <span className="txp-empty-icon">&gt;_</span>
                        <p>暂无数据</p>
                      </div>
                    </td></tr>
                  )}
                </tbody>
              </table>
            </div>

            <div className="txp-coupons">
              <button type="button" className="active">项目抵扣券</button>
              <button type="button">现金券</button>
              <button type="button">折扣券</button>
            </div>

            <div className="txp-summary">
              <span className="txp-sum"><label><i>*</i>合计原价：</label><b>¥ {money(totals.original)}</b></span>
              <span className="txp-sum"><label><i>*</i>总计：</label><b>¥ {money(totals.single)}</b></span>
              <span className="txp-sum"><label><i>*</i>整单折扣(%)：</label><input type="number" min={0} max={100} value={wholeDiscount} onChange={(event) => setWholeDiscount(Math.min(100, Math.max(0, Number(event.target.value) || 0)))} /></span>
              <span className="txp-sum"><label><i>*</i>优惠金额：</label><b>¥ {money(totals.discountValue)}</b></span>
              {membership && totals.memberDiscountPercent < 100 && <span className="txp-sum txp-member-discount"><label>会员权益：</label><label className="member-discount-toggle"><input type="checkbox" checked={useMemberDiscount} onChange={(event) => setUseMemberDiscount(event.target.checked)} />{membership.planName} {totals.memberDiscountPercent}%</label>{totals.memberDiscountValue > 0 && <b>- ¥ {money(totals.memberDiscountValue)}</b>}</span>}
              <span className="txp-sum"><label><i>*</i>应收金额：</label><b className="txp-total">¥ {money(totals.receivable)}</b></span>
            </div>
          </section>
        </div>

        <footer className="txp-foot">
          <input className="txp-note" value={note} maxLength={200} onChange={(event) => setNote(event.target.value)} placeholder="备注  请输入备注，不超过200字" />
          {submitError && <span className="txp-submit-error" role="alert">{submitError}</span>}
          <div className="txp-foot-actions">
            <button type="button" className="txp-btn" onClick={onClose}>取消</button>
            {mode === 'TREAT' && <button type="button" className="txp-btn txp-btn-ghost" disabled={saving} onClick={() => submit(false)}><Check size={13} />保存</button>}
            {mode === 'CHARGE' && <button type="button" className="txp-btn txp-btn-primary" disabled={saving} onClick={() => submit(true)}>划价并收费</button>}
          </div>
        </footer>
      </div>

      {picker && (() => {
        const line = items.find((item) => item.key === picker.key);
        if (!line) return null;
        return <ToothPicker
          item={line}
          x={picker.x}
          y={picker.y}
          onApply={(tooth, region) => applyTooth(picker.key, tooth, region)}
          onSync={(tooth, region) => { syncTooth(tooth, region); toast('已把牙位同步到全部处置项目'); }}
        />;
      })()}
    </div>
  );
}

function ToothPicker({ item, x, y, onApply, onSync }: {
  item: LineItem;
  x: number;
  y: number;
  onApply: (tooth: string, region: string) => void;
  onSync: (tooth: string, region: string) => void;
}) {
  const [teeth, setTeeth] = useState<string[]>(() => parseTooth(item.tooth));
  const [region, setRegion] = useState(item.region);

  const update = (nextTeeth: string[], nextRegion: string) => {
    setTeeth(normalizeTeeth(nextTeeth));
    setRegion(nextRegion);
    onApply(normalizeTeeth(nextTeeth).join(','), nextRegion);
  };

  const toggleTooth = (code: string) => {
    update(teeth.includes(code) ? teeth.filter((item) => item !== code) : [...teeth, code], region);
  };

  const toggleRegion = (code: string) => {
    update(teeth, region.includes(code) ? region.replace(code, '') : `${region}${code}`);
  };

  return (
    <div className="txp-tooth-pop" style={{ left: x, top: y }}>
      <div className="txp-tooth-head">
        <span className="txp-tooth-mark" />
        <strong>{item.name}</strong>
        <em>¥ {item.price}</em>
      </div>
      <div className="txp-tooth-presets">
        {TOOTH_RANGES.map((range) => (
          <button type="button" key={range.label} onClick={() => update(toothRangeCodes(range), region)}>{range.label}</button>
        ))}
      </div>
      <div className="txp-tooth-chart">
        <ToothQuadrantChart value={teeth} onToggle={toggleTooth} />
      </div>
      <div className="txp-tooth-region-row">
        <span>区域：</span>
        {REGION_OPTIONS.map((option) => (
          <button key={option.code} type="button" className={region.includes(option.code) ? 'active' : ''} title={option.label} onClick={() => toggleRegion(option.code)}>{option.code}</button>
        ))}
      </div>
      <div className="txp-tooth-foot">
        <button type="button" onClick={() => update([], '')}>清除</button>
        <button type="button" onClick={() => onSync(normalizeTeeth(teeth).join(','), region)}>同步牙位</button>
      </div>
    </div>
  );
}
