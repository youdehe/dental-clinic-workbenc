import type {
  AssetCategory,
  EncounterStatus,
  ExamStatus,
  ExamType,
  FollowUp,
  FollowUpStatus,
  FollowUpType,
  Gender,
  OralFindingKind,
  Mobility,
  PatientStatus,
  ReportStatus,
  SiteCode,
  SiteStatus,
  TriState,
  UserRole,
  VisitType,
} from './types';

export const SITE_CODES: SiteCode[] = ['MB', 'B', 'DB', 'ML', 'L', 'DL'];
export const BUCCAL_SITES: SiteCode[] = ['MB', 'B', 'DB'];
export const LINGUAL_SITES: SiteCode[] = ['ML', 'L', 'DL'];

export const SITE_LABELS: Record<SiteCode, string> = {
  MB: '近中颊',
  B: '颊侧正中',
  DB: '远中颊',
  ML: '近中舌/腭',
  L: '舌/腭侧正中',
  DL: '远中舌/腭',
};

export const TOOTH_NAMES: Record<string, string> = {
  '11': '右上中切牙', '12': '右上侧切牙', '13': '右上尖牙', '14': '右上第一前磨牙',
  '15': '右上第二前磨牙', '16': '右上第一磨牙', '17': '右上第二磨牙', '18': '右上第三磨牙',
  '21': '左上中切牙', '22': '左上侧切牙', '23': '左上尖牙', '24': '左上第一前磨牙',
  '25': '左上第二前磨牙', '26': '左上第一磨牙', '27': '左上第二磨牙', '28': '左上第三磨牙',
  '31': '左下中切牙', '32': '左下侧切牙', '33': '左下尖牙', '34': '左下第一前磨牙',
  '35': '左下第二前磨牙', '36': '左下第一磨牙', '37': '左下第二磨牙', '38': '左下第三磨牙',
  '41': '右下中切牙', '42': '右下侧切牙', '43': '右下尖牙', '44': '右下第一前磨牙',
  '45': '右下第二前磨牙', '46': '右下第一磨牙', '47': '右下第二磨牙', '48': '右下第三磨牙',
};

// 图表从患者右上第三磨牙开始，到左上第三磨牙；下颌按左下到右下排列。
export const UPPER_RIGHT = ['18', '17', '16', '15', '14', '13', '12', '11'];
export const UPPER_LEFT = ['21', '22', '23', '24', '25', '26', '27', '28'];
export const LOWER_LEFT = ['38', '37', '36', '35', '34', '33', '32', '31'];
export const LOWER_RIGHT = ['41', '42', '43', '44', '45', '46', '47', '48'];
export const PERMANENT_TEETH = [...UPPER_RIGHT, ...UPPER_LEFT, ...LOWER_LEFT, ...LOWER_RIGHT];

export const GENDER_LABELS: Record<Gender, string> = { MALE: '男', FEMALE: '女', UNKNOWN: '未记录' };
export const PATIENT_STATUS_LABELS: Record<PatientStatus, string> = { ACTIVE: '正常', ARCHIVED: '已归档', MERGED: '已合并' };
export const ROLE_LABELS: Record<UserRole, string> = {
  ADMIN: '门诊管理员', DENTIST: '医生', ASSISTANT: '护士/助手', RECEPTION: '前台/咨询', QUALITY: '医务/质控',
};
export const ENCOUNTER_STATUS: Record<EncounterStatus, { label: string; tone: string }> = {
  BOOKED: { label: '已预约', tone: 'blue' },
  ARRIVED: { label: '已到院', tone: 'cyan' },
  IN_PROGRESS: { label: '接诊中', tone: 'purple' },
  COMPLETED: { label: '已完成', tone: 'green' },
  CANCELLED: { label: '已取消', tone: 'gray' },
};
export const VISIT_TYPE_LABELS: Record<VisitType, string> = {
  NEW: '初诊', FOLLOW_UP: '复诊', EMERGENCY: '急诊', HYGIENE: '牙周复查',
};
export const EXAM_TYPE_LABELS: Record<ExamType, string> = { FULL: '全口', PARTIAL: '局部', RECALL: '复查' };
export const EXAM_STATUS: Record<ExamStatus, { label: string; tone: string }> = {
  DRAFT: { label: '草稿', tone: 'gray' },
  PENDING_CONFIRM: { label: '待确认', tone: 'orange' },
  CONFIRMED: { label: '已确认', tone: 'green' },
  VOID: { label: '已作废', tone: 'red' },
};
export const REPORT_STATUS: Record<ReportStatus, { label: string; tone: string }> = {
  DRAFT: { label: '草稿', tone: 'gray' },
  IN_REVIEW: { label: '待审核', tone: 'orange' },
  SIGNED: { label: '已签署', tone: 'blue' },
  PUBLISHED: { label: '已发布', tone: 'green' },
  REVOKED: { label: '已撤回', tone: 'red' },
  VOID: { label: '已作废', tone: 'red' },
};
export const FOLLOW_UP_TYPE_LABELS: Partial<Record<FollowUpType, string>> & Record<string, string> = {
  PERIODONTAL: '牙周复查随访', VISIT: '就诊回访', MATERIAL: '资料/修复回访', REPORT: '报告沟通随访',
  POST_OP: '术后回访',
};
export function followUpTypeLabel(followUp: Pick<FollowUp, 'type' | 'typeName'>): string {
  return followUp.typeName || FOLLOW_UP_TYPE_LABELS[followUp.type] || followUp.type || '未分类';
}
export const FOLLOW_UP_STATUS: Record<FollowUpStatus, { label: string; tone: string }> = {
  PENDING: { label: '待随访', tone: 'orange' },
  DONE: { label: '已完成', tone: 'green' },
  CANCELLED: { label: '已取消', tone: 'gray' },
  OVERDUE: { label: '已逾期', tone: 'red' },
};
export const TRI_STATE_LABELS: Record<TriState, string> = { YES: '是', NO: '否', NOT_ASSESSED: '未评估' };
export const SITE_STATUS_LABELS: Record<SiteStatus, string> = {
  NOT_EXAMINED: '未检查', EXAMINED: '已检查', UNABLE: '无法评估',
};
export const MOBILITY_LABELS: Record<Mobility, string> = { NONE: '无', I: 'Ⅰ度', II: 'Ⅱ度', III: 'Ⅲ度' };

