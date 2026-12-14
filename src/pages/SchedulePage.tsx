import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  CalendarCheck, CalendarClock, CalendarDays, CalendarX, Check, ChevronDown,
  ChevronLeft, ChevronRight, Clock3, Plus, Trash2, UserCheck, UserRound,
} from 'lucide-react';
import { db } from '@/data/db';
import type { DoctorSchedule } from '@/domain/types';
import { useSession } from '@/services/session';
import {
  addDays, deleteDoctorSchedule, minutesOfTime, parseDateKey,
  saveDoctorSchedule, startOfWeek,
} from '@/services/scheduleService';
import { dateKeyLocal, todayLocal } from '@/services/id';
import { Button, ConfirmDialog, Modal, PageHeader, useToast } from '@/components/ui';
import { DateTimePicker } from '@/components/DateTimePicker';
import './schedule.css';

const WEEKDAY_LABELS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
const DEFAULT_PERIODS = [{ start: '08:30', end: '12:00' }, { start: '14:00', end: '17:30' }];
const DEFAULT_TIMELINE_START = 8 * 60;
const DEFAULT_TIMELINE_END = 20 * 60;

interface PeriodSummary {
  workDays: number;
  restDays: number;
  totalMinutes: number;
  appointments: number;
  scheduledDays: number;
  unscheduledDays: number;
}

type ViewMode = 'WEEK' | 'MONTH';

function periodMinutes(schedule?: DoctorSchedule): number {
  if (schedule?.status !== 'WORK') return 0;
  return schedule.periods.reduce((total, period) => {
    const start = minutesOfTime(period.start);
    const end = minutesOfTime(period.end);
    return total + (Number.isFinite(start) && Number.isFinite(end) ? Math.max(0, end - start) : 0);
  }, 0);
}

function formatHours(minutes: number): string {
  if (!minutes) return '0';
  const hours = minutes / 60;
  return Number.isInteger(hours) ? String(hours) : hours.toFixed(1);
}

function scheduleSummary(schedule?: DoctorSchedule): string {
  if (!schedule) return '未设置';
  if (schedule.status === 'REST') return '全天休息';
  if (!schedule.periods.length) return '未设置时段';
  return schedule.periods.map((period) => `${period.start}–${period.end}`).join(' / ');
}

