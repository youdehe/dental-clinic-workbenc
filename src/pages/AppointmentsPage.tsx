import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  CalendarClock, CalendarDays, Check, ChevronDown, ChevronLeft, ChevronRight, ChevronUp,
  Clock3, FileText, List, Phone, Play, Plus, Search, UserRound, XCircle,
} from 'lucide-react';
import { db } from '@/data/db';
import type { Encounter, EncounterStatus } from '@/domain/types';
import { ENCOUNTER_STATUS, VISIT_TYPE_LABELS } from '@/domain/labels';
import { ageFromBirthDate, dateKeyLocal, formatDate, formatTime, nowIso, todayLocal } from '@/services/id';
import { saveEncounter, updateEncounterStatus } from '@/services/patientService';
import { summarizeAppointmentStatuses } from '@/services/appointmentStatusService';
import {
  adjustAppointmentSchedule, APPOINTMENT_DRAG_STEP_MINUTES, calculateDragTimes,
  findAppointmentConflicts, snapAppointmentMinutes, type AppointmentDragMode,
} from '@/services/appointmentBoardService';
import { useSession } from '@/services/session';
import { Badge, Button, ConfirmDialog, EmptyState, Modal, PageHeader, useToast } from '@/components/ui';
import femaleAvatar from '@/assets/patient-female.png';
import maleAvatar from '@/assets/patient-male.png';
import { AppointmentDrawer } from '@/components/AppointmentDrawer';
import { RecordDrawer } from '@/components/RecordDrawer';
import { DateTimePicker } from '@/components/DateTimePicker';

const SLOT_MINUTES = 15;
const SLOT_HEIGHT = 36;
const DEFAULT_START = 8 * 60;
const DEFAULT_END = 20 * 60;
const WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
type CalendarStatus = 'BOOKED' | 'CONFIRMED' | 'ARRIVED' | 'IN_PROGRESS' | 'COMPLETED' | 'LEFT';
type BoardSource = 'APPOINTMENTS' | 'REGISTRATIONS';
const STATUS_ORDER: Array<{ key: CalendarStatus; label: string; tone: string }> = [
  { key: 'BOOKED', label: '已预约', tone: 'orange' },
  { key: 'CONFIRMED', label: '已确认', tone: 'blue' },
  { key: 'ARRIVED', label: '已到店', tone: 'yellow' },
  { key: 'IN_PROGRESS', label: '治疗中', tone: 'red' },
  { key: 'COMPLETED', label: '治疗完成', tone: 'green' },
  { key: 'LEFT', label: '已离店', tone: 'gray' },
];
const BOARD_SOURCE_OPTIONS: Array<{ key: BoardSource; label: string }> = [
  { key: 'APPOINTMENTS', label: '包含预约' },
  { key: 'REGISTRATIONS', label: '包含挂号' },
];

function parseDateKey(value: string) {
  const [year, month, day] = value.split('-').map(Number);
  return new Date(year, month - 1, day, 12, 0, 0, 0);
}