export const ORAL_FINDING_LABELS: Record<OralFindingKind, string> = {
  CARIES: '龋损',
  DEFECT: '缺损',
  MISSING: '缺失牙',
  IMPLANT: '种植体',
  CROWN: '修复冠',
  ROOT_CANAL: '根管治疗',
  WISDOM: '智齿观察',
  OTHER: '其他所见',
};

export const ORAL_FINDING_SHORT: Record<OralFindingKind, string> = {
  CARIES: '龋',
  DEFECT: '缺',
  MISSING: '失',
  IMPLANT: '种',
  CROWN: '冠',
  ROOT_CANAL: '根',
  WISDOM: '智',
  OTHER: '记',
};

export const ORAL_FINDING_COLORS: Record<OralFindingKind, string> = {
  CARIES: '#579bd8',
  DEFECT: '#36b7a5',
  MISSING: '#98a4ae',
  IMPLANT: '#8274c7',
  CROWN: '#d49a43',
  ROOT_CANAL: '#cf7d9a',
  WISDOM: '#e8a35e',
  OTHER: '#718794',
};

export const ORAL_SURFACE_OPTIONS = ['咬合面', '近中邻面', '远中邻面', '颊侧', '舌/腭侧', '切缘', '牙颈部'];
export const ASSET_CATEGORY: Record<AssetCategory, { label: string; short: string; accept: string }> = {
  CBCT: { label: 'CBCT', short: 'CBCT', accept: '.dcm,.dicom,.ima,.zip' },
  PANORAMIC: { label: '全景', short: '全景', accept: 'image/*,.dcm' },
  CEPHALOGRAM: { label: '头颅侧位片', short: '侧位', accept: 'image/*,.dcm' },
  PERIAPICAL: { label: '小牙片', short: '小牙片', accept: 'image/*,.dcm,.tiff' },
  INTRAORAL_CAMERA: { label: '内窥镜', short: '内窥镜', accept: 'image/*' },
  SCAN: { label: '口扫 / STL数据', short: '口扫', accept: '.stl,.ply,.obj,.glb,.gltf,.zip' },
  WHITENING: { label: '美白', short: '美白', accept: 'image/*,.pdf' },
  ORTHODONTIC: { label: '正畸', short: '正畸', accept: 'image/*,.pdf,.stl' },
  LAB_WORK: { label: '技加工', short: '技加工', accept: 'image/*,.pdf,.stl' },
  OTHER: { label: '其他', short: '其他', accept: '*/*' },
  INTRAORAL_PHOTO: { label: '口内照片', short: '口内', accept: 'image/*' },
  CONSENT_SIGNED: { label: '签署知情同意书', short: '同意书', accept: 'image/*' },
  EXTRAORAL_PHOTO: { label: '口外照片', short: '口外', accept: 'image/*' },
  REPORT_ATTACHMENT: { label: '报告附件', short: '附件', accept: '.pdf,image/*' },
};
// 影像管理页签的分类筛选组：顺序与界面页签一致，旧分类键归入相邻组。
export const ASSET_FILTER_TABS: Array<{ id: string; label: string; categories: AssetCategory[] }> = [
  { id: 'ALL', label: '全部', categories: [] },
  { id: 'PANORAMIC', label: '全景', categories: ['PANORAMIC'] },
  { id: 'CEPHALOGRAM', label: '头颅侧位片', categories: ['CEPHALOGRAM'] },
  { id: 'PERIAPICAL', label: '小牙片', categories: ['PERIAPICAL'] },
  { id: 'CBCT', label: 'CBCT', categories: ['CBCT'] },
  { id: 'INTRAORAL_CAMERA', label: '内窥镜', categories: ['INTRAORAL_CAMERA', 'INTRAORAL_PHOTO'] },
  { id: 'SCAN', label: '口扫 / 模型', categories: ['SCAN'] },
  { id: 'WHITENING', label: '美白', categories: ['WHITENING'] },
  { id: 'ORTHODONTIC', label: '正畸', categories: ['ORTHODONTIC'] },
  { id: 'LAB_WORK', label: '技加工', categories: ['LAB_WORK'] },
  { id: 'OTHER', label: '其他', categories: ['OTHER', 'EXTRAORAL_PHOTO', 'REPORT_ATTACHMENT'] },
];
export const THRESHOLD_COPY = 'PPD ≥4 mm 仅作为复查提示，不等同于牙周炎诊断。';