function timeLabel(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

function timelineStyle(
  period: { start: string; end: string },
  timelineStart: number,
  timelineEnd: number,
) {
  const start = minutesOfTime(period.start);
  const end = minutesOfTime(period.end);
  const span = timelineEnd - timelineStart;
  const left = Math.max(0, start - timelineStart);
  const width = Math.max(0, Math.min(timelineEnd, end) - Math.max(timelineStart, start));
  return {
    left: `${(left / span) * 100}%`,
    width: `${(width / span) * 100}%`,
  };
}

interface EditorState {
  schedule?: DoctorSchedule;
  dentistId: string;
  workDate: string;
}

function weekRangeLabel(weekStart: string): string {
  const end = addDays(weekStart, 6);
  const startDate = parseDateKey(weekStart);
  const endDate = parseDateKey(end);
  const startYear = startDate.getFullYear();
  const endYear = endDate.getFullYear();
  return startYear === endYear
    ? `${startYear}年${startDate.getMonth() + 1}月${startDate.getDate()}日 — ${endDate.getMonth() + 1}月${endDate.getDate()}日`
    : `${startYear}年${startDate.getMonth() + 1}月${startDate.getDate()}日 — ${endYear}年${endDate.getMonth() + 1}月${endDate.getDate()}日`;
}

function dayNumber(value: string): number {
  return parseDateKey(value).getDate();
}

function startOfMonth(value: string): string {
  const date = parseDateKey(value);
  return dateKeyLocal(new Date(date.getFullYear(), date.getMonth(), 1, 12));
}

function addMonths(value: string, amount: number): string {
  const date = parseDateKey(value);
  return dateKeyLocal(new Date(date.getFullYear(), date.getMonth() + amount, 1, 12));
}

function monthRangeLabel(value: string): string {
  const date = parseDateKey(value);
  return `${date.getFullYear()}年${date.getMonth() + 1}月`;
}

function weekdayIndex(value: string): number {
  return (parseDateKey(value).getDay() + 6) % 7;
}

export function SchedulePage() {
  const { currentUser, users } = useSession();
  const { toast } = useToast();
  const dentists = useMemo(
    () => users.filter((user) => user.active && ['DENTIST', 'ADMIN'].includes(user.role)),
    [users],
  );
  const [viewMode, setViewMode] = useState<ViewMode>('WEEK');
  const [cursor, setCursor] = useState(() => todayLocal());
  const [dentistFilter, setDentistFilter] = useState('ALL');
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [status, setStatus] = useState<'WORK' | 'REST'>('WORK');
  const [periods, setPeriods] = useState(DEFAULT_PERIODS);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState<DoctorSchedule | null>(null);

  const periodStart = viewMode === 'WEEK' ? startOfWeek(cursor) : startOfMonth(cursor);
  const periodEnd = viewMode === 'WEEK'
    ? addDays(periodStart, 6)
    : dateKeyLocal(new Date(parseDateKey(periodStart).getFullYear(), parseDateKey(periodStart).getMonth() + 1, 0, 12));
  const dates = useMemo(() => {
    const count = viewMode === 'WEEK' ? 7 : dayNumber(periodEnd);
    return Array.from({ length: count }, (_, index) => addDays(periodStart, index));
  }, [periodEnd, periodStart, viewMode]);
  const periodUnit = viewMode === 'WEEK' ? '本周' : '本月';

  const schedules = useLiveQuery(async () => {
    const rows = await db.doctorSchedules.where('workDate').between(periodStart, periodEnd, true, true).toArray();
    return rows.filter((row) => !row.deletedAt);
  }, [periodStart, periodEnd], [] as DoctorSchedule[]);

  const encounters = useLiveQuery(() => db.encounters.toArray(), [], []);

  const scheduleMap = useMemo(() => {
    const map = new Map<string, DoctorSchedule>();
    schedules.forEach((schedule) => map.set(`${schedule.dentistId}|${schedule.workDate}`, schedule));
    return map;
  }, [schedules]);

  const appointmentCounts = useMemo(() => {
    const map = new Map<string, number>();
    encounters.forEach((encounter) => {
      if (encounter.deletedAt || encounter.status === 'CANCELLED') return;
      const date = dateKeyLocal(encounter.scheduledAt);
      if (date < periodStart || date > periodEnd) return;
      const key = `${encounter.dentistId}|${date}`;
      map.set(key, (map.get(key) ?? 0) + 1);
    });
    return map;
  }, [encounters, periodStart, periodEnd]);

  const visibleDentists = useMemo(
    () => dentistFilter === 'ALL' ? dentists : dentists.filter((user) => user.id === dentistFilter),
    [dentists, dentistFilter],
  );
  const today = todayLocal();

  const doctorSummaries = useMemo(() => {
    const result = new Map<string, PeriodSummary>();
    visibleDentists.forEach((dentist) => {
      const summary: PeriodSummary = {
        workDays: 0, restDays: 0, totalMinutes: 0, appointments: 0, scheduledDays: 0, unscheduledDays: 0,
      };
      dates.forEach((date) => {
        const schedule = scheduleMap.get(`${dentist.id}|${date}`);
        const count = appointmentCounts.get(`${dentist.id}|${date}`) ?? 0;
        summary.appointments += count;
        if (schedule) {
          summary.scheduledDays += 1;
          if (schedule.status === 'WORK') summary.workDays += 1;
          if (schedule.status === 'REST') summary.restDays += 1;
        } else if (count > 0) {
          summary.unscheduledDays += 1;
        }
        summary.totalMinutes += periodMinutes(schedule);
      });
      result.set(dentist.id, summary);
    });
    return result;
  }, [appointmentCounts, dates, scheduleMap, visibleDentists]);

  const periodTotals = useMemo(() => {
    const totals = { workDays: 0, restDays: 0, totalMinutes: 0, appointments: 0, unscheduledDays: 0 };
    doctorSummaries.forEach((summary) => {
      totals.workDays += summary.workDays;
      totals.restDays += summary.restDays;
      totals.totalMinutes += summary.totalMinutes;
      totals.appointments += summary.appointments;
      totals.unscheduledDays += summary.unscheduledDays;
    });
    return totals;
  }, [doctorSummaries]);

  const { timelineStart, timelineEnd } = useMemo(() => {
    let start = DEFAULT_TIMELINE_START;
    let end = DEFAULT_TIMELINE_END;
    visibleDentists.forEach((dentist) => {
      dates.forEach((date) => {
        const schedule = scheduleMap.get(`${dentist.id}|${date}`);
        if (schedule?.status !== 'WORK') return;
        schedule.periods.forEach((period) => {
          const periodStart = minutesOfTime(period.start);
          const periodEnd = minutesOfTime(period.end);
          if (Number.isFinite(periodStart)) start = Math.min(start, Math.floor(periodStart / 120) * 120);
          if (Number.isFinite(periodEnd)) end = Math.max(end, Math.ceil(periodEnd / 120) * 120);
        });
      });
    });
    return { timelineStart: start, timelineEnd: end };
  }, [dates, scheduleMap, visibleDentists]);

  const timelineTicks = useMemo(
    () => Array.from({ length: (timelineEnd - timelineStart) / 120 + 1 }, (_, index) => timelineStart + index * 120),
    [timelineEnd, timelineStart],
  );

  const openEditor = (dentistId: string, workDate: string, schedule?: DoctorSchedule) => {
    setEditor({ dentistId, workDate, schedule });
    setStatus(schedule?.status ?? 'WORK');
    setPeriods(schedule?.periods?.length ? schedule.periods.map((period) => ({ ...period })) : DEFAULT_PERIODS.map((period) => ({ ...period })));
    setNote(schedule?.note ?? '');
    setError('');
  };

  const openNew = () => {
    const dentistId = dentistFilter !== 'ALL' ? dentistFilter : dentists[0]?.id ?? '';
    openEditor(dentistId, today >= periodStart && today <= periodEnd ? today : periodStart);
  };

  const movePeriod = (direction: -1 | 1) => {
    setCursor(viewMode === 'WEEK'
      ? addDays(periodStart, direction * 7)
      : addMonths(periodStart, direction));
  };

  const goCurrentPeriod = () => setCursor(todayLocal());

  const switchView = (mode: ViewMode) => {
    setViewMode(mode);
    setViewMenuOpen(false);
  };

  const updatePeriod = (index: number, field: 'start' | 'end', value: string) => {
    setPeriods((current) => current.map((period, periodIndex) => periodIndex === index ? { ...period, [field]: value } : period));
  };

  const submit = async () => {
    if (!editor || !currentUser) return;
    setSaving(true);
    setError('');
    try {
      await saveDoctorSchedule({
        id: editor.schedule?.id,
        dentistId: editor.dentistId,
        workDate: editor.workDate,
        status,
        periods,
        note,
      }, currentUser.id);
      toast(editor.schedule ? '排班已更新' : '排班已保存');
      setEditor(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!deleting || !currentUser) return;
    try {
      await deleteDoctorSchedule(deleting.id, currentUser.id);
      toast('排班已删除');
      setDeleting(null);
      setEditor(null);
    } catch (err) {
      toast(err instanceof Error ? err.message : '删除失败');
    }
  };

  const copyPreviousWeek = async () => {
    if (!currentUser || viewMode !== 'WEEK') return;
    const sourceStart = addDays(periodStart, -7);
    const sourceEnd = addDays(periodEnd, -7);
    const previous = await db.doctorSchedules.where('workDate').between(sourceStart, sourceEnd, true, true).toArray();
    const active = previous.filter((row) => !row.deletedAt && (dentistFilter === 'ALL' || row.dentistId === dentistFilter));
    if (!active.length) {
      toast('上一周没有可复制的排班');
      return;
    }
    let copied = 0;
    for (const schedule of active) {
      const targetDate = addDays(schedule.workDate, 7);
      // 已存在的日期不覆盖，避免误改当前周已调整的班次。
      if (scheduleMap.has(`${schedule.dentistId}|${targetDate}`)) continue;
      await saveDoctorSchedule({
        dentistId: schedule.dentistId,
        workDate: targetDate,
        status: schedule.status,
        periods: schedule.periods,
        note: schedule.note,
      }, currentUser.id);
      copied += 1;
    }
    toast(copied ? `已复制 ${copied} 条排班，已有排班未覆盖` : '本周已有对应排班，未重复复制');
  };

  return (
    <div className="schedule-page">
      <PageHeader
        title="医生排班"
        description="按周查看具体时段，按月掌握整月出诊与休息安排。预约时会自动提示；休息或非排班时段仍允许急诊、加号等临时预约。"
        actions={<>
          {viewMode === 'WEEK' && <Button onClick={copyPreviousWeek}>复制上周</Button>}
          <Button variant="primary" icon={<Plus size={16} />} onClick={openNew}>新增排班</Button>
        </>}
      />

      <section className="schedule-card">
        <div className="schedule-toolbar">
          <div className="schedule-week-nav">
            <button type="button" className="schedule-icon-btn" aria-label={viewMode === 'WEEK' ? '上一周' : '上一月'} onClick={() => movePeriod(-1)}><ChevronLeft size={18} /></button>
            <div className="schedule-view-menu" onKeyDown={(event) => { if (event.key === 'Escape') setViewMenuOpen(false); }}>
              <button
                type="button"
                className={`schedule-period-btn ${viewMenuOpen ? 'is-open' : ''}`}
                aria-haspopup="menu"
                aria-expanded={viewMenuOpen}
                aria-controls="schedule-view-options"
                onClick={() => setViewMenuOpen((open) => !open)}
              >
                <CalendarDays size={15} />{periodUnit}排班<ChevronDown size={14} />
              </button>
              {viewMenuOpen && <>
                <button type="button" tabIndex={-1} className="schedule-menu-backdrop" aria-label="关闭视图切换" onClick={() => setViewMenuOpen(false)} />
                <div className="schedule-view-dropdown" id="schedule-view-options" role="menu" aria-label="选择排班视图">
                  <button type="button" role="menuitemradio" aria-checked={viewMode === 'WEEK'} onClick={() => switchView('WEEK')}>
                    <CalendarClock size={16} /><span><strong>周排班</strong><small>查看每天具体出诊时段</small></span>{viewMode === 'WEEK' && <Check size={15} />}
                  </button>
                  <button type="button" role="menuitemradio" aria-checked={viewMode === 'MONTH'} onClick={() => switchView('MONTH')}>
                    <CalendarDays size={16} /><span><strong>月排班</strong><small>掌握整月上班与休息安排</small></span>{viewMode === 'MONTH' && <Check size={15} />}
                  </button>
                </div>
              </>}
            </div>
            <button type="button" className="schedule-icon-btn" aria-label={viewMode === 'WEEK' ? '下一周' : '下一月'} onClick={() => movePeriod(1)}><ChevronRight size={18} /></button>
            {periodStart !== (viewMode === 'WEEK' ? startOfWeek(today) : startOfMonth(today)) && (
              <button type="button" className="schedule-today-btn" onClick={goCurrentPeriod}>回到{periodUnit}</button>
            )}
            <strong>{viewMode === 'WEEK' ? weekRangeLabel(periodStart) : monthRangeLabel(periodStart)}</strong>
          </div>
          <div className="schedule-filter">
            <span>医生</span>
            <select className="input" aria-label="筛选排班医生" value={dentistFilter} onChange={(event) => setDentistFilter(event.target.value)}>
              <option value="ALL">全部医生</option>
              {dentists.map((user) => <option key={user.id} value={user.id}>{user.name}</option>)}
            </select>
          </div>
        </div>

        <div className={`schedule-overview ${viewMode === 'MONTH' ? 'is-month' : ''}`} aria-label={`${periodUnit}排班概览`}>
          <div className="schedule-metric">
            <span className="schedule-metric-icon is-teal"><UserCheck size={18} /></span>
            <div><span>出诊安排</span><strong>{periodTotals.workDays}<small>个医生日</small></strong></div>
          </div>
          {viewMode === 'MONTH' && <div className="schedule-metric">
            <span className="schedule-metric-icon is-rose"><CalendarX size={18} /></span>
            <div><span>明确休息</span><strong>{periodTotals.restDays}<small>个医生日</small></strong></div>
          </div>}
          <div className="schedule-metric">
            <span className="schedule-metric-icon is-blue"><Clock3 size={18} /></span>
            <div><span>计划出诊工时</span><strong>{formatHours(periodTotals.totalMinutes)}<small>小时</small></strong></div>
          </div>
          <div className="schedule-metric">
            <span className="schedule-metric-icon is-violet"><CalendarCheck size={18} /></span>
            <div><span>{periodUnit}预约 / 就诊</span><strong>{periodTotals.appointments}<small>笔 · 不含已取消</small></strong></div>
          </div>
          <div className={`schedule-metric ${periodTotals.unscheduledDays ? 'has-warning' : ''}`}>
            <span className="schedule-metric-icon is-amber"><CalendarX size={18} /></span>
            <div><span>待补排班</span><strong>{periodTotals.unscheduledDays}<small>个医生日有预约未设置</small></strong></div>
          </div>
        </div>

        <div className={`schedule-period-scroll ${viewMode === 'MONTH' ? 'schedule-month-scroll' : 'schedule-week-scroll'}`}>
          {viewMode === 'WEEK' && <>
          <div className="schedule-week-grid" style={{ gridTemplateColumns: `190px repeat(7, minmax(122px, 1fr))` }}>
            <div className="schedule-corner"><CalendarClock size={16} /><span>医生 / 周概览</span></div>
            {dates.map((date, index) => {
              const appointmentTotal = visibleDentists.reduce(
                (total, dentist) => total + (appointmentCounts.get(`${dentist.id}|${date}`) ?? 0),
                0,
              );
              return (
                <div key={date} className={`schedule-date-head ${date === today ? 'is-today' : ''} ${index >= 5 ? 'is-weekend' : ''}`}>
                  <span className="schedule-date-line"><span>{WEEKDAY_LABELS[index]}</span><strong>{dayNumber(date)}</strong>{date === today && <em>今天</em>}</span>
                  {appointmentTotal > 0 && <small className="schedule-date-appointments">{appointmentTotal} 笔预约</small>}
                </div>
              );
            })}

            {visibleDentists.map((dentist) => {
              const summary = doctorSummaries.get(dentist.id)!;
              return (
                <div className="schedule-doctor-row" key={dentist.id} style={{ display: 'contents' }}>
                  <div className="schedule-doctor-cell">
                    <div className="schedule-doctor-identity">
                      <span className="schedule-avatar" style={{ background: dentist.color || '#e4f4f1' }}>{dentist.initials || dentist.name.slice(0, 1)}</span>
                      <div><strong>{dentist.name}</strong><span>{dentist.title || '接诊医生'}</span></div>
                    </div>
                    <div className="schedule-doctor-stats">
                      <span><b>{summary.workDays}</b> 天出诊</span>
                      <span><b>{formatHours(summary.totalMinutes)}</b> 小时</span>
                    </div>
                    <div className="schedule-week-strip" aria-label={`${dentist.name}本周七天排班状态`}>
                      {dates.map((date) => {
                        const schedule = scheduleMap.get(`${dentist.id}|${date}`);
                        const count = appointmentCounts.get(`${dentist.id}|${date}`) ?? 0;
                        const state = schedule?.status === 'WORK'
                          ? 'work'
                          : schedule?.status === 'REST'
                            ? 'rest'
                            : count > 0 ? 'warning' : 'empty';
                        return (
                          <i
                            key={date}
                            className={`is-${state} ${date === today ? 'is-today' : ''}`}
                            title={`${date}：${scheduleSummary(schedule)}${count ? `，预约 ${count} 笔` : ''}`}
                          />
                        );
                      })}
                    </div>
                    <div className="schedule-doctor-foot"><span>预约 {summary.appointments}</span><span>已排 {summary.scheduledDays}/7</span></div>
                  </div>
                  {dates.map((date, index) => {
                    const schedule = scheduleMap.get(`${dentist.id}|${date}`);
                    const count = appointmentCounts.get(`${dentist.id}|${date}`) ?? 0;
                    const isUnscheduledWithAppointments = !schedule && count > 0;
                    const label = `${dentist.name} ${date}，${scheduleSummary(schedule)}${schedule?.note ? `，备注：${schedule.note}` : ''}，预约 ${count} 笔。点击${schedule ? '编辑' : '新增'}排班`;
                    return (
                      <button
                        type="button"
                        key={date}
                        className={[
                          'schedule-day-cell',
                          date === today ? 'is-today' : '',
                          index >= 5 ? 'is-weekend' : '',
                          schedule?.status === 'REST' ? 'is-rest' : '',
                          schedule?.status === 'WORK' ? 'is-work' : '',
                          isUnscheduledWithAppointments ? 'is-unscheduled-alert' : '',
                        ].filter(Boolean).join(' ')}
                        onClick={() => openEditor(dentist.id, date, schedule)}
                        aria-label={label}
                        title={label}
                      >
                        <span className="schedule-cell-top">
                          {schedule ? (
                            <span className="schedule-cell-status">
                              <i />{schedule.status === 'REST' ? '休息' : '出诊'}
                            </span>
                          ) : <span className="schedule-cell-status is-empty" />}
                          {schedule?.status === 'WORK' && <em className="schedule-day-hours">{formatHours(periodMinutes(schedule))}h</em>}
                          {isUnscheduledWithAppointments && <em className="schedule-pending-tag">待补</em>}
                        </span>

                        {schedule?.status === 'WORK' ? (
                          <>
                            <span className="schedule-time-track" aria-hidden="true">
                              {timelineTicks.map((tick) => (
                                <i
                                  key={tick}
                                  className="schedule-track-grid"
                                  style={{ left: `${((tick - timelineStart) / (timelineEnd - timelineStart)) * 100}%` }}
                                />
                              ))}
                              {schedule.periods.map((period) => (
                                <b
                                  key={`${period.start}-${period.end}`}
                                  className="schedule-period-bar"
                                  style={timelineStyle(period, timelineStart, timelineEnd)}
                                />
                              ))}
                            </span>
                            <span className="schedule-period-list">
                              {schedule.periods.map((period) => (
                                <em key={`${period.start}-${period.end}`}>{period.start}<i>–</i>{period.end}</em>
                              ))}
                            </span>
                            {schedule.note && <span className="schedule-cell-note">{schedule.note}</span>}
                          </>
                        ) : schedule?.status === 'REST' ? (
                          <span className="schedule-rest-visual"><CalendarX size={17} /><span>{schedule.note || '全天休息'}</span></span>
                        ) : (
                          <span className={`schedule-empty ${count > 0 ? 'has-appointments' : ''}`}>
                            <Plus size={14} />{count > 0 ? '补充排班' : '点击安排'}
                          </span>
                        )}

                        <span className={`schedule-appt-count ${count > 0 ? 'has-count' : ''}`}>
                          {count > 0 ? <><CalendarCheck size={12} />预约 {count}</> : ''}
                        </span>
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </div>
          </>}

          {viewMode === 'MONTH' && <>
            <div className="schedule-month-grid" style={{ gridTemplateColumns: `190px repeat(${dates.length}, minmax(27px, 1fr))` }}>
              <div className="schedule-corner schedule-month-corner"><CalendarDays size={16} /><span>医生 / 月度安排</span></div>
              {dates.map((date) => {
                const index = weekdayIndex(date);
                const appointmentTotal = visibleDentists.reduce(
                  (total, dentist) => total + (appointmentCounts.get(`${dentist.id}|${date}`) ?? 0),
                  0,
                );
                return (
                  <div
                    key={date}
                    className={[
                      'schedule-month-date-head',
                      date === today ? 'is-today' : '',
                      index >= 5 ? 'is-weekend' : '',
                      index === 0 && dayNumber(date) > 1 ? 'is-week-start' : '',
                    ].filter(Boolean).join(' ')}
                    title={`${date} ${WEEKDAY_LABELS[index]}${appointmentTotal ? `，共 ${appointmentTotal} 笔预约 / 就诊` : ''}`}
                  >
                    <span>{WEEKDAY_LABELS[index]}</span>
                    <strong>{dayNumber(date)}</strong>
                    {appointmentTotal > 0 && <i className="schedule-month-date-dot" />}
                  </div>
                );
              })}

              {visibleDentists.map((dentist) => {
                const summary = doctorSummaries.get(dentist.id)!;
                const progress = Math.round((summary.scheduledDays / dates.length) * 100);
                return (
                  <div className="schedule-month-doctor-row" key={dentist.id} style={{ display: 'contents' }}>
                    <div className={`schedule-doctor-cell schedule-month-doctor-cell ${dentist.id === visibleDentists[visibleDentists.length - 1]?.id ? 'is-last-row' : ''}`}>
                      <div className="schedule-doctor-identity">
                        <span className="schedule-avatar" style={{ background: dentist.color || '#e4f4f1' }}>{dentist.initials || dentist.name.slice(0, 1)}</span>
                        <div><strong>{dentist.name}</strong><span>{dentist.title || '接诊医生'}</span></div>
                      </div>
                      <div className="schedule-doctor-stats">
                        <span><b>{summary.workDays}</b> 天班</span>
                        <span><b>{summary.restDays}</b> 天休</span>
                        <span><b>{formatHours(summary.totalMinutes)}</b> h</span>
                      </div>
                      <div className="schedule-month-progress" title={`本月已设置 ${summary.scheduledDays}/${dates.length} 天`}>
                        <i style={{ width: `${progress}%` }} />
                      </div>
                      <div className="schedule-doctor-foot"><span>已排 {summary.scheduledDays}/{dates.length}</span><span>预约 {summary.appointments}</span></div>
                    </div>
                    {dates.map((date) => {
                      const schedule = scheduleMap.get(`${dentist.id}|${date}`);
                      const count = appointmentCounts.get(`${dentist.id}|${date}`) ?? 0;
                      const unscheduledWithAppointments = !schedule && count > 0;
                      const state = schedule?.status === 'WORK'
                        ? 'work'
                        : schedule?.status === 'REST' ? 'rest' : unscheduledWithAppointments ? 'warning' : 'empty';
                      const label = `${dentist.name} ${date} ${WEEKDAY_LABELS[weekdayIndex(date)]}，${scheduleSummary(schedule)}${schedule?.note ? `，备注：${schedule.note}` : ''}，预约 / 就诊 ${count} 笔。点击${schedule ? '编辑' : '新增'}排班`;
                      return (
                        <button
                          type="button"
                          key={date}
                          className={[
                            'schedule-month-cell',
                            dentist.id === visibleDentists[visibleDentists.length - 1]?.id ? 'is-last-row' : '',
                            `is-${state}`,
                            date === today ? 'is-today' : '',
                            weekdayIndex(date) >= 5 ? 'is-weekend' : '',
                            weekdayIndex(date) === 0 && dayNumber(date) > 1 ? 'is-week-start' : '',
                          ].filter(Boolean).join(' ')}
                          onClick={() => openEditor(dentist.id, date, schedule)}
                          aria-label={label}
                          title={label}
                        >
                          <span className={`schedule-month-status is-${state}`}>
                            {schedule?.status === 'WORK' ? '班' : schedule?.status === 'REST' ? '休' : unscheduledWithAppointments ? '待补' : <Plus size={13} />}
                          </span>
                          {count > 0 && <small className="schedule-month-appt"><CalendarCheck size={9} aria-hidden="true" />{count}</small>}
                        </button>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </>}
          {!visibleDentists.length && <div className="schedule-no-doctor"><UserRound size={24} /><span>暂无可排班医生，请先在人事管理中添加医生账号。</span></div>}
        </div>
        <div className="schedule-legend">
          <span><i className="legend-dot work" />{viewMode === 'MONTH' ? '班 · 已设出诊' : '出诊'}</span>
          <span><i className="legend-dot rest" />{viewMode === 'MONTH' ? '休 · 明确休息' : '休息'}</span>
          <span><i className="legend-dot empty" />未设置</span>
          <span><i className="legend-dot warning" />有预约待补排班</span>
          {viewMode === 'WEEK' && <span className="schedule-legend-scale">时段条按 {timeLabel(timelineStart)}–{timeLabel(timelineEnd)} 时间比例显示</span>}
          <span className="schedule-legend-tip">{viewMode === 'MONTH' ? '悬停查看时间，点击日期精细调整' : '点击日期格子新增或调整'}</span>
        </div>
      </section>

      <Modal
        open={!!editor}
        onClose={() => setEditor(null)}
        title={editor?.schedule ? '编辑排班' : '新增排班'}
        description="同一天每位医生保留一条排班；可设置多个出诊时段。"
        width={540}
        footer={<>
          {editor?.schedule && <Button variant="danger" className="schedule-delete-btn" onClick={() => setDeleting(editor.schedule!)}><Trash2 size={15} />删除</Button>}
          <Button onClick={() => setEditor(null)}>取消</Button>
          <Button variant="primary" loading={saving} onClick={submit}>保存排班</Button>
        </>}
      >
        {editor && <div className="schedule-form">
          {error && <div className="schedule-form-error">{error}</div>}
          <div className="schedule-form-grid">
            <label className="field">
              <span className="field-label">医生<em>*</em></span>
              <select className="input" value={editor.dentistId} onChange={(event) => setEditor({ ...editor, dentistId: event.target.value })}>
                <option value="">请选择医生</option>
                {dentists.map((user) => <option key={user.id} value={user.id}>{user.name} · {user.title}</option>)}
              </select>
            </label>
            <label className="field">
              <span className="field-label">排班日期<em>*</em></span>
              <DateTimePicker trigger="input" className="input" value={editor.workDate} onChange={(next) => setEditor({ ...editor, workDate: next })} />
            </label>
          </div>

          <div className="schedule-type-switch">
            <button type="button" className={status === 'WORK' ? 'active work' : ''} onClick={() => setStatus('WORK')}><Clock3 size={15} />出诊</button>
            <button type="button" className={status === 'REST' ? 'active rest' : ''} onClick={() => setStatus('REST')}>休息</button>
          </div>

          {status === 'WORK' ? (
            <div className="schedule-period-editor">
              <div className="schedule-period-title"><span>出诊时段</span><button type="button" onClick={() => setPeriods((current) => [...current, { start: '18:00', end: '20:00' }])}><Plus size={14} />添加时段</button></div>
              {periods.map((period, index) => (
                <div className="schedule-period-row" key={index}>
                  <span className="schedule-period-index">{index + 1}</span>
                  <input type="time" className="input" aria-label={`第${index + 1}段开始时间`} value={period.start} onChange={(event) => updatePeriod(index, 'start', event.target.value)} />
                  <span className="schedule-time-line">至</span>
                  <input type="time" className="input" aria-label={`第${index + 1}段结束时间`} value={period.end} onChange={(event) => updatePeriod(index, 'end', event.target.value)} />
                  <button type="button" className="schedule-remove-period" aria-label={`删除第${index + 1}段时段`} disabled={periods.length === 1} onClick={() => setPeriods((current) => current.filter((_, periodIndex) => periodIndex !== index))}><Trash2 size={15} /></button>
                </div>
              ))}
              <div className="schedule-period-hint">例如上午 08:30–12:00，下午 14:00–17:30；时段之间不能重叠。</div>
            </div>
          ) : (
            <div className="schedule-rest-tip">当天标记为休息。预约该医生时会显示提醒，但急诊、加号仍可继续保存。</div>
          )}

          <label className="field">
            <span className="field-label">排班备注</span>
            <textarea className="textarea" value={note} onChange={(event) => setNote(event.target.value)} placeholder="如：外出开会、急诊值班、仅上午出诊（选填）" maxLength={120} />
          </label>
        </div>}
      </Modal>

      <ConfirmDialog
        open={!!deleting}
        title="删除这条排班？"
        confirmText="确认删除"
        danger
        onClose={() => setDeleting(null)}
        onConfirm={remove}
      >
        将删除 <strong>{deleting?.workDate}</strong> {users.find((user) => user.id === deleting?.dentistId)?.name} 的排班记录。已有预约不会被取消，也不会受影响。
      </ConfirmDialog>
    </div>
  );
}