function toDateKey(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function addDays(value: string, amount: number) {
  const date = parseDateKey(value);
  date.setDate(date.getDate() + amount);
  return toDateKey(date);
}

function startOfWeek(value: string) {
  const date = parseDateKey(value);
  const offset = (date.getDay() + 6) % 7;
  return addDays(value, -offset);
}

function dateKeyOfIso(value: string) {
  return dateKeyLocal(value);
}

type CalendarHoliday = {
  period: string;
  name?: string;
  status: 'REST' | 'WORK';
};

// 国务院办公厅公布的 2026、2027 年节假日安排。仅用于月历提示，不自动改变门诊排班。
const HOLIDAY_PERIODS: Array<{ start: string; end: string; period: string }> = [
  { start: '2026-01-01', end: '2026-01-03', period: '元旦' },
  { start: '2026-02-15', end: '2026-02-23', period: '春节' },
  { start: '2026-04-04', end: '2026-04-06', period: '清明节' },
  { start: '2026-05-01', end: '2026-05-05', period: '劳动节' },
  { start: '2026-06-19', end: '2026-06-21', period: '端午节' },
  { start: '2026-09-25', end: '2026-09-27', period: '中秋节' },
  { start: '2026-10-01', end: '2026-10-07', period: '国庆节' },
  { start: '2027-01-01', end: '2027-01-03', period: '元旦' },
  { start: '2027-02-05', end: '2027-02-13', period: '春节' },
  { start: '2027-04-03', end: '2027-04-05', period: '清明节' },
  { start: '2027-05-01', end: '2027-05-05', period: '劳动节' },
  { start: '2027-06-09', end: '2027-06-09', period: '端午节' },
  { start: '2027-09-15', end: '2027-09-15', period: '中秋节' },
  { start: '2027-10-01', end: '2027-10-07', period: '国庆节' },
];

const HOLIDAY_NAMES: Record<string, string> = {
  '2026-01-01': '元旦节', '2026-02-16': '除夕', '2026-02-17': '春节',
  '2026-04-05': '清明节', '2026-05-01': '劳动节', '2026-06-19': '端午节',
  '2026-09-25': '中秋节', '2026-10-01': '国庆节',
  '2027-01-01': '元旦节', '2027-02-05': '除夕', '2027-02-06': '春节',
  '2027-04-05': '清明节', '2027-05-01': '劳动节', '2027-06-09': '端午节',
  '2027-09-15': '中秋节', '2027-10-01': '国庆节',
};

const MAKEUP_WORKDAYS: Record<string, string> = {
  '2026-01-04': '元旦调休上班', '2026-02-14': '春节调休上班', '2026-02-28': '春节调休上班',
  '2026-05-09': '劳动节调休上班', '2026-09-20': '国庆节调休上班', '2026-10-10': '国庆节调休上班',
  '2027-01-31': '春节调休上班', '2027-02-14': '春节调休上班', '2027-05-08': '劳动节调休上班',
  '2027-09-26': '国庆节调休上班', '2027-10-09': '国庆节调休上班',
};

const CALENDAR_HOLIDAYS = new Map<string, CalendarHoliday>();
HOLIDAY_PERIODS.forEach(({ start, end, period }) => {
  for (let date = start; date <= end; date = addDays(date, 1)) {
    CALENDAR_HOLIDAYS.set(date, { period, name: HOLIDAY_NAMES[date], status: 'REST' });
  }
});
Object.entries(MAKEUP_WORKDAYS).forEach(([date, period]) => {
  CALENDAR_HOLIDAYS.set(date, { period, status: 'WORK' });
});

const LUNAR_FORMATTER = new Intl.DateTimeFormat('zh-CN-u-ca-chinese', { month: 'numeric', day: 'numeric' });
const LUNAR_MONTHS = ['', '正月', '二月', '三月', '四月', '五月', '六月', '七月', '八月', '九月', '十月', '冬月', '腊月'];
const LUNAR_DAYS = ['', '初一', '初二', '初三', '初四', '初五', '初六', '初七', '初八', '初九', '初十', '十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九', '二十', '廿一', '廿二', '廿三', '廿四', '廿五', '廿六', '廿七', '廿八', '廿九', '三十'];
const CHINESE_NUMBERS = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
const SOLAR_TERM_NAMES = ['小寒', '大寒', '立春', '雨水', '惊蛰', '春分', '清明', '谷雨', '立夏', '小满', '芒种', '夏至', '小暑', '大暑', '立秋', '处暑', '白露', '秋分', '寒露', '霜降', '立冬', '小雪', '大雪', '冬至'];
const SOLAR_TERM_MINUTES = [0, 21208, 42467, 63836, 85337, 107014, 128867, 150921, 173149, 195551, 218072, 240693, 263343, 285989, 308563, 331033, 353350, 375494, 397447, 419210, 440795, 462224, 483532, 504758];
const SOLAR_FESTIVALS: Record<string, string> = {
  '01-01': '元旦节', '01-10': '中国人民警察节', '02-14': '情人节', '03-08': '妇女节',
  '03-12': '植树节', '04-01': '愚人节', '05-01': '劳动节', '05-04': '青年节',
  '06-01': '儿童节', '07-01': '建党节', '08-01': '建军节', '09-10': '教师节',
  '10-01': '国庆节', '12-02': '全国交通安全日', '12-04': '国家宪法日',
  '12-13': '南京大屠杀死难者国家公祭日',
};
const LUNAR_FESTIVALS: Record<string, string> = {
  '1-1': '春节', '1-15': '元宵节', '2-2': '龙抬头', '5-5': '端午节',
  '7-7': '七夕节', '7-15': '中元节', '8-15': '中秋节', '9-9': '重阳节',
  '12-8': '腊八节', '12-23': '北方小年', '12-24': '南方小年',
};

function solarTermDay(year: number, index: number) {
  const timestamp = Date.UTC(1900, 0, 6, 2, 5) + 31556925974.7 * (year - 1900) + SOLAR_TERM_MINUTES[index] * 60000;
  return new Date(timestamp).getUTCDate();
}

function solarTermName(date: string) {
  const [year, month, day] = date.split('-').map(Number);
  const index = (month - 1) * 2 + (day > 15 ? 1 : 0);
  return solarTermDay(year, index) === day ? SOLAR_TERM_NAMES[index] : undefined;
}

function nineDaysLabel(date: string) {
  const year = Number(date.slice(0, 4));
  let winterSolstice = `${year}-12-${String(solarTermDay(year, 23)).padStart(2, '0')}`;
  if (date < winterSolstice) winterSolstice = `${year - 1}-12-${String(solarTermDay(year - 1, 23)).padStart(2, '0')}`;
  const elapsed = Math.round((parseDateKey(date).getTime() - parseDateKey(winterSolstice).getTime()) / 86400000);
  return elapsed > 0 && elapsed <= 80 && elapsed % 9 === 0 ? `${CHINESE_NUMBERS[elapsed / 9 + 1]}九天` : undefined;
}

function lunarDate(date: string) {
  const parts = LUNAR_FORMATTER.formatToParts(parseDateKey(date));
  const monthPart = parts.find((part) => part.type === 'month')?.value ?? '';
  return {
    month: Number(monthPart.replace('闰', '')),
    day: Number(parts.find((part) => part.type === 'day')?.value),
    leap: monthPart.startsWith('闰'),
  };
}

function calendarDayInfo(date: string) {
  const lunar = lunarDate(date);
  const lunarFestival = lunar.leap ? undefined : LUNAR_FESTIVALS[`${lunar.month}-${lunar.day}`];
  const festival = HOLIDAY_NAMES[date] ?? SOLAR_FESTIVALS[date.slice(5)] ?? lunarFestival;
  if (festival) return { label: festival, kind: 'festival' };
  const term = solarTermName(date);
  if (term) return { label: term, kind: 'term' };
  const nineDays = nineDaysLabel(date);
  if (nineDays) return { label: nineDays, kind: 'term' };
  return {
    label: lunar.day === 1 ? `${lunar.leap ? '闰' : ''}${LUNAR_MONTHS[lunar.month]}` : LUNAR_DAYS[lunar.day],
    kind: 'lunar',
  };
}

function minutesOfDay(value: string) {
  const date = new Date(value);
  return date.getHours() * 60 + date.getMinutes();
}

function formatMinutes(minutes: number) {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

function dateTimeInput(value: string, minutes: number) {
  const date = parseDateKey(value);
  date.setHours(0, 0, 0, 0);
  date.setMinutes(minutes);
  const pad = (number: number) => String(number).padStart(2, '0');
  return `${toDateKey(date)}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function longDateLabel(value: string) {
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric', month: 'long', day: 'numeric', weekday: 'short',
  }).format(parseDateKey(value));
}

function shortDateLabel(value: string) {
  return new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', weekday: 'short' }).format(parseDateKey(value));
}

interface TimedEncounter {
  encounter: Encounter;
  start: number;
  end: number;
}

interface PositionedEncounter extends TimedEncounter {
  lane: number;
  lanes: number;
}

interface AppointmentDragState {
  id: string;
  mode: AppointmentDragMode;
  columnKey: string;
  date: string;
  dentistId?: string;
  start: number;
  end: number;
  durationMinutes: number;
  moved: boolean;
  conflictCount: number;
  invalidReason?: string;
}

/** 将同一医生、同一时段的重叠预约分配到并排轨道，避免相互遮挡。 */
function layoutColumn(items: Encounter[]): PositionedEncounter[] {
  const timed: TimedEncounter[] = items.map((encounter) => {
    const start = minutesOfDay(encounter.scheduledAt);
    return { encounter, start, end: start + Math.max(15, encounter.durationMinutes ?? 30) };
  }).sort((a, b) => a.start - b.start || a.end - b.end);

  const clusters: TimedEncounter[][] = [];
  let cluster: TimedEncounter[] = [];
  let clusterEnd = -1;
  timed.forEach((item) => {
    if (cluster.length && item.start >= clusterEnd) {
      clusters.push(cluster);
      cluster = [];
      clusterEnd = -1;
    }
    cluster.push(item);
    clusterEnd = Math.max(clusterEnd, item.end);
  });
  if (cluster.length) clusters.push(cluster);

  return clusters.flatMap((group) => {
    const laneEnds: number[] = [];
    const assigned = group.map((item) => {
      let lane = laneEnds.findIndex((end) => end <= item.start);
      if (lane < 0) {
        lane = laneEnds.length;
        laneEnds.push(item.end);
      } else {
        laneEnds[lane] = item.end;
      }
      return { ...item, lane };
    });
    const lanes = laneEnds.length;
    return assigned.map((item) => ({ ...item, lanes }));
  });
}

function calendarStatusOf(encounter: Encounter): CalendarStatus | null {
  if (encounter.status === 'CANCELLED') return null;
  if (encounter.leftAt) return 'LEFT';
  if (encounter.status === 'BOOKED') return encounter.confirmedAt ? 'CONFIRMED' : 'BOOKED';
  return encounter.status;
}

function encounterStatusLabel(encounter: Encounter) {
  if (encounter.leftAt) return '已离店';
  if (encounter.status === 'BOOKED' && encounter.confirmedAt) return '已确认';
  return ENCOUNTER_STATUS[encounter.status].label;
}

export function AppointmentsPage() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { currentUser } = useSession();
  const { toast } = useToast();
  const encounters = useLiveQuery(() => db.encounters.toArray(), [], []) ?? [];
  const receivables = useLiveQuery(() => db.receivables.toArray(), [], []) ?? [];
  const patients = useLiveQuery(() => db.patients.toArray(), [], []) ?? [];
  const users = useLiveQuery(() => db.users.toArray(), [], []) ?? [];

  const requestedInitialDate = params.get('date');
  const initialDate = requestedInitialDate === 'today'
    ? todayLocal()
    : requestedInitialDate && /^\d{4}-\d{2}-\d{2}$/.test(requestedInitialDate) && !Number.isNaN(parseDateKey(requestedInitialDate).getTime())
      ? requestedInitialDate
      : todayLocal();
  const [selectedDate, setSelectedDate] = useState(initialDate);
  const [monthCursor, setMonthCursor] = useState(initialDate.slice(0, 7));
  const [view, setView] = useState<'day' | 'week'>('day');
  const [dentistFilter, setDentistFilter] = useState('ALL');
  const [keyword, setKeyword] = useState('');
  const patientIdFromQuery = params.get('patientId');
  const [patientQueryId, setPatientQueryId] = useState<string | null>(patientIdFromQuery);
  const [hiddenStatuses, setHiddenStatuses] = useState<Set<CalendarStatus>>(() => new Set());
  const [boardSources, setBoardSources] = useState<Record<BoardSource, boolean>>({ APPOINTMENTS: true, REGISTRATIONS: true });
  const [openSections, setOpenSections] = useState({ board: true, status: true });
  const [formOpen, setFormOpen] = useState(false);
  const [createPreset, setCreatePreset] = useState<{
    scheduledAt: string; dentistId?: string; patientId?: string;
    status?: Encounter['status']; visitType?: Encounter['visitType'];
    durationMinutes?: number; treatmentTags?: string[];
  } | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [recordEncounter, setRecordEncounter] = useState<Encounter | null>(null);
  const [editing, setEditing] = useState<Encounter | null>(null);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [detailSaving, setDetailSaving] = useState(false);
  const [drag, setDrag] = useState<AppointmentDragState | null>(null);
  const dragInfo = useRef<{
    encounter: Encounter;
    mode: AppointmentDragMode;
    startX: number;
    startY: number;
    startScrollTop: number;
    pointerX: number;
    pointerY: number;
    originColumnKey: string;
    latest: AppointmentDragState | null;
  } | null>(null);
  const suppressClick = useRef(false);
  const columnsRef = useRef<Array<{ key: string; date: string; dentistId?: string }>>([]);
  const encountersRef = useRef(encounters);
  const viewRef = useRef(view);
  const rangeRef = useRef({ start: DEFAULT_START, end: DEFAULT_END });
  const scrollRef = useRef<HTMLDivElement>(null);
  const [scrollState, setScrollState] = useState({ left: false, right: false });
  const [nowMinutes, setNowMinutes] = useState(() => {
    const d = new Date();
    return d.getHours() * 60 + d.getMinutes();
  });

  useEffect(() => {
    const tick = () => {
      const d = new Date();
      setNowMinutes(d.getHours() * 60 + d.getMinutes());
    };
    const timer = setInterval(tick, 30000);
    return () => clearInterval(timer);
  }, []);

  const patientMap = useMemo(() => new Map(patients.map((patient) => [patient.id, patient])), [patients]);
  const userMap = useMemo(() => new Map(users.map((user) => [user.id, user])), [users]);
  const dentists = useMemo(() => users.filter((user) =>
    ['DENTIST', 'ADMIN'].includes(user.role) &&
    (user.active || encounters.some((encounter) => encounter.dentistId === user.id)),
  ), [users, encounters]);

  const keywordValue = keyword.trim().toLowerCase();
  // 从今日就诊的“已有预约”圆点进入时，仅显示该患者的预约。
  useEffect(() => {
    if (!patientIdFromQuery || patientMap.size === 0) return;
    const patient = patientMap.get(patientIdFromQuery);
    if (patient) {
      setKeyword(patient.name);
      setPatientQueryId(patientIdFromQuery);
      const nextDate = encounters
        .filter((encounter) => encounter.patientId === patientIdFromQuery && encounter.status === 'BOOKED')
        .sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt))[0];
      if (nextDate) changeDate(dateKeyOfIso(nextDate.scheduledAt));
    }
    if (params.has('patientId')) {
      params.delete('patientId');
      setParams(params, { replace: true });
    }
  }, [patientIdFromQuery, patientMap]);
  const dentistAndKeywordMatches = useMemo(() => encounters.filter((encounter) => {
    if (dentistFilter !== 'ALL' && encounter.dentistId !== dentistFilter) return false;
    if (patientQueryId && encounter.patientId !== patientQueryId) return false;
    if (keywordValue) {
      const patient = patientMap.get(encounter.patientId);
      const haystack = [patient?.name, patient?.chartNo, patient?.phone, encounter.chiefComplaint]
        .filter(Boolean).join(' ').toLowerCase();
      if (!haystack.includes(keywordValue)) return false;
    }
    return true;
  }), [encounters, dentistFilter, keywordValue, patientMap, patientQueryId]);

  const visibleEncounters = useMemo(() => dentistAndKeywordMatches.filter((encounter) => {
    const source: BoardSource = encounter.registeredAt ? 'REGISTRATIONS' : 'APPOINTMENTS';
    if (!boardSources[source]) return false;
    const status = calendarStatusOf(encounter);
    return status !== null && !hiddenStatuses.has(status);
  }), [dentistAndKeywordMatches, boardSources, hiddenStatuses]);

  const countsByDate = useMemo(() => {
    const counts = new Map<string, number>();
    visibleEncounters.forEach((encounter) => {
      const key = dateKeyOfIso(encounter.scheduledAt);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    });
    return counts;
  }, [visibleEncounters]);

  const weekStart = startOfWeek(selectedDate);
  const weekDays = useMemo(() => Array.from({ length: 7 }, (_, index) => addDays(weekStart, index)), [weekStart]);
  const visibleDates = view === 'day' ? [selectedDate] : weekDays;

  const scheduleEncounters = useMemo(() => visibleEncounters.filter((encounter) =>
    visibleDates.includes(dateKeyOfIso(encounter.scheduledAt))), [visibleEncounters, visibleDates]);

  const stats = useMemo(() => {
    const dayItems = dentistAndKeywordMatches.filter((encounter) =>
      dateKeyOfIso(encounter.scheduledAt) === selectedDate);
    const summary = summarizeAppointmentStatuses(dayItems);
    const activeItems = dayItems.filter((encounter) => encounter.status !== 'CANCELLED' && !encounter.deletedAt);
    return {
      ...summary,
      total: summary.valid,
      newCount: activeItems.filter((encounter) => encounter.visitType === 'NEW').length,
      followUp: activeItems.filter((encounter) => ['FOLLOW_UP', 'HYGIENE'].includes(encounter.visitType)).length,
      arrived: activeItems.filter((encounter) => ['ARRIVED', 'IN_PROGRESS'].includes(encounter.status)).length,
    };
  }, [dentistAndKeywordMatches, selectedDate]);

  const columns = view === 'day'
    ? dentists.filter((dentist) => dentistFilter === 'ALL' || dentist.id === dentistFilter)
      .map((dentist) => ({
        key: dentist.id,
        date: selectedDate,
        dentistId: dentist.id as string | undefined,
        title: dentist.name,
        subtitle: dentist.title,
      }))
    : weekDays.map((date) => ({
      key: date,
      date,
      dentistId: dentistFilter === 'ALL' ? undefined : dentistFilter,
      title: shortDateLabel(date),
      subtitle: dentistFilter === 'ALL' ? '全部门诊医生' : userMap.get(dentistFilter)?.name ?? '',
    }));

  const columnItems = columns.map((column) => scheduleEncounters.filter((encounter) =>
    dateKeyOfIso(encounter.scheduledAt) === column.date &&
    (view === 'week' || encounter.dentistId === column.dentistId)));
  columnsRef.current = columns;
  encountersRef.current = encounters;
  viewRef.current = view;

  const allTimed = columnItems.flat().map((encounter) => {
    const start = minutesOfDay(encounter.scheduledAt);
    return { start, end: start + Math.max(15, encounter.durationMinutes ?? 30) };
  });
  const baseRangeStart = Math.max(0, Math.min(DEFAULT_START, ...allTimed.map((item) => Math.floor(item.start / SLOT_MINUTES) * SLOT_MINUTES)));
  const baseRangeEnd = Math.min(24 * 60, Math.max(DEFAULT_END, ...allTimed.map((item) => Math.ceil(item.end / SLOT_MINUTES) * SLOT_MINUTES)));
  const rangeStart = drag ? Math.max(0, Math.min(baseRangeStart, Math.floor(drag.start / SLOT_MINUTES) * SLOT_MINUTES)) : baseRangeStart;
  const rangeEnd = drag ? Math.min(24 * 60, Math.max(baseRangeEnd, Math.ceil(drag.end / SLOT_MINUTES) * SLOT_MINUTES)) : baseRangeEnd;
  rangeRef.current = { start: 0, end: 24 * 60 };
  const slots = Array.from({ length: Math.max(1, (rangeEnd - rangeStart) / SLOT_MINUTES) }, (_, index) => rangeStart + index * SLOT_MINUTES);
  const gridHeight = slots.length * SLOT_HEIGHT;
  const showNowLine = nowMinutes >= rangeStart && nowMinutes <= rangeEnd;
  const nowTop = ((nowMinutes - rangeStart) / SLOT_MINUTES) * SLOT_HEIGHT;

  const timeAxisLabels = slots.map((minutes, index) => (
    <span
      key={minutes}
      className={`appointment-time-label ${minutes % 60 === 0 ? 'hour' : ''}`}
      style={{ top: index === 0 ? 2 : index * SLOT_HEIGHT - 7 }}
    >
      {formatMinutes(minutes)}
    </span>
  ));

  const updateScrollState = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    setScrollState({ left: el.scrollLeft > 2, right: el.scrollLeft + el.clientWidth < el.scrollWidth - 2 });
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    updateScrollState();
    el.addEventListener('scroll', updateScrollState, { passive: true });
    window.addEventListener('resize', updateScrollState);
    return () => {
      el.removeEventListener('scroll', updateScrollState);
      window.removeEventListener('resize', updateScrollState);
    };
  }, [updateScrollState, columns.length, view]);

  const scrollBoard = (direction: number) => {
    scrollRef.current?.scrollBy({ left: direction * 240, behavior: 'smooth' });
  };

  const monthCells = useMemo(() => {
    const first = `${monthCursor}-01`;
    const gridStart = startOfWeek(first);
    return Array.from({ length: 42 }, (_, index) => addDays(gridStart, index));
  }, [monthCursor]);
  const monthYear = Number(monthCursor.slice(0, 4));
  const monthNumber = Number(monthCursor.slice(5));
  const baseYear = Number(initialDate.slice(0, 4));
  const yearOptions = Array.from({ length: 21 }, (_, index) => baseYear - 10 + index);

  const selectedEncounter = encounters.find((encounter) => encounter.id === selectedId);
  const selectedPatient = selectedEncounter ? patientMap.get(selectedEncounter.patientId) : undefined;

  const changeDate = (date: string) => {
    setSelectedDate(date);
    setMonthCursor(date.slice(0, 7));
  };

  const shiftPeriod = (direction: number) => {
    changeDate(addDays(selectedDate, direction * (view === 'week' ? 7 : 1)));
  };

  const toggleStatus = (status: CalendarStatus) => {
    setHiddenStatuses((before) => {
      const next = new Set(before);
      if (next.has(status)) next.delete(status);
      else next.add(status);
      return next;
    });
  };

  const toggleBoardSource = (source: BoardSource) => {
    setBoardSources((before) => ({ ...before, [source]: !before[source] }));
  };

  const openCreate = (
    date = selectedDate,
    minutes = DEFAULT_START,
    dentistId?: string,
    patientId?: string,
    status?: Encounter['status'],
    extras?: Pick<NonNullable<typeof createPreset>, 'visitType' | 'durationMinutes' | 'treatmentTags'>,
  ) => {
    setCreatePreset({
      scheduledAt: dateTimeInput(date, minutes),
      dentistId: dentistId ?? (dentistFilter !== 'ALL' ? dentistFilter : undefined),
      patientId,
      status,
      ...extras,
    });
    setFormOpen(true);
  };

  const openSelectedPatient = (event: React.MouseEvent<HTMLAnchorElement>) => {
    // 保留 Ctrl / Cmd / Shift 点击及新标签页打开等浏览器默认行为。
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    if (!selectedEncounter) return;
    setSelectedId(null);
    setConfirmCancel(false);
    navigate(`/patients/${encodeURIComponent(selectedEncounter.patientId)}`);
  };

  /** 历史就诊不能改写成未来预约，另建一条带原诊疗项目的下次预约。 */
  const openNextAppointment = (encounter: Encounter) => {
    setSelectedId(null);
    setConfirmCancel(false);
    openCreate(
      (() => {
        const followUpDate = addDays(dateKeyOfIso(encounter.scheduledAt), 7);
        return followUpDate < todayLocal() ? addDays(todayLocal(), 7) : followUpDate;
      })(),
      minutesOfDay(encounter.scheduledAt),
      encounter.dentistId,
      encounter.patientId,
      'BOOKED',
      {
        visitType: 'FOLLOW_UP',
        durationMinutes: encounter.durationMinutes ?? 30,
        treatmentTags: encounter.treatmentTags,
      },
    );
  };

  const createAt = (event: React.MouseEvent<HTMLDivElement>, date: string, dentistId?: string) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const index = Math.max(0, Math.floor((event.clientY - rect.top) / SLOT_HEIGHT));
    openCreate(date, rangeStart + index * SLOT_MINUTES, dentistId);
  };

  useEffect(() => {
    if (params.get('new') === '1') {
      const requestedDate = params.get('date');
      if (requestedDate && /^\d{4}-\d{2}-\d{2}$/.test(requestedDate) && !Number.isNaN(parseDateKey(requestedDate).getTime())) {
        changeDate(requestedDate);
      }
      const requestedPatientId = params.get('patientId') || undefined;
      const requestedStatus = params.get('status') === 'ARRIVED' ? 'ARRIVED' as const : undefined;
      openCreate(requestedDate && /^\d{4}-\d{2}-\d{2}$/.test(requestedDate) ? requestedDate : selectedDate, DEFAULT_START, undefined, requestedPatientId, requestedStatus);
      params.delete('new');
      params.delete('date');
      params.delete('patientId');
      params.delete('status');
      setParams(params, { replace: true });
    }
    // 仅响应进入页面时的新建参数，后续看板操作不重复弹表单。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const changeStatus = async (status: EncounterStatus) => {
    if (!selectedEncounter || !currentUser || detailSaving) return;
    setDetailSaving(true);
    try {
      await updateEncounterStatus(selectedEncounter.id, status, currentUser.id);
      setConfirmCancel(false);
      if (status === 'CANCELLED') setSelectedId(null);
      toast(status === 'ARRIVED' ? '已登记到院' : status === 'IN_PROGRESS' ? '已开始接诊' : status === 'COMPLETED' ? '本次就诊已完成' : '预约已取消，原就诊记录已保留');
    } catch (error) {
      toast(error instanceof Error ? error.message : '状态更新失败', 'error');
    } finally {
      setDetailSaving(false);
    }
  };

  const confirmAppointment = async () => {
    if (!selectedEncounter || !currentUser) return;
    try {
      await saveEncounter({ ...selectedEncounter, confirmedAt: nowIso() }, currentUser.id);
      toast('预约已确认');
    } catch (error) {
      toast(error instanceof Error ? error.message : '预约确认失败', 'error');
    }
  };

  const selectedHasTreatment = !!selectedEncounter && (
    !!selectedEncounter.treatment?.trim()
    || receivables.some((bill) => bill.encounterId === selectedEncounter.id && !bill.deletedAt && bill.status !== 'VOID')
  );
  const nextStatus = selectedEncounter?.status === 'BOOKED'
    ? { value: 'ARRIVED' as const, label: '登记到院', disabled: false }
    : selectedEncounter?.status === 'ARRIVED'
      ? { value: 'IN_PROGRESS' as const, label: '开始接诊', disabled: false }
      : selectedEncounter?.status === 'IN_PROGRESS'
        ? {
            value: 'COMPLETED' as const,
            label: selectedHasTreatment ? '完成就诊' : '请先开具处置',
            disabled: !selectedHasTreatment,
          }
        : null;

  // 登录后可拖动调整时间与时长；取消/关闭的预约不在看板内，无需额外状态判断。
  const canAdjust = !!currentUser;
  const dragActive = drag !== null;

  const beginDrag = (event: React.PointerEvent, encounter: Encounter, mode: AppointmentDragMode) => {
    if (event.button !== 0 || !canAdjust) return;
    if (!['BOOKED', 'ARRIVED'].includes(encounter.status)) return;
    const columnElement = (event.currentTarget as HTMLElement).closest('[data-col-key]') as HTMLElement | null;
    const originColumn = columnsRef.current.find((column) => column.key === columnElement?.dataset.colKey)
      ?? columnsRef.current.find((column) => column.date === dateKeyOfIso(encounter.scheduledAt)
        && column.dentistId === encounter.dentistId);
    if (!originColumn) return;
    event.preventDefault();
    event.stopPropagation();
    const initialStart = minutesOfDay(encounter.scheduledAt);
    const initialDuration = Math.max(15, encounter.durationMinutes ?? 30);
    const initial: AppointmentDragState = {
      id: encounter.id,
      mode,
      columnKey: originColumn.key,
      date: originColumn.date,
      dentistId: viewRef.current === 'day' ? originColumn.dentistId : encounter.dentistId,
      start: initialStart,
      end: initialStart + initialDuration,
      durationMinutes: initialDuration,
      moved: false,
      conflictCount: 0,
    };
    dragInfo.current = {
      encounter,
      mode,
      startX: event.clientX,
      startY: event.clientY,
      startScrollTop: scrollRef.current?.scrollTop ?? 0,
      pointerX: event.clientX,
      pointerY: event.clientY,
      originColumnKey: originColumn.key,
      latest: initial,
    };
    suppressClick.current = false;
    document.body.style.userSelect = 'none';
    setDrag(initial);
  };

  useEffect(() => {
    if (!dragActive) return;
    let cancelled = false;
    let animationFrame = 0;

    const evaluate = (
      info: NonNullable<typeof dragInfo.current>,
      clientX: number,
      clientY: number,
    ): AppointmentDragState | null => {
      const { encounter, mode } = info;
      const initialStart = minutesOfDay(encounter.scheduledAt);
      const initialDuration = Math.max(15, encounter.durationMinutes ?? 30);
      const scrollTop = scrollRef.current?.scrollTop ?? info.startScrollTop;
      const scrollDelta = scrollTop - info.startScrollTop;
      const deltaMinutes = ((clientY - info.startY + scrollDelta) / SLOT_HEIGHT) * APPOINTMENT_DRAG_STEP_MINUTES;
      const pointerColumn = mode === 'move'
        ? document.elementFromPoint(clientX, clientY)?.closest('[data-col-key]') as HTMLElement | null
        : null;
      let nearestColumnKey: string | undefined;
      if (mode === 'move' && !pointerColumn) {
        // 指针经过列间滚动槽、时间轴或卡片间隙时，按横向位置选择最近的一列，避免跨医生拖动卡在原列。
        let nearestDistance = Number.POSITIVE_INFINITY;
        for (const candidate of columnsRef.current) {
          const element = document.querySelector<HTMLElement>(`.appointment-time-column[data-col-key="${candidate.key.replace(/"/g, '\\"')}"]`);
          const rect = element?.getBoundingClientRect();
          if (!rect || rect.width === 0) continue;
          const distance = clientX < rect.left ? rect.left - clientX : clientX > rect.right ? clientX - rect.right : 0;
          if (distance < nearestDistance) {
            nearestDistance = distance;
            nearestColumnKey = candidate.key;
          }
        }
      }
      const columnKey = pointerColumn?.dataset.colKey ?? nearestColumnKey ?? info.latest?.columnKey ?? info.originColumnKey;
      const column = columnsRef.current.find((item) => item.key === columnKey)
        ?? columnsRef.current.find((item) => item.key === info.originColumnKey);
      if (!column) return null;

      const times = calculateDragTimes({
        mode,
        initialStart,
        initialDuration,
        deltaMinutes,
        minStart: rangeRef.current.start,
        maxEnd: rangeRef.current.end,
      });
      const dentistId = viewRef.current === 'day' ? column.dentistId : encounter.dentistId;
      const scheduledAt = new Date(dateTimeInput(column.date, times.start)).toISOString();
      const invalidReason = !dentistId ? '该日期没有可接诊的医生，无法移动预约' : undefined;
      const conflictCount = dentistId ? findAppointmentConflicts({
        encounters: encountersRef.current,
        encounterId: encounter.id,
        dentistId,
        scheduledAt,
        durationMinutes: times.durationMinutes,
      }).length : 0;
      const moved = Math.abs(clientX - info.startX) > 3
        || Math.abs(clientY - info.startY + scrollDelta) > 3
        || Math.abs(scrollDelta) > 3;
      const next: AppointmentDragState = {
        id: encounter.id,
        mode,
        columnKey: column.key,
        date: column.date,
        dentistId,
        ...times,
        moved,
        conflictCount,
        invalidReason,
      };
      info.latest = next;
      setDrag(next);
      return next;
    };

    const onMove = (event: PointerEvent) => {
      const info = dragInfo.current;
      if (!info) return;
      event.preventDefault();
      info.pointerX = event.clientX;
      info.pointerY = event.clientY;
      evaluate(info, event.clientX, event.clientY);
    };

    const finish = async (event: PointerEvent) => {
      const info = dragInfo.current;
      if (!info) return;
      const shouldCancel = cancelled || event.type === 'pointercancel';
      const preview = shouldCancel ? null : evaluate(info, event.clientX, event.clientY);
      dragInfo.current = null;
      setDrag(null);
      document.body.style.userSelect = '';
      if (!preview?.moved) {
        suppressClick.current = false;
        return;
      }
      // 拖拽结束会补发一次 click，短暂屏蔽，避免误开详情或用空白时段新建。
      suppressClick.current = true;
      window.setTimeout(() => { suppressClick.current = false; }, 300);
      if (!currentUser || !preview || shouldCancel) return;
      if (preview.invalidReason) {
        toast(preview.invalidReason, 'error');
        return;
      }
      const { encounter } = info;
      const scheduledAt = new Date(dateTimeInput(preview.date, preview.start)).toISOString();
      const dentistId = preview.dentistId ?? encounter.dentistId;
      const timeChanged = new Date(scheduledAt).getTime() !== new Date(encounter.scheduledAt).getTime();
      const dentistChanged = dentistId !== encounter.dentistId;
      const durationChanged = preview.durationMinutes !== (encounter.durationMinutes ?? 30);
      if (!timeChanged && !dentistChanged && !durationChanged) return;

      try {
        await adjustAppointmentSchedule({
          id: encounter.id,
          scheduledAt,
          dentistId,
          durationMinutes: preview.durationMinutes,
          expectedUpdatedAt: encounter.updatedAt,
        }, currentUser.id);
        setSelectedDate(preview.date);
        setMonthCursor(preview.date.slice(0, 7));
        const location = `${shortDateLabel(preview.date)} ${formatMinutes(preview.start)}–${formatMinutes(preview.end)}`;
        toast(preview.conflictCount > 0
          ? `已调整到 ${location}；与 ${preview.conflictCount} 条同医生预约时段重叠`
          : `已调整到 ${location}`, preview.conflictCount > 0 ? 'info' : 'success');
      } catch (error) {
        toast(error instanceof Error ? error.message : '调整预约失败，已恢复原安排', 'error');
      }
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      cancelled = true;
      dragInfo.current = null;
      setDrag(null);
      document.body.style.userSelect = '';
      suppressClick.current = true;
      window.setTimeout(() => { suppressClick.current = false; }, 300);
    };

    const autoScroll = () => {
      const info = dragInfo.current;
      const el = scrollRef.current;
      if (info && el) {
        const rect = el.getBoundingClientRect();
        const edge = 42;
        const speed = 13;
        let vertical = 0;
        let horizontal = 0;
        if (info.pointerY > rect.bottom - edge) vertical = speed;
        else if (info.pointerY < rect.top + edge) vertical = -speed;
        if (info.mode === 'move') {
          if (info.pointerX > rect.right - edge) horizontal = speed;
          else if (info.pointerX < rect.left + edge) horizontal = -speed;
        }
        if (vertical || horizontal) {
          el.scrollTop += vertical;
          el.scrollLeft += horizontal;
          evaluate(info, info.pointerX, info.pointerY);
        }
      }
      animationFrame = window.requestAnimationFrame(autoScroll);
    };

    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
    window.addEventListener('keydown', onKeyDown);
    animationFrame = window.requestAnimationFrame(autoScroll);
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(animationFrame);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      window.removeEventListener('keydown', onKeyDown);
      document.body.style.userSelect = '';
    };
    // 拖拽期间通过 ref 读取最新预约和视图，仅在开始拖拽时绑定一次全局监听。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dragActive, currentUser]);

  return (
    <div className="appointments-page">
      <div className="appointment-layout">
        <aside className="card appointment-sidebar">
          <div className="appointment-calendar">
            <div className="appointment-calendar-head">
              <div className="appointment-calendar-select appointment-year-select">
                <select value={monthYear} onChange={(event) => setMonthCursor(`${event.target.value}-${String(monthNumber).padStart(2, '0')}`)} aria-label="选择年份">
                  {yearOptions.map((year) => <option key={year} value={year}>{year}</option>)}
                </select>
                <ChevronDown size={14} />
              </div>
              <div className="appointment-calendar-select appointment-month-select">
                <select value={monthNumber} onChange={(event) => setMonthCursor(`${monthYear}-${String(Number(event.target.value)).padStart(2, '0')}`)} aria-label="选择月份">
                  {Array.from({ length: 12 }, (_, index) => index + 1).map((month) => <option key={month} value={month}>{month}月</option>)}
                </select>
                <ChevronDown size={14} />
              </div>
            </div>
            <div className="appointment-calendar-weekdays">
              {WEEKDAYS.map((day) => <span key={day}>{day}</span>)}
            </div>
            <div className="appointment-calendar-grid">
              {monthCells.map((date, index) => {
                const count = countsByDate.get(date) ?? 0;
                const selected = date === selectedDate;
                const outside = date.slice(0, 7) !== monthCursor;
                const isToday = date === todayLocal();
                const holiday = CALENDAR_HOLIDAYS.get(date);
                const weekend = [0, 6].includes(parseDateKey(date).getDay());
                const dayInfo = calendarDayInfo(date);
                const holidayDescription = holiday
                  ? `${holiday.period}${holiday.status === 'REST' ? '放假' : ''}，`
                  : weekend ? '周末，' : '';
                const weekHoliday = index % 7 === 0
                  ? monthCells.slice(index, index + 7).map((item) => CALENDAR_HOLIDAYS.get(item)).find((item) => item?.status === 'REST')
                  : undefined;
                return (
                  <button
                    type="button"
                    key={date}
                    className={`appointment-calendar-day kind-${dayInfo.kind} ${selected ? 'selected' : ''} ${outside ? 'outside' : ''} ${isToday ? 'today' : ''} ${weekend ? 'weekend' : ''} ${holiday ? `holiday-${String(holiday.status ?? '').toLowerCase()}` : ''}`}
                    onClick={() => changeDate(date)}
                    aria-label={`${date}，${dayInfo.label}，${holidayDescription}${count} 条显示中的预约`}
                    title={holiday ? `${date} · ${dayInfo.label} · ${holiday.period}${holiday.status === 'REST' ? '放假' : '调休上班'}` : `${date} · ${dayInfo.label}`}
                  >
                    {weekHoliday && <span className="appointment-week-holiday" aria-hidden="true">{weekHoliday.period}</span>}
                    {isToday && <i className="appointment-today-badge" aria-hidden="true">今</i>}
                    {holiday && <i className="appointment-holiday-badge" aria-hidden="true">{holiday.status === 'REST' ? '休' : '班'}</i>}
                    {count > 0 && <i className="appointment-count-badge" aria-hidden="true">{count > 99 ? '99+' : count}</i>}
                    <span className="appointment-calendar-number">{date.slice(-2)}</span>
                    <span className="appointment-calendar-festival">{dayInfo.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <section className="appointment-filter-section appointment-board-filter">
            <button type="button" className="appointment-filter-title" aria-expanded={openSections.board} onClick={() => setOpenSections((before) => ({ ...before, board: !before.board }))}>
              {openSections.board ? <ChevronUp size={14} /> : <ChevronDown size={14} />}<span>看板显示</span>
            </button>
            {openSections.board && <div className="appointment-filter-options">
              {BOARD_SOURCE_OPTIONS.map((source) => (
                <label key={source.key} className="appointment-filter-option tone-teal">
                  <input type="checkbox" checked={boardSources[source.key]} onChange={() => toggleBoardSource(source.key)} />
                  <span className="appointment-filter-check"><Check size={13} strokeWidth={3} /></span>
                  <span>{source.label}</span>
                </label>
              ))}
            </div>}
          </section>

          <section className="appointment-filter-section appointment-status-filter">
            <button type="button" className="appointment-filter-title" aria-expanded={openSections.status} onClick={() => setOpenSections((before) => ({ ...before, status: !before.status }))}>
              {openSections.status ? <ChevronUp size={14} /> : <ChevronDown size={14} />}<span>预约状态</span>
            </button>
            {openSections.status && <div className="appointment-filter-options">
              {STATUS_ORDER.map((status) => (
                <label key={status.key} className={`appointment-filter-option tone-${status.tone}`}>
                  <input type="checkbox" checked={!hiddenStatuses.has(status.key)} onChange={() => toggleStatus(status.key)} />
                  <span className="appointment-filter-check"><Check size={13} strokeWidth={3} /></span>
                  <span>{status.label}</span>
                </label>
              ))}
            </div>}
          </section>
        </aside>

        <section className={`card appointment-board ${view}`}>
          <div className="appointment-board-head">
            <div className="appointment-date-nav">
              <Button size="sm" onClick={() => changeDate(todayLocal())}>今天</Button>
              <div className="appointment-date-arrows">
                <button type="button" className="icon-btn" aria-label={view === 'week' ? '上一周' : '前一天'} onClick={() => shiftPeriod(-1)}><ChevronLeft size={16} /></button>
                <button type="button" className="icon-btn" aria-label={view === 'week' ? '下一周' : '后一天'} onClick={() => shiftPeriod(1)}><ChevronRight size={16} /></button>
              </div>
              <strong>{view === 'day' ? longDateLabel(selectedDate) : `${shortDateLabel(weekDays[0])} — ${shortDateLabel(weekDays[6])}`}</strong>
              {currentUser && <span className="appointment-drag-hint">{view === 'day'
                ? dentistFilter === 'ALL' ? '拖动卡片改时间或医生，拖上下边缘改时长' : '拖动卡片改时间，拖上下边缘改时长'
                : '拖动卡片改日期或时间，拖上下边缘改时长'}</span>}
            </div>
            {view === 'day' && (
              <div className="appointment-summary" aria-label="当日预约统计，预约数不含已取消，取消单独统计">
                <span title="未取消的预约与挂号"><strong>{stats.total}</strong>预约</span>
                <span><strong>{stats.newCount}</strong>初诊</span>
                <span><strong>{stats.followUp}</strong>复诊/复查</span>
                <span><strong>{stats.arrived}</strong>到院/接诊中</span>
                <span className={stats.cancelled ? 'has-cancelled' : ''} title="按原预约日期统计，不计入到院和完成"><strong>{stats.cancelled}</strong>已取消</span>
              </div>
            )}
          </div>

          <div className="appointment-board-tools">
            <select className="select appointment-doctor-select" value={dentistFilter} onChange={(event) => setDentistFilter(event.target.value)} aria-label="筛选接诊医生">
              <option value="ALL">全部医生</option>
              {dentists.map((dentist) => <option key={dentist.id} value={dentist.id}>{dentist.name} · {dentist.title}</option>)}
            </select>
            <div className="search-box appointment-search">
              <Search size={15} />
              <input className="input" value={keyword} onChange={(event) => { setKeyword(event.target.value); setPatientQueryId(null); }} placeholder="患者 / 门诊号 / 主诉" />
            </div>
            <DateTimePicker trigger="input" className="input date-input" value={selectedDate} onChange={(next) => next && changeDate(next)} aria-label="直接选择预约日期" />
            <div className="appointment-view-switch" aria-label="预约视图">
              <button type="button" className={view === 'day' ? 'active' : ''} onClick={() => setView('day')}>日视图</button>
              <button type="button" className={view === 'week' ? 'active' : ''} onClick={() => setView('week')}>周视图</button>
            </div>
          </div>

          {columns.length === 0 ? (
            <EmptyState compact icon={<CalendarDays size={26} />} title="没有可显示的医生列" description="请先在系统设置或员工资料中启用接诊医生。" />
          ) : (
            <div className="appointment-schedule-scroll" ref={scrollRef} onScroll={updateScrollState}>
              <div className="appointment-schedule" style={{ minWidth: 64 + 40 + columns.length * (view === 'week' ? 154 : 176) + 64 }}>
                <div className="appointment-schedule-header" style={{ gridTemplateColumns: `64px 20px repeat(${columns.length}, minmax(0, 1fr)) 20px 64px` }}>
                  <div className="appointment-time-head">时间</div>
                  <div className="appointment-scroll-gutter">
                    <button type="button" className="appointment-scroll-btn left" aria-label="向左滚动" onClick={() => scrollBoard(-1)} disabled={!scrollState.left}><ChevronLeft size={14} /></button>
                  </div>
                  {columns.map((column) => {
                    const count = columnItems[columns.indexOf(column)]?.length ?? 0;
                    return (
                      <div className="appointment-column-head" key={column.key}>
                        <strong>{column.title}</strong>
                        <span>{column.subtitle}{count > 0 ? ` · ${count} 条` : ''}</span>
                      </div>
                    );
                  })}
                  <div className="appointment-scroll-gutter is-right">
                    <button type="button" className="appointment-scroll-btn right" aria-label="向右滚动" onClick={() => scrollBoard(1)} disabled={!scrollState.right}><ChevronRight size={14} /></button>
                  </div>
                  <div className="appointment-time-head">时间</div>
                </div>
                <div className="appointment-schedule-body" style={{ gridTemplateColumns: `64px 20px repeat(${columns.length}, minmax(0, 1fr)) 20px 64px` }}>
                  <div className="appointment-time-axis" style={{ height: gridHeight }}>
                    {timeAxisLabels}
                  </div>
                  <div className="appointment-scroll-gutter" style={{ height: gridHeight }} />
                  {columns.map((column, columnIndex) => {
                    const positioned = layoutColumn(columnItems[columnIndex]);
                    return (
                      <div
                        key={column.key}
                        className={`appointment-time-column${drag?.moved && drag.columnKey === column.key && drag.mode === 'move' ? ' drop-target' : ''}${drag?.moved && drag.columnKey === column.key && (drag.conflictCount > 0 || drag.invalidReason) ? ' has-conflict' : ''}`}
                        style={{ height: gridHeight }}
                        data-col-key={column.key}
                        onClick={(event) => {
                          if (suppressClick.current) { suppressClick.current = false; return; }
                          createAt(event, column.date, view === 'day' ? column.dentistId : dentistFilter === 'ALL' ? undefined : dentistFilter);
                        }}
                        title="点击空白时段新建预约；拖动预约可调整时间或医生"
                      >
                        {positioned.map(({ encounter, start, end, lane, lanes }) => {
                          const patient = patientMap.get(encounter.patientId);
                          const top = ((start - rangeStart) / SLOT_MINUTES) * SLOT_HEIGHT + 1;
                          const height = Math.max(25, ((end - start) / SLOT_MINUTES) * SLOT_HEIGHT - 3);
                          const adjustable = canAdjust && ['BOOKED', 'ARRIVED'].includes(encounter.status);
                          const isDragging = drag?.id === encounter.id && drag.moved;
                          const isResizing = isDragging && drag?.mode !== 'move';
                          return (
                            <button
                              type="button"
                              key={encounter.id}
                              className={`appointment-event status-${String(encounter.status ?? 'BOOKED').toLowerCase()}${adjustable ? ' draggable' : ''}${isDragging ? ' dragging' : ''}${isResizing ? ' resizing' : ''}`}
                              style={{
                                top,
                                height,
                                left: `calc(4px + ${lane} * ((100% - 8px) / ${lanes}))`,
                                width: `calc((100% - 8px) / ${lanes} - 3px)`,
                                zIndex: isDragging ? 30 : lane + 2,
                              }}
                              title={`${patient?.name ?? '未知患者'} · ${formatTime(encounter.scheduledAt)} · ${encounterStatusLabel(encounter)}${adjustable ? '（拖动卡片改时间或医生，拖上下边缘改时长；Esc 取消）' : ''}`}
                              onPointerDown={adjustable ? (event) => beginDrag(event, encounter, 'move') : undefined}
                              onClick={(event) => {
                                event.stopPropagation();
                                if (suppressClick.current) { suppressClick.current = false; return; }
                                setSelectedId(encounter.id);
                                setConfirmCancel(false);
                              }}
                            >
                              {height >= 44 && <span className="appointment-event-time">{formatTime(encounter.scheduledAt)}–{formatMinutes(end)}</span>}
                              <strong>{height < 44 && <span className="appointment-event-inline-time">{formatTime(encounter.scheduledAt)} </span>}{patient?.name ?? '未知患者'}</strong>
                              {height >= 48 && <span className="appointment-event-meta">{VISIT_TYPE_LABELS[encounter.visitType]}{encounter.chair ? ` · ${encounter.chair}` : ''}</span>}
                              {height >= 68 && <span className="appointment-event-complaint">{encounter.chiefComplaint || '未填写主诉'}</span>}
                              {adjustable && <>
                                <span
                                  className="appointment-event-resize top"
                                  role="separator"
                                  aria-label="向上或向下拖动调整预约开始时间"
                                  aria-orientation="vertical"
                                  title="拖动上边缘调整开始时间"
                                  onClick={(event) => { event.preventDefault(); event.stopPropagation(); }}
                                  onPointerDown={(event) => beginDrag(event, encounter, 'resize-start')}
                                />
                                <span
                                  className="appointment-event-resize bottom"
                                  role="separator"
                                  aria-label="向上或向下拖动调整预约结束时间"
                                  aria-orientation="vertical"
                                  title="拖动下边缘调整结束时间"
                                  onClick={(event) => { event.preventDefault(); event.stopPropagation(); }}
                                  onPointerDown={(event) => beginDrag(event, encounter, 'resize-end')}
                                />
                              </>}
                            </button>
                          );
                        })}
                        {drag?.moved && drag.columnKey === column.key && (() => {
                          const moving = encounters.find((encounter) => encounter.id === drag.id);
                          const movingPatient = moving ? patientMap.get(moving.patientId) : undefined;
                          const previewTop = ((drag.start - rangeStart) / SLOT_MINUTES) * SLOT_HEIGHT + 1;
                          const previewHeight = Math.max(28, ((drag.end - drag.start) / SLOT_MINUTES) * SLOT_HEIGHT - 3);
                          return (
                            <div
                              className={`appointment-drag-preview${drag.conflictCount > 0 || drag.invalidReason ? ' has-conflict' : ''}`}
                              style={{ top: previewTop, height: previewHeight }}
                              data-testid="appointment-drag-preview"
                            >
                              <span className="appointment-drag-preview-time">
                                {formatMinutes(drag.start)}–{formatMinutes(drag.end)} · {drag.durationMinutes} 分钟
                              </span>
                              <strong>{movingPatient?.name ?? '未知患者'}</strong>
                              {previewHeight >= 58 && <span>{view === 'day' ? userMap.get(drag.dentistId ?? '')?.name ?? '未指定医生' : shortDateLabel(drag.date)}</span>}
                              {(drag.conflictCount > 0 || drag.invalidReason) && (
                                <em>{drag.invalidReason ?? `与 ${drag.conflictCount} 条预约重叠，仍可保存`}</em>
                              )}
                            </div>
                          );
                        })()}
                      </div>
                    );
                  })}
                  <div className="appointment-scroll-gutter is-right" style={{ height: gridHeight }} />
                  <div className="appointment-time-axis right" style={{ height: gridHeight }}>
                    {timeAxisLabels}
                  </div>
                  {showNowLine && <div className="appointment-now-line" style={{ top: nowTop }} />}
                </div>
              </div>
            </div>
          )}
        </section>
      </div>

      <AppointmentDrawer
        open={formOpen}
        onClose={() => setFormOpen(false)}
        initialScheduledAt={createPreset?.scheduledAt}
        initialDentistId={createPreset?.dentistId}
        initialPatientId={createPreset?.patientId}
        initialStatus={createPreset?.status}
        initialVisitType={createPreset?.visitType}
        initialDurationMinutes={createPreset?.durationMinutes}
        initialTreatmentTags={createPreset?.treatmentTags}
        onSaved={(encounter) => changeDate(dateKeyOfIso(encounter.scheduledAt))}
      />

      <AppointmentDrawer
        open={!!editing}
        encounter={editing}
        onClose={() => setEditing(null)}
        onSaved={(encounter) => {
          setEditing(null);
          setSelectedId(null);
          setConfirmCancel(false);
          changeDate(dateKeyOfIso(encounter.scheduledAt));
        }}
      />

      <Modal
        open={!!selectedEncounter && !confirmCancel}
        onClose={() => setSelectedId(null)}
        title="预约详情"
        description="预约安排、到院状态与本次就诊信息"
        width={620}
        className="appointment-detail-modal"
        footerClassName="appointment-detail-footer"
        footer={selectedEncounter ? <div className="appointment-detail-footer-inner">
          <div className="appointment-detail-footer-secondary">
            {['BOOKED', 'ARRIVED'].includes(selectedEncounter.status) && (
              <Button
                size="sm"
                variant="ghost"
                className="appointment-cancel-button"
                icon={<XCircle size={15} />}
                onClick={() => setConfirmCancel(true)}
              >取消预约</Button>
            )}
            {['IN_PROGRESS', 'COMPLETED'].includes(selectedEncounter.status) && (
              <Button size="sm" variant="ghost" onClick={() => { setEditing(selectedEncounter); setSelectedId(null); }}>编辑原记录</Button>
            )}
          </div>
          <div className="appointment-detail-footer-actions">
            {selectedEncounter.status === 'BOOKED' && !selectedEncounter.confirmedAt && (
              <Button size="sm" icon={<Check size={14} />} onClick={confirmAppointment}>确认预约</Button>
            )}
            <Button size="sm" icon={<FileText size={14} />} onClick={() => { setRecordEncounter(selectedEncounter); setSelectedId(null); }}>查看病历</Button>
            {['BOOKED', 'ARRIVED'].includes(selectedEncounter.status) && (
              <Button size="sm" icon={<CalendarClock size={14} />} onClick={() => { setEditing(selectedEncounter); setSelectedId(null); }}>改期</Button>
            )}
            {(selectedEncounter.status === 'COMPLETED' || !!selectedEncounter.leftAt) && (
              <Button
                size="sm"
                variant={nextStatus ? 'secondary' : 'primary'}
                icon={<CalendarClock size={14} />}
                onClick={() => openNextAppointment(selectedEncounter)}
              >预约下次</Button>
            )}
            {nextStatus && <Button
              size="sm"
              variant="primary"
              loading={detailSaving}
              disabled={nextStatus.disabled}
              title={nextStatus.disabled ? '请先在今日就诊中开具并保存处置项目，再完成本次就诊' : undefined}
              icon={nextStatus.value === 'COMPLETED' ? <Check size={14} /> : <Play size={14} />}
              onClick={() => changeStatus(nextStatus.value)}
            >{nextStatus.label}</Button>}
          </div>
        </div> : null}
      >
        {selectedEncounter && (() => {
          const duration = selectedEncounter.durationMinutes ?? 30;
          const endAt = new Date(new Date(selectedEncounter.scheduledAt).getTime() + duration * 60_000);
          const patientGender = selectedPatient?.gender === 'MALE' ? '男' : selectedPatient?.gender === 'FEMALE' ? '女' : '未记录';
          const age = selectedPatient ? ageFromBirthDate(selectedPatient.birthDate, selectedPatient.age) : null;
          const statusTone = (selectedEncounter.status === 'BOOKED' && selectedEncounter.confirmedAt
            ? 'blue'
            : ENCOUNTER_STATUS[selectedEncounter.status].tone) as never;
          return (
            <div className="appointment-detail-redesign">
              <section className="appointment-detail-patient">
                {selectedEncounter.patientId ? (
                  <a
                    className="appointment-detail-profile-link appointment-detail-avatar-link"
                    href={`/patients/${encodeURIComponent(selectedEncounter.patientId)}`}
                    aria-label={`查看患者 ${selectedPatient?.name ?? ''} 的档案`}
                    title="查看患者档案"
                    onClick={openSelectedPatient}
                  >
                    <img
                      className="appointment-detail-avatar"
                      src={selectedPatient?.gender === 'FEMALE' ? femaleAvatar : maleAvatar}
                      alt=""
                    />
                  </a>
                ) : (
                  <img
                    className="appointment-detail-avatar"
                    src={selectedPatient?.gender === 'FEMALE' ? femaleAvatar : maleAvatar}
                    alt=""
                  />
                )}
                <div className="appointment-detail-identity">
                  <div className="appointment-detail-name-line">
                    {selectedEncounter.patientId ? (
                      <a
                        className="appointment-detail-profile-link"
                        href={`/patients/${encodeURIComponent(selectedEncounter.patientId)}`}
                        title="查看患者档案"
                        onClick={(event) => {
                          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
                          event.preventDefault();
                          setSelectedId(null);
                          setConfirmCancel(false);
                          navigate(`/patients/${encodeURIComponent(selectedEncounter.patientId)}`);
                        }}
                      >
                        <h3>{selectedPatient?.name ?? '未知患者'}</h3>
                      </a>
                    ) : <h3>{selectedPatient?.name ?? '未知患者'}</h3>}
                    <Badge tone={statusTone} dot>{encounterStatusLabel(selectedEncounter)}</Badge>
                  </div>
                  <div className="appointment-detail-patient-meta">
                    <span>{patientGender}{age !== null ? ` · ${age} 岁` : ''}</span>
                    <span>门诊号 {selectedPatient?.chartNo ?? '—'}</span>
                  </div>
                </div>
                {selectedPatient?.phone ? (
                  <a className="appointment-detail-phone" href={`tel:${selectedPatient.phone}`} title={`拨打 ${selectedPatient.phone}`}>
                    <Phone size={14} />
                    <span>{selectedPatient.phone}</span>
                  </a>
                ) : <span className="appointment-detail-phone is-empty"><Phone size={14} />未留电话</span>}
              </section>

              <section className="appointment-detail-time-card">
                <span className="appointment-detail-date-icon"><CalendarDays size={21} /></span>
                <div className="appointment-detail-time-main">
                  <span>{VISIT_TYPE_LABELS[selectedEncounter.visitType]} · 预约时间</span>
                  <strong>
                    <time dateTime={selectedEncounter.scheduledAt}>{formatDate(selectedEncounter.scheduledAt)}</time>
                    <i />
                    <span>{formatTime(selectedEncounter.scheduledAt)}–{formatTime(endAt.toISOString())}</span>
                  </strong>
                </div>
                <div className="appointment-detail-duration"><Clock3 size={14} /><span>{duration} 分钟</span></div>
              </section>

              <dl className="appointment-detail-info-grid">
                <div>
                  <dt>接诊医生</dt>
                  <dd><span className="appointment-detail-doctor"><UserRound size={14} /></span>{userMap.get(selectedEncounter.dentistId)?.name ?? '未分配'}</dd>
                </div>
                <div><dt>椅位</dt><dd>{selectedEncounter.chair || '未安排'}</dd></div>
                <div><dt>挂号 / 到院</dt><dd>{selectedEncounter.arrivedAt
                  ? `${formatDate(selectedEncounter.arrivedAt)} ${formatTime(selectedEncounter.arrivedAt)}`
                  : selectedEncounter.registeredAt ? `已挂号 ${formatTime(selectedEncounter.registeredAt)}` : '尚未到院'}</dd></div>
                <div><dt>离店时间</dt><dd>{selectedEncounter.leftAt ? `${formatDate(selectedEncounter.leftAt)} ${formatTime(selectedEncounter.leftAt)}` : '尚未离店'}</dd></div>
              </dl>

              {!!selectedEncounter.treatmentTags?.length && (
                <section className="appointment-detail-tags">
                  <span>预约项目</span>
                  <div>{selectedEncounter.treatmentTags.map((tag) => <em key={tag}>{tag}</em>)}</div>
                </section>
              )}

              <section className="appointment-detail-notes">
                <div className="appointment-detail-note-block">
                  <span>主诉</span>
                  <p className={selectedEncounter.chiefComplaint ? '' : 'is-empty'}>{selectedEncounter.chiefComplaint || '未填写主诉'}</p>
                </div>
                <div className="appointment-detail-note-block">
                  <span>内部备注</span>
                  <p className={selectedEncounter.notes ? '' : 'is-empty'}>{selectedEncounter.notes || '无补充备注'}</p>
                </div>
              </section>
            </div>
          );
        })()}
      </Modal>

      <ConfirmDialog
        open={confirmCancel}
        title="取消这次预约？"
        confirmText="确认取消预约"
        danger
        loading={detailSaving}
        onClose={() => setConfirmCancel(false)}
        onConfirm={() => changeStatus('CANCELLED')}
      >
        <p>取消后，这条预约将从预约看板移除，原就诊记录与审计日志仍会保留。</p>
        <p className="appointment-cancel-warning">已发生的到院、病历或收费记录不会被删除；此操作不能直接撤销。</p>
      </ConfirmDialog>

      <RecordDrawer
        open={!!recordEncounter}
        encounter={recordEncounter ?? undefined}
        patient={recordEncounter ? patientMap.get(recordEncounter.patientId) : undefined}
        onClose={() => setRecordEncounter(null)}
      />
    </div>
  );
}
