import { db, TENANT_ID, CLINIC_ID } from './db';
import { PERMANENT_TEETH, SITE_CODES } from '@/domain/labels';
import { createEmptySites, createTeethForVersion, stableSnapshotHash } from '@/domain/perio';
import { recordAudit } from '@/services/audit';
import { nowIso } from '@/services/id';
import type {
  BaseEntity, Consultation, DoctorSchedule, Encounter, EncounterStatus, ExamVersion, FinanceCategory,
  FinancePaymentMethod, FinanceTransaction, FollowUp, Gender, InventoryBatch, InventoryCategory,
  InventoryItem, InventoryMovement, LabFactory, LabOrder, LabOrderStatus, LabProgressEvent,
  Patient, PeriodontalExam, Report, ReportVersion, SiteRecord, ToothRecord, VisitType,
  Receivable, Membership,
} from '@/domain/types';

/** 本机是否已载入测试数据的标记；清除时一并删除。 */
export const DEMO_DATASET_KEY = 'demo.dataset.v1';

const DEMO_TAG = '演示数据';
const DENTIST_ID = 'user-dentist';
const ASSISTANT_ID = 'user-assistant';
const FRONT_ID = 'user-front';
const ADMIN_ID = 'user-admin';

export interface DemoLoadResult {
  alreadyLoaded: boolean;
  patients: number;
  encounters: number;
  exams: number;
  reports: number;
  followUps: number;
  inventoryItems: number;
  labOrders: number;
  finance: number;
  consultations: number;
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** 相对今天的本地日期时间，保存为 ISO，列表按本地时区还原。 */
function at(dayOffset: number, hour: number, minute = 0): string {
  const date = new Date();
  date.setDate(date.getDate() + dayOffset);
  date.setHours(hour, minute, 0, 0);
  return date.toISOString();
}

/** 相对今天的本地日期，格式 YYYY-MM-DD（有效期、预约日期等字段使用）。 */
function dayKey(dayOffset: number): string {
  const date = new Date();
  date.setDate(date.getDate() + dayOffset);
  date.setHours(12, 0, 0, 0);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function base(id: string, createdAt: string, updatedAt = createdAt): BaseEntity {
  return { id, tenantId: TENANT_ID, clinicId: CLINIC_ID, createdAt, updatedAt, syncVersion: 1 };
}

/* ------------------------------------------------------------------ 患者 */

interface PatientSeed {
  id: string;
  chartNo: string;
  name: string;
  gender: Gender;
  birthDate: string;
  phone: string;
  sourceChannel: string;
  occupation: string;
  address: string;
  allergies?: string;
  medicalHistory?: string;
  tags: string[];
  note?: string;
}

const PATIENT_SEEDS: PatientSeed[] = [
  {
    id: 'demo-pat-01', chartNo: 'DEMO-0001', name: '周静', gender: 'FEMALE', birthDate: '1992-04-18',
    phone: '13800001001', sourceChannel: '老患者转介绍', occupation: '会计', address: '和平区南京路 88 号',
    allergies: '青霉素过敏', medicalHistory: '慢性牙周炎，已完成牙周基础治疗', tags: ['牙周维护', '复诊'],
  },
  {
    id: 'demo-pat-02', chartNo: 'DEMO-0002', name: '陈志远', gender: 'MALE', birthDate: '1986-09-02',
    phone: '13800001002', sourceChannel: '抖音', occupation: '项目经理', address: '河西区友谊路 21 号',
    medicalHistory: '否认高血压、糖尿病', tags: ['种植', '复诊'],
  },
  {
    id: 'demo-pat-03', chartNo: 'DEMO-0003', name: '李慧敏', gender: 'FEMALE', birthDate: '1979-12-05',
    phone: '13800001003', sourceChannel: '美团', occupation: '教师', address: '南开区卫津路 45 号',
    tags: ['修复', '全瓷冠'],
  },
  {
    id: 'demo-pat-04', chartNo: 'DEMO-0004', name: '王建国', gender: 'MALE', birthDate: '1968-03-22',
    phone: '13800001004', sourceChannel: '路过', occupation: '退休', address: '红桥区光荣道 12 号',
    medicalHistory: '高血压 10 年，口服氨氯地平，血压控制稳定', tags: ['牙周', '高血压'],
  },
  {
    id: 'demo-pat-05', chartNo: 'DEMO-0005', name: '张雨欣', gender: 'FEMALE', birthDate: '2001-07-11',
    phone: '13800001005', sourceChannel: '小红书', occupation: '大学生', address: '西青区宾水西道 8 号',
    tags: ['正畸'],
  },
  {
    id: 'demo-pat-06', chartNo: 'DEMO-0006', name: '刘子涵', gender: 'MALE', birthDate: '2015-05-30',
    phone: '13800001006', sourceChannel: '家长转介绍', occupation: '小学生', address: '河东区中山门 3 号',
    tags: ['儿童口腔'], note: '就诊需家长陪同，母亲陪同为主。',
  },
  {
    id: 'demo-pat-07', chartNo: 'DEMO-0007', name: '赵敏', gender: 'FEMALE', birthDate: '1988-11-14',
    phone: '13800001007', sourceChannel: '朋友推荐', occupation: '设计师', address: '和平区五大道 66 号',
    tags: ['根管治疗'],
  },
  {
    id: 'demo-pat-08', chartNo: 'DEMO-0008', name: '孙浩', gender: 'MALE', birthDate: '1995-02-08',
    phone: '13800001008', sourceChannel: '抖音', occupation: '健身教练', address: '河北区金钟河大街 9 号',
    tags: ['拔牙', '术后'],
  },
  {
    id: 'demo-pat-09', chartNo: 'DEMO-0009', name: '吴桂兰', gender: 'FEMALE', birthDate: '1957-08-19',
    phone: '13800001009', sourceChannel: '社区义诊', occupation: '退休', address: '南开区长江道 30 号',
    medicalHistory: '2 型糖尿病，口服二甲双胍', tags: ['义齿', '老年口腔'],
  },
  {
    id: 'demo-pat-10', chartNo: 'DEMO-0010', name: '郑凯', gender: 'MALE', birthDate: '1983-06-26',
    phone: '13800001010', sourceChannel: '企业合作', occupation: '销售', address: '河西区梅江道 18 号',
    tags: ['洁牙', '会员'],
  },
  {
    id: 'demo-pat-11', chartNo: 'DEMO-0011', name: '黄雅琴', gender: 'FEMALE', birthDate: '1990-10-03',
    phone: '13800001011', sourceChannel: '小红书', occupation: '主播', address: '滨海新区第三大街 5 号',
    tags: ['美白', '贴面'],
  },
  {
    id: 'demo-pat-12', chartNo: 'DEMO-0012', name: '徐鹏', gender: 'MALE', birthDate: '1974-01-17',
    phone: '13800001012', sourceChannel: '美团', occupation: '工程师', address: '南开区白堤路 77 号',
    medicalHistory: '2 型糖尿病 6 年，糖化血红蛋白 7.2%', tags: ['牙周', '糖尿病'],
  },
];

function buildPatients(): Patient[] {
  const createdAt = at(-90, 9);
  return PATIENT_SEEDS.map((seed) => ({
    ...base(seed.id, createdAt),
    chartNo: seed.chartNo,
    name: seed.name,
    gender: seed.gender,
    birthDate: seed.birthDate,
    phone: seed.phone,
    phoneRelation: '本人',
    source: '演示数据',
    sourceChannel: seed.sourceChannel,
    occupation: seed.occupation,
    address: seed.address,
    primaryDentistId: DENTIST_ID,
    allergies: seed.allergies,
    medicalHistory: seed.medicalHistory,
    notes: seed.note,
    tags: [DEMO_TAG, ...seed.tags],
    status: 'ACTIVE',
    createdBy: FRONT_ID,
  }));
}

/* ------------------------------------------------------------------ 就诊 */

interface RecordText {
  oralExam: string;
  auxiliaryExam?: string;
  diagnosis: string;
  treatmentPlan: string;
  treatment: string;
  orders: string;
}

interface EncounterSeed {
  day: number;
  hour: number;
  minute?: number;
  duration?: number;
  patient: number;
  status: EncounterStatus;
  visitType: VisitType;
  tags: string[];
  chief: string;
  record?: RecordText;
  note?: string;
  pastHistory?: string;
  confirmed?: boolean;
}

const COMMON_PRESENT = '患者自述症状反复，未在外院接受治疗，无发热及全身不适。';
const COMMON_PAST = '否认高血压、糖尿病等系统疾病；否认长期用药史。';

const ENCOUNTER_SEEDS: EncounterSeed[] = [
  {
    day: -14, hour: 9, patient: 1, status: 'COMPLETED', visitType: 'FOLLOW_UP', tags: ['牙周基础治疗'],
    chief: '牙龈出血、口腔异味 1 月',
    record: {
      oralExam: '全口牙龈红肿，BOP(+)，PD 3-5mm，下前牙区牙石（++）。',
      auxiliaryExam: '曲面断层片示牙槽骨水平吸收约 1/3。',
      diagnosis: '慢性牙周炎（中度）。',
      treatmentPlan: '1. 牙周基础治疗；2. 3 个月复查；3. 口腔卫生指导。',
      treatment: '全口龈上洁治、龈下刮治，抛光，局部冲洗上药。',
      orders: '1. 掌握 Bass 刷牙法，每日 2 次；2. 使用牙线清洁邻面；3. 3 个月复查牙周。',
    },
  },
  {
    day: -12, hour: 14, patient: 3, status: 'COMPLETED', visitType: 'FOLLOW_UP', tags: ['全瓷冠修复'],
    chief: '右上后牙缺损，要求修复',
    record: {
      oralExam: '16 牙体大面积缺损，已行根管治疗，充填体完整，叩诊（-）。',
      auxiliaryExam: '根尖片示 16 根充致密，根尖周无明显异常。',
      diagnosis: '16 牙体缺损（大面积）。',
      treatmentPlan: '全瓷冠修复，1 周后试戴。',
      treatment: '16 牙体预备，取模，比色 A2，制作临时冠。',
      orders: '临时冠避免咬硬物；如脱落及时就诊。',
    },
  },
  {
    day: -10, hour: 10, minute: 30, duration: 45, patient: 5, status: 'COMPLETED', visitType: 'NEW', tags: ['正畸咨询', '口腔检查'],
    chief: '牙列不齐，要求正畸咨询',
    record: {
      oralExam: '恒牙列，上颌拥挤约 4mm，覆盖 3mm，覆𬌗 3mm，中线基本对齐，口腔卫生一般。',
      auxiliaryExam: '曲面断层片示 18、28 阻生；头颅侧位片示骨性 I 类。',
      diagnosis: '安氏 I 类错𬌗畸形，牙列拥挤。',
      treatmentPlan: '固定矫治，预计 18-24 个月。',
      treatment: '初诊检查、口内照片与模型采集，矫治方案沟通。',
      orders: '正畸资料已采集，按约复诊确定矫治方案。',
    },
  },
  {
    day: -9, hour: 15, patient: 7, status: 'COMPLETED', visitType: 'EMERGENCY', tags: ['根管治疗'],
    chief: '右下后牙夜间痛 3 天',
    record: {
      oralExam: '46 𬌗面深龋，探痛（+），叩诊（±），冷测激发痛持续。',
      auxiliaryExam: '根尖片示 46 龋坏接近髓腔，根尖周未见明显透射影。',
      diagnosis: '46 急性牙髓炎。',
      treatmentPlan: '根管治疗 2-3 次，完成后冠修复。',
      treatment: '46 开髓引流，根管预备，封药。',
      orders: '避免患牙咬物；如肿痛加重及时复诊。',
    },
  },
  {
    day: -8, hour: 9, minute: 30, duration: 45, patient: 2, status: 'COMPLETED', visitType: 'FOLLOW_UP', tags: ['种植咨询', 'CBCT'],
    chief: '左下后牙缺失 1 年，要求种植修复',
    record: {
      oralExam: '36 缺失，缺牙区牙龈愈合良好，邻牙无明显倾斜。',
      auxiliaryExam: 'CBCT 示 36 牙槽嵴宽度 7.2mm，高度充足，距下牙槽神经管约 12mm。',
      diagnosis: '36 缺失，牙槽骨条件可。',
      treatmentPlan: '36 种植修复，预计 3-4 个月。',
      treatment: 'CBCT 评估、种植方案设计与费用沟通。',
      orders: '术前完成血常规与凝血检查，戒烟 2 周。',
    },
  },
  {
    day: -7, hour: 11, patient: 8, status: 'COMPLETED', visitType: 'EMERGENCY', tags: ['拔牙'],
    chief: '左上后牙松动伴疼痛 1 周',
    record: {
      oralExam: '28 近中阻生，冠周牙龈红肿，探痛（+），张口度正常。',
      auxiliaryExam: '曲面断层片示 28 近中阻生，牙根接近上颌窦底。',
      diagnosis: '28 阻生齿，冠周炎。',
      treatmentPlan: '1 周复诊拆线。',
      treatment: '28 拔除，创口缝合 1 针。',
      orders: '24 小时内不漱口、不刷创区；避免剧烈运动；1 周复诊拆线。',
    },
  },
  {
    day: -6, hour: 16, patient: 4, status: 'COMPLETED', visitType: 'FOLLOW_UP', tags: ['牙周基础治疗'],
    chief: '牙龈出血、牙齿松动加重',
    pastHistory: '高血压 10 年，口服氨氯地平，血压控制稳定。',
    record: {
      oralExam: '全口牙龈红肿，PD 4-7mm，多颗牙松动 I-II 度，BOP 48%。',
      auxiliaryExam: '曲面断层片示牙槽骨吸收达根长 1/2。',
      diagnosis: '慢性牙周炎（重度）。',
      treatmentPlan: '分象限完成牙周基础治疗，1 个月复查。',
      treatment: '牙周检查与龈下刮治（右上象限），局部上药。',
      orders: '控制血压，戒烟；按约完成剩余象限治疗。',
    },
  },
  {
    day: -5, hour: 10, patient: 6, status: 'COMPLETED', visitType: 'NEW', tags: ['儿童口腔', '窝沟封闭'],
    chief: '家长发现右下后牙发黑 1 月',
    pastHistory: '足月顺产，生长发育正常，否认系统疾病。',
    record: {
      oralExam: '混合牙列，85 龋坏达牙本质浅层，探痛（±），叩诊（-），口腔卫生一般。',
      diagnosis: '85 乳牙龋。',
      treatmentPlan: '3-6 个月复查，六龄齿窝沟封闭。',
      treatment: '85 去腐充填，全口涂氟。',
      orders: '家长协助刷牙，控制甜食；3 个月复查。',
    },
  },
  {
    day: -4, hour: 14, minute: 30, duration: 45, patient: 9, status: 'COMPLETED', visitType: 'FOLLOW_UP', tags: ['活动义齿'],
    chief: '旧义齿松动，咀嚼无力',
    pastHistory: '2 型糖尿病，口服二甲双胍。',
    record: {
      oralExam: '上下牙列缺损，旧义齿基托不密合，咬合面磨耗明显，黏膜无明显溃疡。',
      diagnosis: '上下牙列缺损，旧义齿固位不良。',
      treatmentPlan: '全口义齿重新制作，2 周后试戴。',
      treatment: '旧义齿检查，取模，重新制作全口义齿。',
      orders: '保持口腔清洁，义齿睡前取下浸泡。',
    },
  },
  {
    day: -3, hour: 9, patient: 10, status: 'COMPLETED', visitType: 'HYGIENE', tags: ['洁牙', '牙周维护'],
    chief: '口腔异味，要求洁牙',
    record: {
      oralExam: '全口牙石（+），牙龈边缘轻度红肿，PD 2-3mm，无明显松动。',
      diagnosis: '牙龈炎。',
      treatmentPlan: '每年洁牙 1-2 次。',
      treatment: '全口龈上洁治、抛光。',
      orders: '正确刷牙，使用牙线；1 年后复查。',
    },
  },
  {
    day: -3, hour: 15, minute: 30, patient: 12, status: 'COMPLETED', visitType: 'FOLLOW_UP', tags: ['牙周基础治疗', '牙周复查'],
    chief: '牙周维护复查',
    pastHistory: '2 型糖尿病 6 年，糖化血红蛋白 7.2%。',
    record: {
      oralExam: '全口 PD 4-6mm，BOP 30%，菌斑控制一般，右上后牙区探诊出血明显。',
      diagnosis: '慢性牙周炎（重度，维护期）。',
      treatmentPlan: '3 个月维护一次。',
      treatment: '牙周复查，右上后牙区龈下刮治。',
      orders: '严格控制血糖；坚持使用牙间隙刷。',
    },
  },
  {
    day: -2, hour: 10, patient: 11, status: 'COMPLETED', visitType: 'FOLLOW_UP', tags: ['牙齿美白'],
    chief: '要求牙齿美白',
    record: {
      oralExam: '全口牙面轻度黄褐色斑，牙龈无明显红肿，未见龋坏。',
      diagnosis: '轻度氟斑牙。',
      treatmentPlan: '2 周评估，必要时二次美白。',
      treatment: '冷光美白治疗一次，术后脱敏。',
      orders: '美白后 24 小时避免深色饮品；如敏感加重及时就诊。',
    },
  },
  {
    day: -2, hour: 14, patient: 3, status: 'COMPLETED', visitType: 'FOLLOW_UP', tags: ['全瓷冠修复'],
    chief: '按约戴冠',
    record: {
      oralExam: '16 全瓷冠就位顺利，边缘密合，邻接良好，咬合接触均匀。',
      diagnosis: '16 全瓷冠修复。',
      treatmentPlan: '定期复查冠边缘密合度。',
      treatment: '16 全瓷冠试戴、调𬌗、粘接。',
      orders: '避免咬硬物；如崩瓷及时就诊。',
    },
  },
  {
    day: -1, hour: 9, minute: 30, duration: 60, patient: 2, status: 'COMPLETED', visitType: 'FOLLOW_UP', tags: ['种植手术'],
    chief: '按约行种植手术',
    record: {
      oralExam: '36 缺牙区牙龈愈合良好，牙槽嵴宽度可。',
      auxiliaryExam: '术前 CBCT 复查示骨量充足。',
      diagnosis: '36 缺失。',
      treatmentPlan: '2 周拆线，3-4 个月二期。',
      treatment: '36 种植体植入（4.1×10mm），缝合。',
      orders: '术后 24 小时冷敷，避免患侧咀嚼；按医嘱口服抗生素；1 周复查。',
    },
  },
  {
    day: 0, hour: 9, patient: 1, status: 'COMPLETED', visitType: 'FOLLOW_UP', tags: ['牙周维护'],
    chief: '牙周基础治疗后复查',
    record: {
      oralExam: '牙龈颜色转粉，BOP 12%，PD 2-4mm，菌斑控制良好。',
      diagnosis: '慢性牙周炎（维护期）。',
      treatmentPlan: '每 3-6 个月牙周维护。',
      treatment: '牙周复查，全口龈上洁治与抛光。',
      orders: '坚持使用牙线；3-6 个月维护一次。',
    },
  },
  {
    day: 0, hour: 10, patient: 5, status: 'COMPLETED', visitType: 'FOLLOW_UP', tags: ['正畸复诊'],
    chief: '按约正畸复诊',
    record: {
      oralExam: '托槽无脱落，弓丝就位，上颌拥挤改善约 1mm，口腔卫生一般。',
      diagnosis: '错𬌗畸形矫治中。',
      treatmentPlan: '按矫治计划继续加力。',
      treatment: '更换弓丝、加力，调整结扎，口腔卫生指导。',
      orders: '加力后 2-3 天酸胀属正常；避免啃咬硬物。',
    },
  },
  { day: 0, hour: 10, minute: 30, patient: 7, status: 'IN_PROGRESS', visitType: 'FOLLOW_UP', tags: ['根管治疗'], chief: '46 根管治疗复诊' },
  { day: 0, hour: 11, patient: 8, status: 'ARRIVED', visitType: 'NEW', tags: ['拔牙术后复查'], chief: '拔牙创复查，偶有轻微不适' },
  { day: 0, hour: 14, patient: 2, status: 'BOOKED', visitType: 'FOLLOW_UP', tags: ['种植复查'], chief: '种植术后复查拆线', confirmed: true },
  { day: 0, hour: 15, patient: 9, status: 'BOOKED', visitType: 'FOLLOW_UP', tags: ['义齿试戴'], chief: '全口义齿试戴蜡型', confirmed: true },
  { day: 1, hour: 9, patient: 3, status: 'BOOKED', visitType: 'FOLLOW_UP', tags: ['全瓷冠复诊'], chief: '全瓷冠戴牙后复查' },
  { day: 1, hour: 10, minute: 30, patient: 4, status: 'BOOKED', visitType: 'FOLLOW_UP', tags: ['牙周基础治疗'], chief: '牙周基础治疗（左上象限）', confirmed: true },
  { day: 1, hour: 14, patient: 6, status: 'BOOKED', visitType: 'FOLLOW_UP', tags: ['窝沟封闭'], chief: '六龄齿窝沟封闭' },
  { day: 2, hour: 9, minute: 30, patient: 10, status: 'BOOKED', visitType: 'HYGIENE', tags: ['洁牙'], chief: '会员年度洁牙' },
  { day: 2, hour: 15, patient: 11, status: 'BOOKED', visitType: 'FOLLOW_UP', tags: ['美白复诊'], chief: '美白效果评估' },
  { day: 3, hour: 9, patient: 12, status: 'BOOKED', visitType: 'FOLLOW_UP', tags: ['牙周维护'], chief: '牙周维护治疗' },
  { day: 5, hour: 10, patient: 1, status: 'BOOKED', visitType: 'FOLLOW_UP', tags: ['牙周复查'], chief: '牙周维护后复查' },
  { day: 7, hour: 14, patient: 5, status: 'BOOKED', visitType: 'FOLLOW_UP', tags: ['正畸复诊'], chief: '正畸加力复诊' },
];

function buildEncounters(patients: Patient[]): Encounter[] {
  const dentist = DENTIST_ID;
  return ENCOUNTER_SEEDS.map((seed, index) => {
    const id = `demo-enc-${String(index + 1).padStart(2, '0')}`;
    const patient = patients[seed.patient - 1];
    const start = at(seed.day, seed.hour, seed.minute ?? 0);
    const duration = seed.duration ?? 30;
    const startMs = Date.parse(start);
    const completed = seed.status === 'COMPLETED';
    const record = seed.record;
    return {
      ...base(id, at(seed.day - 2, 9)),
      patientId: patient.id,
      dentistId: dentist,
      scheduledAt: start,
      durationMinutes: duration,
      arrivedAt: seed.status === 'BOOKED' ? undefined : new Date(startMs - 10 * 60_000).toISOString(),
      registeredAt: ['ARRIVED', 'IN_PROGRESS', 'COMPLETED'].includes(seed.status)
        ? new Date(startMs - 8 * 60_000).toISOString() : undefined,
      firstConsultAt: ['IN_PROGRESS', 'COMPLETED'].includes(seed.status)
        ? new Date(startMs + 5 * 60_000).toISOString() : undefined,
      completedAt: completed ? new Date(startMs + duration * 60_000).toISOString() : undefined,
      leftAt: completed ? new Date(startMs + (duration + 10) * 60_000).toISOString() : undefined,
      confirmedAt: seed.confirmed ? new Date(startMs - 86_400_000).toISOString() : undefined,
      status: seed.status,
      visitType: seed.visitType,
      chiefComplaint: seed.chief,
      presentIllness: record ? COMMON_PRESENT : undefined,
      pastHistory: record ? seed.pastHistory ?? patient.medicalHistory ?? COMMON_PAST : undefined,
      allergies: record ? patient.allergies ?? '否认药物、材料过敏史。' : undefined,
      oralExam: record?.oralExam,
      auxiliaryExam: record?.auxiliaryExam,
      diagnosis: record?.diagnosis,
      treatmentPlan: record?.treatmentPlan,
      treatment: record?.treatment,
      orders: record?.orders,
      notes: seed.note,
      chair: `椅位 ${(index % 3) + 1}`,
      nurseId: record ? ASSISTANT_ID : undefined,
      treatmentTags: seed.tags,
      smsRequested: false,
    } satisfies Encounter;
  });
}

/* -------------------------------------------------------------- 牙周检查 */

function buildExam(args: {
  id: string;
  patientId: string;
  encounterId?: string;
  examNo: string;
  daysAgo: number;
  status: 'CONFIRMED' | 'DRAFT';
  missing?: string[];
  deep?: boolean;
  followUpDate?: string;
}): { exam: PeriodontalExam; version: ExamVersion; teeth: ToothRecord[]; sites: SiteRecord[] } {
  const versionId = `${args.id}-v1`;
  const teeth = createTeethForVersion(versionId, { missing: args.missing });
  const seedNumber = Number(args.id.slice(-1)) || 1;
  const toothIndex = new Map(PERMANENT_TEETH.map((code, index) => [code, index]));
  const siteIndex = new Map(SITE_CODES.map((code, index) => [code, index]));
  const teethByCode = new Map(teeth.map((tooth) => [tooth.toothCode, tooth]));

  const sites: SiteRecord[] = teeth.flatMap(createEmptySites).map((site) => {
    const tooth = teeth.find((item) => item.id === site.toothId);
    const toothCode = tooth?.toothCode ?? '11';
    const ti = toothIndex.get(toothCode) ?? 0;
    const si = siteIndex.get(site.siteCode) ?? 0;
    // 草稿检查只录入前 8 颗牙，模拟检查进行中。
    if (args.status === 'DRAFT' && ti >= 8) return site;
    const molar = ['6', '7', '8'].includes(toothCode[1]);
    const basePpd = 2 + ((ti * 5 + si * 3 + seedNumber) % 3) + (molar ? 1 : 0);
    const ppd = Math.min(9, args.deep && (ti + si) % 4 === 0 ? basePpd + 2 : basePpd);
    const gingivalMargin = (ti + si) % 5 === 0 ? 1 : (ti + si) % 7 === 0 ? -1 : 0;
    return {
      ...site,
      status: 'EXAMINED',
      ppd,
      bop: (ti * 2 + si + seedNumber) % 6 === 0 ? 'YES' : 'NO',
      plaque: (ti + si) % 4 === 0 ? 'YES' : 'NO',
      suppuration: 'NO',
      gingivalMargin,
      cal: Math.round((ppd + gingivalMargin) * 10) / 10,
      calSource: 'CALCULATED',
    } as SiteRecord;
  }).map((site) => ({ ...site, updatedAt: at(-args.daysAgo, 10, 30) }));

  const confirmed = args.status === 'CONFIRMED';
  const snapshotHash = stableSnapshotHash({ teeth, sites });
  const version: ExamVersion = {
    ...base(versionId, at(-args.daysAgo, 10, 30)),
    examId: args.id,
    version: 1,
    createdBy: ASSISTANT_ID,
    submittedAt: confirmed ? at(-args.daysAgo, 10, 40) : undefined,
    confirmedAt: confirmed ? at(-args.daysAgo, 10, 50) : undefined,
    snapshotHash,
  };
  const exam: PeriodontalExam = {
    ...base(args.id, at(-args.daysAgo, 10, 20)),
    patientId: args.patientId,
    encounterId: args.encounterId,
    examNo: args.examNo,
    type: 'FULL',
    examinedAt: at(-args.daysAgo, 10, 30),
    examinerId: ASSISTANT_ID,
    confirmerId: confirmed ? DENTIST_ID : undefined,
    confirmedAt: confirmed ? at(-args.daysAgo, 10, 50) : undefined,
    status: args.status,
    currentVersionId: versionId,
    confirmedVersionId: confirmed ? versionId : undefined,
    reference: 'CEJ',
    probeType: 'PCP-UNC15',
    followUpDate: args.followUpDate,
    advice: confirmed ? '按 3-6 个月周期复查，持续控制菌斑。' : undefined,
    note: confirmed ? undefined : '检查进行中，仅录入前牙区。',
  };
  return { exam, version, teeth, sites };
}

/* ------------------------------------------------------------------ 随访 */

interface FollowUpSeed {
  patient: number;
  type: FollowUp['type'];
  day: number;
  hour: number;
  status: FollowUp['status'];
  note: string;
  result?: string;
  completedDay?: number;
  cancelReason?: string;
}

const FOLLOW_UP_SEEDS: FollowUpSeed[] = [
  { patient: 1, type: 'PERIODONTAL', day: 30, hour: 9, status: 'PENDING', note: '牙周基础治疗后 1 个月复查' },
  { patient: 4, type: 'PERIODONTAL', day: -2, hour: 10, status: 'OVERDUE', note: '牙周维护到期未到，需电话提醒' },
  { patient: 2, type: 'POST_OP', day: 2, hour: 9, status: 'PENDING', note: '种植术后 1 周复查拆线' },
  { patient: 8, type: 'POST_OP', day: 3, hour: 10, status: 'PENDING', note: '拔牙后 1 周复诊拆线' },
  { patient: 3, type: 'VISIT', day: 1, hour: 9, status: 'PENDING', note: '全瓷冠戴牙后电话回访' },
  { patient: 9, type: 'VISIT', day: 7, hour: 15, status: 'PENDING', note: '全口义齿初戴后适应情况回访' },
  {
    patient: 6, type: 'REPORT', day: -5, hour: 16, status: 'DONE',
    note: '儿童充填后 3 天回访', result: '已电话回访，家长反馈无不适，已预约窝沟封闭。', completedDay: -5,
  },
  { patient: 12, type: 'MATERIAL', day: 14, hour: 10, status: 'PENDING', note: '提醒患者领取牙周维护套装' },
  {
    patient: 5, type: 'VISIT', day: -1, hour: 11, status: 'CANCELLED',
    note: '正畸复诊提醒', cancelReason: '患者临时改约，已重新安排到本周六。',
  },
];

function buildFollowUps(patients: Patient[]): FollowUp[] {
  return FOLLOW_UP_SEEDS.map((seed, index) => ({
    ...base(`demo-fu-${String(index + 1).padStart(2, '0')}`, at(seed.day - 1, 9)),
    patientId: patients[seed.patient - 1].id,
    type: seed.type,
    dueDate: at(seed.day, seed.hour).slice(0, 16),
    status: seed.status,
    assigneeId: ASSISTANT_ID,
    note: seed.note,
    result: seed.result,
    completedAt: seed.completedDay !== undefined ? at(seed.completedDay, seed.hour) : undefined,
    completedById: seed.completedDay !== undefined ? FRONT_ID : undefined,
    cancelReason: seed.cancelReason,
  }));
}

/* ------------------------------------------------------------------ 库房 */

interface InventorySeed {
  id: string;
  sku: string;
  name: string;
  category: InventoryCategory;
  specification?: string;
  unit: string;
  low: number;
  upper?: number;
  trackBatch?: boolean;
  manufacturer?: string;
  approvalNo?: string;
  location: string;
  supplier: string;
  note?: string;
  inbounds: Array<{ day: number; qty: number; batchNo?: string; expiry?: string; documentNo?: string }>;
  outbounds: Array<{ day: number; qty: number; reason: string; patient?: number }>;
}

const INVENTORY_SEEDS: InventorySeed[] = [
  {
    id: 'demo-inv-01', sku: 'HC-001', name: '一次性口腔检查盘', category: 'CONSUMABLE',
    specification: '含口镜、探针、镊子', unit: '包', low: 60, location: '库房 A 架 1 层', supplier: '康达医疗器械',
    inbounds: [{ day: -30, qty: 200, documentNo: 'RK-20260518-01' }],
    outbounds: [{ day: -20, qty: 40, reason: '门诊日常领用' }, { day: -6, qty: 35, reason: '门诊日常领用' }],
  },
  {
    id: 'demo-inv-02', sku: 'HC-002', name: '丁腈检查手套（M 号）', category: 'CONSUMABLE',
    specification: '100 只 / 盒', unit: '盒', low: 20, location: '库房 A 架 2 层', supplier: '康达医疗器械',
    inbounds: [{ day: -28, qty: 40, documentNo: 'RK-20260520-03' }],
    outbounds: [{ day: -18, qty: 12, reason: '门诊日常领用' }, { day: -4, qty: 8, reason: '门诊日常领用' }],
  },
  {
    id: 'demo-inv-03', sku: 'HC-003', name: '医用外科口罩', category: 'CONSUMABLE',
    specification: '50 只 / 盒', unit: '盒', low: 15, location: '库房 A 架 2 层', supplier: '康达医疗器械',
    inbounds: [{ day: -26, qty: 30, documentNo: 'RK-20260522-01' }],
    outbounds: [{ day: -12, qty: 10, reason: '门诊日常领用' }, { day: -2, qty: 4, reason: '门诊日常领用' }],
  },
  {
    id: 'demo-inv-04', sku: 'YP-001', name: '阿替卡因肾上腺素注射液', category: 'MEDICINE',
    specification: '1.7ml / 支', unit: '支', low: 30, trackBatch: true,
    manufacturer: '法国碧兰公司', approvalNo: '国药准字 HJ20150021',
    location: '库房 B 柜（药品）', supplier: '华信医药',
    inbounds: [
      { day: -40, qty: 60, batchNo: 'B240915', expiry: dayKey(150), documentNo: 'RK-20260508-02' },
      { day: -15, qty: 40, batchNo: 'B250102', expiry: dayKey(320), documentNo: 'RK-20260602-01' },
    ],
    outbounds: [{ day: -10, qty: 18, reason: '临床麻醉领用' }, { day: -3, qty: 7, reason: '临床麻醉领用', patient: 7 }],
  },
  {
    id: 'demo-inv-05', sku: 'YP-002', name: '0.9% 氯化钠注射液 100ml', category: 'MEDICINE',
    specification: '100ml / 瓶', unit: '瓶', low: 20, location: '库房 B 柜（药品）', supplier: '华信医药',
    inbounds: [{ day: -24, qty: 40, documentNo: 'RK-20260524-02' }],
    outbounds: [{ day: -9, qty: 10, reason: '临床冲洗领用' }, { day: -1, qty: 5, reason: '临床冲洗领用' }],
  },
  {
    id: 'demo-inv-06', sku: 'QC-001', name: '牙周探针 PCP-UNC15', category: 'INSTRUMENT',
    specification: '单头、刻度 15mm', unit: '支', low: 3, location: '消毒室器械柜', supplier: '康达医疗器械',
    inbounds: [{ day: -60, qty: 6, documentNo: 'RK-20260418-01' }],
    outbounds: [{ day: -30, qty: 1, reason: '器械损坏报废' }, { day: -7, qty: 1, reason: '器械损坏报废' }],
  },
  {
    id: 'demo-inv-07', sku: 'CL-001', name: '光固化复合树脂 A2', category: 'MATERIAL',
    specification: '4g / 支', unit: '支', low: 5, trackBatch: true,
    manufacturer: '3M 公司', approvalNo: '国械注进 20163631618',
    location: '库房 C 架 1 层', supplier: '康德乐耗材',
    inbounds: [
      { day: -50, qty: 8, batchNo: 'R240701', expiry: dayKey(120), documentNo: 'RK-20260428-01' },
      { day: -10, qty: 6, batchNo: 'R250601', expiry: dayKey(400), documentNo: 'RK-20260607-02' },
    ],
    outbounds: [{ day: -5, qty: 6, reason: '临床充填领用' }],
  },
  {
    id: 'demo-inv-08', sku: 'CL-002', name: '玻璃离子水门汀', category: 'MATERIAL',
    specification: '粉液套装', unit: '盒', low: 3, location: '库房 C 架 1 层', supplier: '康德乐耗材',
    inbounds: [{ day: -35, qty: 8, documentNo: 'RK-20260513-01' }],
    outbounds: [{ day: -16, qty: 3, reason: '临床粘接领用' }],
  },
  {
    id: 'demo-inv-09', sku: 'CL-003', name: '硅橡胶印模材（重体）', category: 'MATERIAL',
    specification: '基质 250ml', unit: '盒', low: 4, trackBatch: true,
    manufacturer: '3M 公司', approvalNo: '国械注进 20172630001',
    location: '库房 C 架 2 层', supplier: '康德乐耗材',
    inbounds: [
      { day: -70, qty: 4, batchNo: 'S240601', expiry: dayKey(35), documentNo: 'RK-20260408-03' },
      { day: -12, qty: 6, batchNo: 'S250701', expiry: dayKey(260), documentNo: 'RK-20260605-01' },
    ],
    outbounds: [{ day: -8, qty: 3, reason: '修复取模领用' }],
  },
  {
    id: 'demo-inv-10', sku: 'HC-004', name: '一次性吸唾管', category: 'CONSUMABLE',
    specification: '100 支 / 包', unit: '包', low: 10, location: '库房 A 架 3 层', supplier: '康达医疗器械',
    inbounds: [{ day: -22, qty: 50, documentNo: 'RK-20260526-02' }],
    outbounds: [{ day: -11, qty: 14, reason: '门诊日常领用' }, { day: -2, qty: 8, reason: '门诊日常领用' }],
  },
  {
    id: 'demo-inv-11', sku: 'YP-003', name: '3% 次氯酸钠冲洗液 100ml', category: 'MEDICINE',
    specification: '100ml / 瓶', unit: '瓶', low: 6, trackBatch: true,
    manufacturer: '华信医药', approvalNo: '国药准字 H20059001',
    location: '库房 B 柜（药品）', supplier: '华信医药',
    note: '开封后 7 天内使用，过期批次须走报损流程。',
    inbounds: [
      { day: -45, qty: 6, batchNo: 'N240801', expiry: dayKey(-10), documentNo: 'RK-20260503-01' },
      { day: -3, qty: 8, batchNo: 'N250901', expiry: dayKey(300), documentNo: 'RK-20260614-01' },
    ],
    outbounds: [{ day: -20, qty: 3, reason: '根管冲洗领用' }],
  },
  {
    id: 'demo-inv-12', sku: 'BG-001', name: 'A4 打印纸', category: 'OFFICE',
    specification: '70g，500 张 / 包', unit: '包', low: 5, location: '前台储物柜', supplier: '文具批发',
    inbounds: [{ day: -18, qty: 10, documentNo: 'RK-20260530-01' }],
    outbounds: [{ day: -6, qty: 4, reason: '病历打印领用' }],
  },
];

interface InventoryBuildResult {
  items: InventoryItem[];
  batches: InventoryBatch[];
  movements: InventoryMovement[];
}

function buildInventory(patients: Patient[]): InventoryBuildResult {
  const items: InventoryItem[] = [];
  const batches: InventoryBatch[] = [];
  const movements: InventoryMovement[] = [];

  INVENTORY_SEEDS.forEach((seed, seedIndex) => {
    let stock = 0;
    let movementIndex = 0;
    let batchIndex = 0;
    const itemBatches: InventoryBatch[] = [];

    type Event = { day: number; kind: 'IN' | 'OUT'; index: number };
    const events: Event[] = [
      ...seed.inbounds.map((entry, index) => ({ day: entry.day, kind: 'IN' as const, index })),
      ...seed.outbounds.map((entry, index) => ({ day: entry.day, kind: 'OUT' as const, index })),
    ].sort((left, right) => left.day - right.day || (left.kind === 'IN' ? -1 : 1));

    events.forEach((event) => {
      const occurredAt = at(event.day, 10, 15);
      let batchId: string | undefined;
      let batchNo: string | undefined;
      let expiryDate: string | undefined;
      if (event.kind === 'IN') {
        const inbound = seed.inbounds[event.index];
        const beforeStock = stock;
        stock = Math.round((stock + inbound.qty) * 1000) / 1000;
        if (inbound.batchNo) {
          batchIndex += 1;
          const batch: InventoryBatch = {
            ...base(`demo-ib-${String(seedIndex + 1).padStart(2, '0')}-${batchIndex}`, occurredAt),
            itemId: seed.id,
            batchNo: inbound.batchNo,
            quantity: inbound.qty,
            receivedQuantity: inbound.qty,
            expiryDate: inbound.expiry,
            supplier: seed.supplier,
            receivedAt: occurredAt,
            status: 'ACTIVE',
          };
          batches.push(batch);
          itemBatches.push(batch);
          batchId = batch.id;
          batchNo = batch.batchNo;
          expiryDate = batch.expiryDate;
        }
        movementIndex += 1;
        movements.push({
          ...base(`demo-imv-${String(seedIndex + 1).padStart(2, '0')}-${movementIndex}`, occurredAt),
          itemId: seed.id,
          type: 'IN',
          quantity: inbound.qty,
          stockBefore: beforeStock,
          stockAfter: stock,
          reason: '采购入库',
          operatorId: ASSISTANT_ID,
          occurredAt,
          batchId,
          batchNo,
          expiryDate,
          documentNo: inbound.documentNo,
        });
      } else {
        const outbound = seed.outbounds[event.index];
        const beforeStock = stock;
        stock = Math.round((stock - outbound.qty) * 1000) / 1000;
        let remaining = outbound.qty;
        const usedBatches: string[] = [];
        itemBatches
          .filter((batch) => batch.quantity > 0 && batch.status === 'ACTIVE')
          .sort((left, right) => (left.expiryDate ?? '9999-12-31').localeCompare(right.expiryDate ?? '9999-12-31'))
          .forEach((batch) => {
            if (remaining <= 0) return;
            const take = Math.min(remaining, batch.quantity);
            batch.quantity = Math.round((batch.quantity - take) * 1000) / 1000;
            batch.status = batch.quantity <= 0 ? 'EXHAUSTED' : 'ACTIVE';
            remaining -= take;
            usedBatches.push(batch.batchNo);
          });
        movementIndex += 1;
        movements.push({
          ...base(`demo-imv-${String(seedIndex + 1).padStart(2, '0')}-${movementIndex}`, occurredAt),
          itemId: seed.id,
          type: 'OUT',
          quantity: -outbound.qty,
          stockBefore: beforeStock,
          stockAfter: stock,
          reason: outbound.reason,
          operatorId: ASSISTANT_ID,
          occurredAt,
          batchNo: usedBatches.join(' / ') || undefined,
          patientId: outbound.patient ? patients[outbound.patient - 1].id : undefined,
        });
      }
    });

    items.push({
      ...base(seed.id, at(-60, 9)),
      sku: seed.sku,
      name: seed.name,
      category: seed.category,
      specification: seed.specification,
      unit: seed.unit,
      stock,
      lowStockThreshold: seed.low,
      upperStockThreshold: seed.upper,
      expiryWarnDays: 90,
      trackBatch: seed.trackBatch ?? false,
      manufacturer: seed.manufacturer,
      approvalNo: seed.approvalNo,
      location: seed.location,
      supplier: seed.supplier,
      note: seed.note,
      active: true,
    });
  });
  return { items, batches, movements };
}

/* ------------------------------------------------------------------ 技加工 */

const LAB_FACTORIES: Array<Pick<LabFactory, 'id' | 'name' | 'contactName' | 'phone' | 'address' | 'defaultLeadDays'>> = [
  { id: 'demo-labf-01', name: '华艺义齿加工中心', contactName: '刘师傅', phone: '022-8888 1001', address: '南开区工业园 12 号', defaultLeadDays: 7 },
  { id: 'demo-labf-02', name: '康泰数字化口腔', contactName: '孙经理', phone: '022-8888 2002', address: '滨海新区科技园 6 号', defaultLeadDays: 5 },
  { id: 'demo-labf-03', name: '精工种植修复中心', contactName: '赵工', phone: '022-8888 3003', address: '河西区医疗器械园 3 号', defaultLeadDays: 10 },
];

interface LabSeed {
  id: string;
  day: number;
  patient: number;
  factory: number;
  category: string;
  itemName: string;
  toothCodes?: string;
  shade?: string;
  quantity: number;
  status: LabOrderStatus;
  expectedDay: number;
  note?: string;
  cancelReason?: string;
}

const LAB_SEEDS: LabSeed[] = [
  {
    id: 'demo-lab-01', day: -12, patient: 3, factory: 0, category: '固定义齿', itemName: '氧化锆全冠',
    toothCodes: '16', shade: 'A2', quantity: 1, status: 'COMPLETED', expectedDay: -4,
  },
  {
    id: 'demo-lab-02', day: -9, patient: 9, factory: 0, category: '活动义齿', itemName: '全口义齿',
    quantity: 1, status: 'READY_FOR_TRY_IN', expectedDay: 2, note: '蜡型试戴后确认咬合关系。',
  },
  {
    id: 'demo-lab-03', day: -8, patient: 11, factory: 1, category: '美学修复', itemName: '全瓷贴面',
    toothCodes: '11、21', shade: 'BL2', quantity: 2, status: 'IN_PRODUCTION', expectedDay: 3,
  },
  {
    id: 'demo-lab-04', day: -6, patient: 2, factory: 2, category: '种植修复', itemName: '种植上部结构',
    toothCodes: '36', shade: 'A3', quantity: 1, status: 'IN_PRODUCTION', expectedDay: 6,
  },
  {
    id: 'demo-lab-05', day: -5, patient: 5, factory: 1, category: '正畸', itemName: '压膜保持器',
    quantity: 1, status: 'SENT', expectedDay: 1,
  },
  {
    id: 'demo-lab-06', day: -4, patient: 4, factory: 0, category: '牙周', itemName: '牙周夹板',
    toothCodes: '33-43', quantity: 1, status: 'SENT', expectedDay: 4,
  },
  {
    id: 'demo-lab-07', day: -2, patient: 1, factory: 1, category: '其他', itemName: '夜磨牙垫',
    quantity: 1, status: 'DRAFT', expectedDay: 5, note: '待患者确认颜色与厚度。',
  },
  {
    id: 'demo-lab-08', day: -10, patient: 8, factory: 0, category: '临时修复', itemName: '临时冠',
    toothCodes: '28', quantity: 1, status: 'CANCELLED', expectedDay: -5,
    cancelReason: '患者改约外院修复，加工单取消。',
  },
];

function buildLabs(patients: Patient[], encounters: Encounter[]) {
  const factories: LabFactory[] = LAB_FACTORIES.map((seed) => ({
    ...base(seed.id, at(-120, 9)),
    name: seed.name,
    contactName: seed.contactName,
    phone: seed.phone,
    address: seed.address,
    defaultLeadDays: seed.defaultLeadDays,
    active: true,
  }));
  const orders: LabOrder[] = [];
  const events: LabProgressEvent[] = [];
  const steps: Array<{ status: LabOrderStatus; action: LabProgressEvent['action']; offset: number; note: string }> = [
    { status: 'DRAFT', action: 'CREATED', offset: 0, note: '建立加工单' },
    { status: 'SENT', action: 'SENT', offset: 1, note: '已发送至加工厂' },
    { status: 'IN_PRODUCTION', action: 'PRODUCTION_STARTED', offset: 2, note: '加工厂开始制作' },
    { status: 'READY_FOR_TRY_IN', action: 'READY_FOR_TRY_IN', offset: 5, note: '加工完成，待试戴' },
    { status: 'COMPLETED', action: 'COMPLETED', offset: 7, note: '试戴完成，已交付患者' },
  ];
  const orderStatuses: LabOrderStatus[] = ['DRAFT', 'SENT', 'IN_PRODUCTION', 'READY_FOR_TRY_IN', 'COMPLETED'];

  LAB_SEEDS.forEach((seed, seedIndex) => {
    const factory = LAB_FACTORIES[seed.factory];
    const encounter = encounters.find((item) => item.patientId === patients[seed.patient - 1].id);
    const createdAt = at(seed.day, 11);
    const sentAt = orderStatuses.indexOf(seed.status) >= 1 ? at(seed.day + 1, 11) : undefined;
    const receivedAt = ['READY_FOR_TRY_IN', 'COMPLETED'].includes(seed.status) ? at(seed.day + 5, 15) : undefined;
    const tryInAt = seed.status === 'COMPLETED' ? at(seed.day + 6, 10) : undefined;
    const completedAt = seed.status === 'COMPLETED' ? at(seed.day + 7, 10) : undefined;
    orders.push({
      ...base(seed.id, createdAt),
      orderNo: `LAB-${dayKey(seed.day).replaceAll('-', '')}-${String(seedIndex + 1).padStart(3, '0')}`,
      patientId: patients[seed.patient - 1].id,
      encounterId: encounter?.id,
      dentistId: DENTIST_ID,
      labName: factory.name,
      labContact: factory.phone,
      category: seed.category,
      itemName: seed.itemName,
      toothCodes: seed.toothCodes,
      shade: seed.shade,
      quantity: seed.quantity,
      status: seed.status,
      expectedAt: dayKey(seed.expectedDay),
      sentAt,
      receivedAt,
      tryInAt,
      completedAt,
      cancelledAt: seed.status === 'CANCELLED' ? at(seed.day + 2, 16) : undefined,
      note: seed.note,
      cancelReason: seed.cancelReason,
    });
    const reachedIndex = seed.status === 'CANCELLED'
      ? 1
      : Math.max(0, orderStatuses.indexOf(seed.status));
    for (let index = 0; index <= reachedIndex; index += 1) {
      const step = steps[index];
      events.push({
        ...base(`demo-lpe-${String(seedIndex + 1).padStart(2, '0')}-${index + 1}`, at(seed.day + step.offset, 11)),
        orderId: seed.id,
        action: step.action,
        fromStatus: index === 0 ? undefined : steps[index - 1].status,
        toStatus: step.status,
        note: step.note,
        operatorId: index <= 1 ? FRONT_ID : DENTIST_ID,
        occurredAt: at(seed.day + step.offset, 11),
      });
    }
    if (seed.status === 'CANCELLED') {
      events.push({
        ...base(`demo-lpe-${String(seedIndex + 1).padStart(2, '0')}-9`, at(seed.day + 2, 16)),
        orderId: seed.id,
        action: 'CANCELLED',
        fromStatus: 'SENT',
        toStatus: 'CANCELLED',
        note: seed.cancelReason,
        operatorId: FRONT_ID,
        occurredAt: at(seed.day + 2, 16),
      });
    }
  });
  return { factories, orders, events };
}

/* ------------------------------------------------------------------ 财务 */

interface FinanceSeed {
  day: number;
  type: FinanceTransaction['type'];
  category: FinanceCategory;
  amount: number;
  method: FinancePaymentMethod;
  summary: string;
  patient?: number;
  counterparty?: string;
  status?: FinanceTransaction['status'];
  voidReason?: string;
}

const FINANCE_SEEDS: FinanceSeed[] = [
  { day: -14, type: 'INCOME', category: 'TREATMENT', amount: 2680, method: 'WECHAT', summary: '牙周基础治疗费', patient: 1 },
  { day: -12, type: 'INCOME', category: 'TREATMENT', amount: 3800, method: 'BANK_CARD', summary: '16 全瓷冠修复（首款）', patient: 3 },
  { day: -10, type: 'INCOME', category: 'EXAM', amount: 680, method: 'WECHAT', summary: '正畸初诊检查与资料采集', patient: 5 },
  { day: -9, type: 'INCOME', category: 'TREATMENT', amount: 1200, method: 'ALIPAY', summary: '46 根管治疗', patient: 7 },
  { day: -8, type: 'INCOME', category: 'EXAM', amount: 480, method: 'WECHAT', summary: '种植咨询与 CBCT 检查', patient: 2 },
  { day: -7, type: 'INCOME', category: 'TREATMENT', amount: 380, method: 'CASH', summary: '28 阻生齿拔除', patient: 8 },
  { day: -6, type: 'INCOME', category: 'TREATMENT', amount: 2400, method: 'BANK_CARD', summary: '牙周基础治疗（右上象限）', patient: 4 },
  { day: -5, type: 'INCOME', category: 'TREATMENT', amount: 320, method: 'WECHAT', summary: '儿童充填与全口涂氟', patient: 6 },
  { day: -4, type: 'INCOME', category: 'TREATMENT', amount: 6800, method: 'BANK_CARD', summary: '全口义齿制作', patient: 9 },
  { day: -4, type: 'INCOME', category: 'TREATMENT', amount: 1500, method: 'WECHAT', summary: '会员洁牙套餐', patient: 10, status: 'VOID', voidReason: '重复登记，已作废重开' },
  { day: -3, type: 'INCOME', category: 'HYGIENE', amount: 198, method: 'WECHAT', summary: '全口洁牙', patient: 10 },
  { day: -3, type: 'INCOME', category: 'TREATMENT', amount: 1200, method: 'ALIPAY', summary: '牙周维护治疗', patient: 12 },
  { day: -2, type: 'INCOME', category: 'TREATMENT', amount: 1680, method: 'WECHAT', summary: '冷光美白治疗', patient: 11 },
  { day: -2, type: 'INCOME', category: 'TREATMENT', amount: 2000, method: 'BANK_CARD', summary: '16 全瓷冠修复（尾款）', patient: 3 },
  { day: -1, type: 'INCOME', category: 'TREATMENT', amount: 7800, method: 'BANK_TRANSFER', summary: '36 种植手术', patient: 2 },
  { day: 0, type: 'INCOME', category: 'TREATMENT', amount: 360, method: 'WECHAT', summary: '牙周维护复查与洁治', patient: 1 },
  { day: -25, type: 'EXPENSE', category: 'LAB', amount: 2400, method: 'BANK_TRANSFER', summary: '义齿加工费（华艺）', counterparty: '华艺义齿加工中心' },
  { day: -20, type: 'EXPENSE', category: 'MATERIAL', amount: 1860, method: 'BANK_TRANSFER', summary: '一次性耗材采购', counterparty: '康达医疗器械' },
  { day: -15, type: 'EXPENSE', category: 'RENT', amount: 12000, method: 'BANK_TRANSFER', summary: '门诊房租', counterparty: '物业公司' },
  { day: -10, type: 'EXPENSE', category: 'SALARY', amount: 26000, method: 'BANK_TRANSFER', summary: '员工工资发放', counterparty: '工资代发' },
  { day: -8, type: 'EXPENSE', category: 'UTILITIES', amount: 860, method: 'ALIPAY', summary: '水电费', counterparty: '供电公司' },
  { day: -6, type: 'EXPENSE', category: 'MARKETING', amount: 1500, method: 'BANK_CARD', summary: '美团门店推广费', counterparty: '美团' },
  { day: -3, type: 'EXPENSE', category: 'LAB', amount: 3200, method: 'BANK_TRANSFER', summary: '种植上部结构加工费', counterparty: '精工种植修复中心' },
  { day: -1, type: 'EXPENSE', category: 'MATERIAL', amount: 980, method: 'WECHAT', summary: '一次性检查盘补货', counterparty: '康达医疗器械' },
  { day: -40, type: 'INCOME', category: 'TREATMENT', amount: 1200, method: 'WECHAT', summary: '15 树脂充填', patient: 3 },
  { day: -48, type: 'INCOME', category: 'HYGIENE', amount: 600, method: 'ALIPAY', summary: '全口洁牙', patient: 10 },
  { day: -78, type: 'INCOME', category: 'TREATMENT', amount: 1800, method: 'BANK_CARD', summary: '牙周基础治疗（复诊）', patient: 1 },
  { day: -108, type: 'INCOME', category: 'TREATMENT', amount: 2400, method: 'WECHAT', summary: '根管治疗（后牙）', patient: 7 },
  { day: -138, type: 'INCOME', category: 'TREATMENT', amount: 2200, method: 'BANK_TRANSFER', summary: '牙周维护治疗', patient: 12 },
  { day: -150, type: 'EXPENSE', category: 'LAB', amount: 2800, method: 'BANK_TRANSFER', summary: '固定修复加工费', counterparty: '华艺义齿加工中心' },
];

function buildFinance(patients: Patient[]): FinanceTransaction[] {
  const counters = new Map<string, number>();
  return FINANCE_SEEDS.map((seed, index) => {
    const date = dayKey(seed.day);
    const sequence = (counters.get(date) ?? 0) + 1;
    counters.set(date, sequence);
    return {
      ...base(`demo-fin-${String(index + 1).padStart(2, '0')}`, at(seed.day, 17)),
      transactionNo: `FIN-${date.replaceAll('-', '')}-${String(sequence).padStart(3, '0')}`,
      type: seed.type,
      category: seed.category,
      amountFen: Math.round(seed.amount * 100),
      occurredAt: date,
      paymentMethod: seed.method,
      summary: seed.summary,
      counterparty: seed.counterparty,
      patientId: seed.patient ? patients[seed.patient - 1].id : undefined,
      status: seed.status ?? 'ACTIVE',
      recordedBy: FRONT_ID,
      voidedAt: seed.status === 'VOID' ? at(seed.day, 18) : undefined,
      voidedBy: seed.status === 'VOID' ? ADMIN_ID : undefined,
      voidReason: seed.voidReason,
    };
  });
}

/* ------------------------------------------------------------------ 应收与会员 */

function receivableCategory(summary: string, category: FinanceCategory): string {
  if (category === 'EXAM') return '检查';
  if (category === 'HYGIENE') return '牙周 / 洁牙';
  if (summary.includes('种植')) return '种植';
  if (summary.includes('正畸')) return '正畸';
  if (summary.includes('冠') || summary.includes('贴面') || summary.includes('义齿') || summary.includes('美白')) return '修复';
  if (summary.includes('牙周') || summary.includes('洁牙')) return '牙周 / 洁牙';
  return '治疗';
}

function buildReceivables(patients: Patient[], encounters: Encounter[], finance: FinanceTransaction[]): Receivable[] {
  const bills: Receivable[] = [];
  let sequence = 0;
  // 已收款流水对应一张已结清应收单，形成“应收—实收”的对应关系。
  finance.forEach((tx) => {
    if (tx.type !== 'INCOME' || tx.status !== 'ACTIVE' || !tx.patientId) return;
    if (!['TREATMENT', 'EXAM', 'HYGIENE'].includes(tx.category)) return;
    sequence += 1;
    const id = `demo-rec-${String(sequence).padStart(2, '0')}`;
    const encounter = encounters.find((item) => item.patientId === tx.patientId && item.status === 'COMPLETED');
    bills.push({
      ...base(id, at(-90, 9)),
      billNo: `AR-${tx.occurredAt.replaceAll('-', '')}-${String(sequence).padStart(3, '0')}`,
      patientId: tx.patientId,
      encounterId: encounter?.id,
      dentistId: DENTIST_ID,
      issuedAt: tx.occurredAt,
      dueDate: tx.occurredAt,
      items: [{
        name: tx.summary,
        category: receivableCategory(tx.summary, tx.category),
        quantity: 1,
        unitPriceFen: tx.amountFen,
        amountFen: tx.amountFen,
      }],
      totalFen: tx.amountFen,
      receivedFen: tx.amountFen,
      status: 'PAID',
    });
    tx.receivableId = id;
  });

  // 分期、欠费与未结清账单，用于应收/实收对比与欠费统计。
  const extras: Array<{ patient: number; day: number; category: string; name: string; total: number; received: number; dueDay?: number }> = [
    { patient: 2, day: -6, category: '种植', name: '36 种植体植入（分期）', total: 12800, received: 8000, dueDay: -2 },
    { patient: 4, day: -4, category: '牙周 / 洁牙', name: '全口牙周基础治疗', total: 4800, received: 0, dueDay: -1 },
    { patient: 5, day: -10, category: '正畸', name: '固定矫治首期费用', total: 6800, received: 3000, dueDay: 5 },
    { patient: 6, day: -5, category: '正畸', name: '儿童早期矫治评估与矫治器', total: 6800, received: 3000, dueDay: 10 },
    { patient: 11, day: -2, category: '修复', name: '全瓷贴面（11、21）', total: 6000, received: 3000, dueDay: 7 },
  ];
  extras.forEach((entry) => {
    sequence += 1;
    const id = `demo-rec-${String(sequence).padStart(2, '0')}`;
    const issuedAt = dayKey(entry.day);
    bills.push({
      ...base(id, at(entry.day, 16)),
      billNo: `AR-${issuedAt.replaceAll('-', '')}-${String(sequence).padStart(3, '0')}`,
      patientId: patients[entry.patient - 1].id,
      encounterId: encounters.find((item) => item.patientId === patients[entry.patient - 1].id)?.id,
      dentistId: DENTIST_ID,
      issuedAt,
      dueDate: entry.dueDay === undefined ? undefined : dayKey(entry.dueDay),
      items: [{
        name: entry.name,
        category: entry.category,
        quantity: 1,
        unitPriceFen: entry.total * 100,
        amountFen: entry.total * 100,
      }],
      totalFen: entry.total * 100,
      receivedFen: entry.received * 100,
      status: entry.received <= 0 ? 'OPEN' : entry.received >= entry.total ? 'PAID' : 'PARTIAL',
      note: entry.received > 0 ? `已收 ${entry.received} 元，余款待收。` : '尚未收款。',
    });
  });
  return bills;
}

const MEMBERSHIP_SEEDS: Array<{ patient: number; plan: string; level: Membership['level']; start: number; fee: number; renewal: boolean }> = [
  { patient: 1, plan: 'VIP 年卡', level: 'VIP', start: -100, fee: 1999, renewal: false },
  { patient: 2, plan: '基础年卡', level: 'BASIC', start: -200, fee: 999, renewal: false },
  { patient: 3, plan: 'VIP 年卡', level: 'VIP', start: -400, fee: 1999, renewal: true },
  { patient: 10, plan: '洁牙年卡', level: 'BASIC', start: -30, fee: 1500, renewal: true },
  { patient: 12, plan: '家庭卡', level: 'FAMILY', start: -60, fee: 2999, renewal: false },
  { patient: 4, plan: '基础年卡', level: 'BASIC', start: -420, fee: 999, renewal: false },
  { patient: 8, plan: '洁牙年卡', level: 'BASIC', start: -10, fee: 1500, renewal: true },
  { patient: 11, plan: 'VIP 年卡', level: 'VIP', start: -5, fee: 1999, renewal: false },
];

function buildMemberships(patients: Patient[]): Membership[] {
  return MEMBERSHIP_SEEDS.map((seed, index) => {
    const start = new Date();
    start.setDate(start.getDate() + seed.start);
    const end = new Date(start);
    end.setFullYear(end.getFullYear() + 1);
    const endKey = `${end.getFullYear()}-${pad(end.getMonth() + 1)}-${pad(end.getDate())}`;
    return {
      ...base(`demo-mem-${String(index + 1).padStart(2, '0')}`, at(seed.start, 10)),
      patientId: patients[seed.patient - 1].id,
      planName: seed.plan,
      level: seed.level,
      startDate: dayKey(seed.start),
      endDate: endKey,
      feeFen: seed.fee * 100,
      status: endKey >= dayKey(0) ? 'ACTIVE' : 'EXPIRED',
      isRenewal: seed.renewal,
      note: seed.renewal ? '续开会员' : undefined,
    };
  });
}

/* ------------------------------------------------------------------ 咨询 */

interface ConsultationSeed {
  patient: number;
  day: number;
  hour: number;
  project: string;
  chiefComplaint: string;
  intraoral: string;
  suggestion: string;
  feePlan: string;
  pendingPlan?: string;
  communication?: string;
  lostReason?: string;
  intent: Consultation['dealIntent'];
  intentNote?: string;
}

const CONSULTATION_SEEDS: ConsultationSeed[] = [
  {
    patient: 3, day: -12, hour: 11, project: '全瓷冠修复', chiefComplaint: '上前牙变色，影响美观',
    intraoral: '16 大面积充填体，颜色不协调，牙龈边缘轻度红肿', suggestion: '全瓷冠修复，同期牙周洁治',
    feePlan: '3800 元 / 颗，共 1 颗', communication: '已说明全瓷冠与烤瓷冠的区别及质保范围',
    intent: 'HIGH', intentNote: '当场取模，已交首款。',
  },
  {
    patient: 5, day: -10, hour: 11, project: '隐形矫治', chiefComplaint: '牙列拥挤，希望隐形矫治',
    intraoral: '上颌拥挤 4mm，咬合关系基本正常', suggestion: '隐形矫治或固定矫治均可',
    feePlan: '隐形矫治 28000 元，固定矫治 18000 元', pendingPlan: '回家与家长商量，3 天后电话回访',
    communication: '已发送两种方案对比资料', intent: 'MEDIUM', intentNote: '价格敏感，重点考虑分期。',
  },
  {
    patient: 11, day: -6, hour: 16, project: '全瓷贴面', chiefComplaint: '前牙形态不满意，希望改善笑容',
    intraoral: '11、21 轻度扭转，釉质完整', suggestion: '全瓷贴面 2 颗，或树脂修复',
    feePlan: '贴面 3000 元 / 颗，共 6000 元', communication: '已展示同类案例照片',
    intent: 'HIGH', intentNote: '已预约下周取模。',
  },
  {
    patient: 6, day: -5, hour: 10, project: '儿童早期矫治', chiefComplaint: '家长担心孩子牙列拥挤',
    intraoral: '混合牙列，下颌轻度拥挤，未见反𬌗', suggestion: '观察替牙期，必要时早期干预',
    feePlan: '早期矫治评估 300 元', pendingPlan: '半年后复查，暂不干预',
    intent: 'LOW', intentNote: '家长选择先观察。',
  },
  {
    patient: 10, day: -3, hour: 9, project: '会员洁牙套餐', chiefComplaint: '口腔异味，希望定期洁牙',
    intraoral: '牙石（+），牙龈轻度红肿', suggestion: '每年 1-2 次洁牙，建议办会员套餐',
    feePlan: '会员洁牙套餐 1500 元 / 3 次', communication: '介绍会员权益与复诊提醒服务',
    intent: 'MEDIUM', intentNote: '已加微信，待发套餐详情。',
  },
];

function buildConsultations(patients: Patient[]): Consultation[] {
  return CONSULTATION_SEEDS.map((seed, index) => ({
    ...base(`demo-cons-${String(index + 1).padStart(2, '0')}`, at(seed.day, seed.hour)),
    patientId: patients[seed.patient - 1].id,
    visitedAt: at(seed.day, seed.hour).slice(0, 16),
    project: seed.project,
    chiefComplaint: seed.chiefComplaint,
    consultantId: FRONT_ID,
    intraoral: seed.intraoral,
    suggestion: seed.suggestion,
    feePlan: seed.feePlan,
    pendingPlan: seed.pendingPlan,
    communication: seed.communication,
    lostReason: seed.lostReason,
    dealIntent: seed.intent,
    intentNote: seed.intentNote,
  }));
}

/* ------------------------------------------------------------------ 排班 */

function buildSchedules(): DoctorSchedule[] {
  const schedules: DoctorSchedule[] = [];
  for (let offset = -3; offset <= 10; offset += 1) {
    const date = new Date();
    date.setDate(date.getDate() + offset);
    const rest = date.getDay() === 0;
    schedules.push({
      ...base(`demo-sch-${String(offset + 3).padStart(2, '0')}`, at(-10, 9)),
      dentistId: DENTIST_ID,
      workDate: dayKey(offset),
      status: rest ? 'REST' : 'WORK',
      periods: rest ? [] : [{ start: '08:30', end: '12:00' }, { start: '13:30', end: '18:00' }],
      note: rest ? '周日休息' : undefined,
    });
  }
  return schedules;
}

/* ------------------------------------------------------------------ 载入 */

export async function hasDemoDataset(): Promise<boolean> {
  return !!(await db.meta.get(DEMO_DATASET_KEY));
}

export async function loadDemoDataset(): Promise<DemoLoadResult> {
  const loaded = await hasDemoDataset();
  const existing = await db.patients.where('chartNo').equals('DEMO-0001').first();
  if (loaded || existing) {
    if (!loaded) await db.meta.put({ key: DEMO_DATASET_KEY, value: nowIso() });
    return {
      alreadyLoaded: true, patients: 0, encounters: 0, exams: 0, reports: 0, followUps: 0,
      inventoryItems: 0, labOrders: 0, finance: 0, consultations: 0,
    };
  }

  const patients = buildPatients();
  // 清理早期版本的演示患者（DEMO-001/002）及其演示就诊，避免与本次测试数据重复。
  const legacy = await db.patients.filter((patient) => patient.chartNo === 'DEMO-001' || patient.chartNo === 'DEMO-002').toArray();
  if (legacy.length) {
    const legacyIds = legacy.map((patient) => patient.id);
    await db.encounters.filter((encounter) => legacyIds.includes(encounter.patientId)).delete();
    await db.patients.bulkDelete(legacyIds);
  }
  const encounters = buildEncounters(patients);
  const lastVisit = new Map<string, string>();
  encounters.forEach((encounter) => {
    if (encounter.status !== 'COMPLETED' || !encounter.completedAt) return;
    const current = lastVisit.get(encounter.patientId);
    if (!current || encounter.completedAt > current) lastVisit.set(encounter.patientId, encounter.completedAt);
  });
  patients.forEach((patient) => {
    patient.lastVisitAt = lastVisit.get(patient.id);
  });

  const encounterOf = (patientIndex: number) =>
    encounters.find((item) => item.patientId === patients[patientIndex - 1].id)?.id;

  const exams = [
    buildExam({
      id: 'demo-per-01', patientId: patients[0].id, encounterId: encounterOf(1),
      examNo: `PER-${new Date().getFullYear()}-0001`, daysAgo: 14, status: 'CONFIRMED', followUpDate: dayKey(30),
    }),
    buildExam({
      id: 'demo-per-02', patientId: patients[3].id, encounterId: encounterOf(4),
      examNo: `PER-${new Date().getFullYear()}-0002`, daysAgo: 6, status: 'CONFIRMED', deep: true,
    }),
    buildExam({
      id: 'demo-per-03', patientId: patients[11].id, encounterId: encounterOf(12),
      examNo: `PER-${new Date().getFullYear()}-0003`, daysAgo: 1, status: 'DRAFT',
    }),
  ];

  const examVersionIds = exams.map((exam) => exam.version.id);

  const reports: Report[] = [
    {
      ...base('demo-rpt-01', at(-1, 9)),
      patientId: patients[0].id,
      encounterId: encounterOf(1),
      reportNo: 'DEMO-RPT-0001',
      title: '牙周基础治疗后复查报告',
      status: 'PUBLISHED',
      currentVersionId: 'demo-rpv-01',
      publishedVersionId: 'demo-rpv-01',
      authorId: DENTIST_ID,
      signedById: DENTIST_ID,
      publishedAt: at(-1, 10),
      followUpDate: dayKey(30),
    },
    {
      ...base('demo-rpt-02', at(-2, 15)),
      patientId: patients[3].id,
      encounterId: encounterOf(4),
      reportNo: 'DEMO-RPT-0002',
      title: '重度牙周炎检查报告（草稿）',
      status: 'DRAFT',
      currentVersionId: 'demo-rpv-02',
      authorId: ASSISTANT_ID,
    },
  ];

  const reportVersions: ReportVersion[] = [
    {
      ...base('demo-rpv-01', at(-1, 9)),
      reportId: 'demo-rpt-01',
      version: 1,
      examVersionIds: [examVersionIds[0]],
      assetIds: [],
      findings: '全口牙龈颜色转粉，BOP 12%，PD 2-4mm，菌斑控制良好；下前牙区牙石少量。',
      diagnosis: '慢性牙周炎（维护期）。',
      advice: '每 3-6 个月牙周维护一次，坚持使用牙线与牙间隙刷。',
      patientSummary: '本次复查牙周炎症明显减轻，请按约每 3-6 个月复查。',
      createdBy: ASSISTANT_ID,
      submittedAt: at(-1, 9, 30),
      signedAt: at(-1, 9, 50),
      publishedAt: at(-1, 10),
    },
    {
      ...base('demo-rpv-02', at(-2, 15)),
      reportId: 'demo-rpt-02',
      version: 1,
      examVersionIds: [examVersionIds[1]],
      assetIds: [],
      findings: '全口 PD 4-7mm，BOP 48%，多颗后牙探诊深度大于 6mm，菌斑控制差。',
      diagnosis: '慢性牙周炎（重度）。',
      advice: '建议分象限完成牙周基础治疗，1 个月后复查。',
      patientSummary: '牙周炎症较重，需要按计划完成牙周治疗。',
      createdBy: ASSISTANT_ID,
    },
  ];

  const followUps = buildFollowUps(patients);
  const inventory = buildInventory(patients);
  const labs = buildLabs(patients, encounters);
  const finance = buildFinance(patients);
  const receivables = buildReceivables(patients, encounters, finance);
  const memberships = buildMemberships(patients);
  const consultations = buildConsultations(patients);
  const schedules = buildSchedules();

  await db.transaction('rw', [
    db.patients, db.encounters, db.exams, db.examVersions, db.teeth, db.sites,
    db.reports, db.reportVersions, db.followUps,
    db.inventoryItems, db.inventoryBatches, db.inventoryMovements,
    db.labFactories, db.labOrders, db.labProgressEvents,
    db.financeTransactions, db.receivables, db.memberships, db.consultations, db.doctorSchedules, db.meta,
  ], async () => {
    await db.patients.bulkPut(patients);
    await db.encounters.bulkPut(encounters);
    await db.exams.bulkPut(exams.map((exam) => exam.exam));
    await db.examVersions.bulkPut(exams.map((exam) => exam.version));
    await db.teeth.bulkPut(exams.flatMap((exam) => exam.teeth));
    await db.sites.bulkPut(exams.flatMap((exam) => exam.sites));
    await db.reports.bulkPut(reports);
    await db.reportVersions.bulkPut(reportVersions);
    await db.followUps.bulkPut(followUps);
    await db.inventoryItems.bulkPut(inventory.items);
    await db.inventoryBatches.bulkPut(inventory.batches);
    await db.inventoryMovements.bulkPut(inventory.movements);
    await db.labFactories.bulkPut(labs.factories);
    await db.labOrders.bulkPut(labs.orders);
    await db.labProgressEvents.bulkPut(labs.events);
    await db.financeTransactions.bulkPut(finance);
    await db.receivables.bulkPut(receivables);
    await db.memberships.bulkPut(memberships);
    await db.consultations.bulkPut(consultations);
    await db.doctorSchedules.bulkPut(schedules);
    await db.meta.put({ key: DEMO_DATASET_KEY, value: nowIso() });
  });

  await recordAudit({
    actorId: FRONT_ID, action: 'CREATE', entityType: 'Patient', entityId: patients[0].id,
    summary: '新建患者 周静（DEMO-0001）', metadata: { demo: true },
  });
  await recordAudit({
    actorId: FRONT_ID, action: 'CREATE', entityType: 'Encounter', entityId: encounters[0].id,
    summary: '建立就诊：周静，沟通牙周基础治疗方案', metadata: { demo: true },
  });
  await recordAudit({
    actorId: DENTIST_ID, action: 'CONFIRM', entityType: 'PeriodontalExam', entityId: 'demo-per-01',
    summary: '确认牙周检查 PER-0001（演示）', metadata: { demo: true },
  });
  await recordAudit({
    actorId: DENTIST_ID, action: 'PUBLISH', entityType: 'Report', entityId: 'demo-rpt-01',
    summary: '发布报告 DEMO-RPT-0001', metadata: { demo: true },
  });
  await recordAudit({
    actorId: FRONT_ID, action: 'CREATE', entityType: 'LabOrder', entityId: 'demo-lab-01',
    summary: '新建技加工单：氧化锆全冠（16）', metadata: { demo: true },
  });
  await recordAudit({
    actorId: FRONT_ID, action: 'CREATE', entityType: 'FinanceTransaction', entityId: 'demo-fin-01',
    summary: '登记收入：牙周基础治疗费 2680 元', metadata: { demo: true },
  });

  return {
    alreadyLoaded: false,
    patients: patients.length,
    encounters: encounters.length,
    exams: exams.length,
    reports: reports.length,
    followUps: followUps.length,
    inventoryItems: inventory.items.length,
    labOrders: labs.orders.length,
    finance: finance.length,
    consultations: consultations.length,
  };
}

export async function clearDemoDataset(): Promise<void> {
  await db.transaction('rw', [
    db.patients, db.familyRelations, db.encounters, db.exams, db.examVersions, db.teeth, db.sites,
    db.reports, db.reportVersions, db.followUps,
    db.inventoryItems, db.inventoryBatches, db.inventoryMovements,
    db.labFactories, db.labOrders, db.labProgressEvents,
    db.financeTransactions, db.receivables, db.memberships, db.consultations, db.doctorSchedules,
    db.auditEvents, db.meta,
  ], async () => {
    const isDemo = (record: { id: string }) => record.id.startsWith('demo-');
    const demoPatientIds = await db.patients.filter(isDemo).primaryKeys();
    if (demoPatientIds.length) {
      await db.familyRelations.filter((relation) =>
        demoPatientIds.includes(relation.patientId) || demoPatientIds.includes(relation.relativePatientId)).delete();
    }
    await db.patients.filter(isDemo).delete();
    await db.encounters.filter(isDemo).delete();
    await db.exams.filter(isDemo).delete();
    await db.examVersions.filter(isDemo).delete();
    await db.teeth.filter(isDemo).delete();
    await db.sites.filter(isDemo).delete();
    await db.reports.filter(isDemo).delete();
    await db.reportVersions.filter(isDemo).delete();
    await db.followUps.filter(isDemo).delete();
    await db.inventoryItems.filter(isDemo).delete();
    await db.inventoryBatches.filter(isDemo).delete();
    await db.inventoryMovements.filter(isDemo).delete();
    await db.labFactories.filter(isDemo).delete();
    await db.labOrders.filter(isDemo).delete();
    await db.labProgressEvents.filter(isDemo).delete();
    await db.financeTransactions.filter(isDemo).delete();
    await db.receivables.filter(isDemo).delete();
    await db.memberships.filter(isDemo).delete();
    await db.consultations.filter(isDemo).delete();
    await db.doctorSchedules.filter(isDemo).delete();
    const audits = await db.auditEvents.filter((event) => event.metadata?.demo === true).toArray();
    if (audits.length) await db.auditEvents.bulkDelete(audits.map((event) => event.id));
    await db.meta.delete(DEMO_DATASET_KEY);
  });
}
