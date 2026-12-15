/**
 * 2026-12-14 门诊提供的收费项目默认目录，共 303 项。
 * 由 ensureSeedData 仅补充一次；后续以「设置 → 收费项目」中的门诊维护为准。
 * LOCAL-xxxx 表示原表未提供项目编码，并非官方收费编码。
 */
import type { DefaultTreatmentItem } from './treatmentCatalog';

export const CHARGE_CATALOG_20261214: DefaultTreatmentItem[] = [
  {
    "category": "exam",
    "code": "011102020010000",
    "name": "口腔检查费",
    "price": 15.0,
    "unit": "次",
    "sourceRow": 2
  },
  {
    "category": "exam",
    "code": "011102020010000",
    "name": "门诊诊查费（普通门诊）",
    "price": 15.0,
    "unit": "次",
    "sourceRow": 3
  },
  {
    "category": "exam",
    "code": "012406000010000",
    "name": "牙髓活力测验费",
    "price": 4.0,
    "unit": "牙",
    "sourceRow": 4
  },
  {
    "category": "exam",
    "code": "013105010010000",
    "name": "橡皮障隔离费",
    "price": 24.0,
    "unit": "次",
    "sourceRow": 5
  },
  {
    "category": "member",
    "code": "LOCAL-0006",
    "name": "儿童会员（一年）",
    "price": 298.0,
    "unit": "次",
    "sourceRow": 6
  },
  {
    "category": "member",
    "code": "LOCAL-0007",
    "name": "家庭会员（一年）",
    "price": 599.0,
    "unit": "次",
    "sourceRow": 7
  },
  {
    "category": "member",
    "code": "LOCAL-0008",
    "name": "成人（个人）一年会员",
    "price": 198.0,
    "unit": "次",
    "sourceRow": 8
  },
  {
    "category": "skill",
    "code": "013306020130000",
    "name": "口腔良性肿物切除费",
    "price": 280.0,
    "unit": "病灶",
    "sourceRow": 9
  },
  {
    "category": "skill",
    "code": "013306020130001",
    "name": "口腔良性肿物切除费-儿童（加收）",
    "price": 42.0,
    "unit": "次",
    "sourceRow": 10
  },
  {
    "category": "skill",
    "code": "013105010330000",
    "name": "牙根牵引费",
    "price": 216.0,
    "unit": "牙",
    "sourceRow": 11
  },
  {
    "category": "skill",
    "code": "013306020200000",
    "name": "口腔骨突修整费",
    "price": 84.0,
    "unit": "牙",
    "sourceRow": 12
  },
  {
    "category": "skill",
    "code": "013306020200001",
    "name": "口腔骨突修整费-儿童（加收）",
    "price": 12.6,
    "unit": "次",
    "sourceRow": 13
  },
  {
    "category": "skill",
    "code": "013306020200011",
    "name": "口腔骨突修整费-复杂骨突（加收）",
    "price": 84.0,
    "unit": "牙",
    "sourceRow": 14
  },
  {
    "category": "skill",
    "code": "013105010200000",
    "name": "颌间结扎费",
    "price": 288.0,
    "unit": "单颌",
    "sourceRow": 15
  },
  {
    "category": "skill",
    "code": "013105010200001",
    "name": "颌间结扎费-儿童（加收）",
    "price": 43.2,
    "unit": "次",
    "sourceRow": 16
  },
  {
    "category": "skill",
    "code": "013105010230000",
    "name": "咬合板治疗费",
    "price": 2000.0,
    "unit": "每件",
    "sourceRow": 17
  },
  {
    "category": "skill",
    "code": "013306020220000",
    "name": "脓肿切开引流费（口内）",
    "price": 17.5,
    "unit": "次",
    "sourceRow": 18
  },
  {
    "category": "skill",
    "code": "013306020220001",
    "name": "脓肿切开引流费（口内）-儿童（加收）",
    "price": 2.63,
    "unit": "次",
    "sourceRow": 19
  },
  {
    "category": "skill",
    "code": "013306020230000",
    "name": "脓肿切开引流费（颌面部）",
    "price": 126.0,
    "unit": "次",
    "sourceRow": 20
  },
  {
    "category": "skill",
    "code": "013306020230001",
    "name": "脓肿切开引流费（颌面部）-儿童（加收）",
    "price": 18.9,
    "unit": "次",
    "sourceRow": 21
  },
  {
    "category": "skill",
    "code": "013306020030000",
    "name": "根尖屏障手术费",
    "price": 224.0,
    "unit": "根",
    "sourceRow": 22
  },
  {
    "category": "skill",
    "code": "LOCAL-0023",
    "name": "牙髓失活",
    "price": 22.5,
    "unit": "颗",
    "sourceRow": 23
  },
  {
    "category": "skill",
    "code": "013105010010000",
    "name": "橡皮障隔离费",
    "price": 24.0,
    "unit": "次",
    "sourceRow": 24
  },
  {
    "category": "skill",
    "code": "LOCAL-0025",
    "name": "牙髓活力测试",
    "price": 4.5,
    "unit": "颗",
    "sourceRow": 25
  },
  {
    "category": "skill",
    "code": "LOCAL-0026",
    "name": "脓肿切开",
    "price": 200.0,
    "unit": "次",
    "sourceRow": 26
  },
  {
    "category": "skill",
    "code": "LOCAL-0027",
    "name": "干槽症换药",
    "price": 20.0,
    "unit": "次",
    "sourceRow": 27
  },
  {
    "category": "skill",
    "code": "LOCAL-0028",
    "name": "注射费",
    "price": 30.0,
    "unit": "次",
    "sourceRow": 28
  },
  {
    "category": "skill",
    "code": "LOCAL-0029",
    "name": "衬底",
    "price": 200.0,
    "unit": "半口",
    "sourceRow": 29
  },
  {
    "category": "skill",
    "code": "LOCAL-0030",
    "name": "调颌",
    "price": 5.0,
    "unit": "每对牙",
    "sourceRow": 30
  },
  {
    "category": "restore",
    "code": "013105170050000",
    "name": "临时固定修复费",
    "price": 112.4,
    "unit": "次",
    "sourceRow": 31
  },
  {
    "category": "restore",
    "code": "012406000020000",
    "name": "颌位转移检查费",
    "price": 384.0,
    "unit": "次",
    "sourceRow": 32
  },
  {
    "category": "restore",
    "code": "013105170060000",
    "name": "修复体固定修复费",
    "price": 1084.0,
    "unit": "牙",
    "sourceRow": 33
  },
  {
    "category": "restore",
    "code": "013105170060001",
    "name": "修复体固定修复费-即刻修复（加收）",
    "price": 920.0,
    "unit": "牙",
    "sourceRow": 34
  },
  {
    "category": "restore",
    "code": "013105170060011",
    "name": "修复体固定修复费-复杂修复固定修复（加收）",
    "price": 920.0,
    "unit": "牙",
    "sourceRow": 35
  },
  {
    "category": "restore",
    "code": "013105170070000",
    "name": "桩核修复费",
    "price": 560.0,
    "unit": "根管",
    "sourceRow": 36
  },
  {
    "category": "restore",
    "code": "013105170070001",
    "name": "桩核修复费-一体化纤维桩核（加收）",
    "price": 560.0,
    "unit": "根管",
    "sourceRow": 37
  },
  {
    "category": "restore",
    "code": "013105170080000",
    "name": "附着体修复费",
    "price": 1152.0,
    "unit": "牙位",
    "sourceRow": 38
  },
  {
    "category": "restore",
    "code": "013105170080100",
    "name": "附着体修复费-套筒冠修复费（扩展）",
    "price": 1152.0,
    "unit": "牙位",
    "sourceRow": 39
  },
  {
    "category": "restore",
    "code": "013105170090000",
    "name": "全口义齿修复费",
    "price": 2240.0,
    "unit": "单颌",
    "sourceRow": 40
  },
  {
    "category": "restore",
    "code": "013105170090001",
    "name": "全口义齿修复费-复杂全口义齿修复（加收）",
    "price": 1120.0,
    "unit": "单颌",
    "sourceRow": 41
  },
  {
    "category": "restore",
    "code": "013105170100000",
    "name": "胶连可摘局部义齿修复费",
    "price": 192.0,
    "unit": "牙",
    "sourceRow": 42
  },
  {
    "category": "restore",
    "code": "013105170110000",
    "name": "铸造支架可摘局部义齿修复费",
    "price": 448.0,
    "unit": "牙",
    "sourceRow": 43
  },
  {
    "category": "restore",
    "code": "013105170110001",
    "name": "铸造支架可摘局部义齿修复费-复杂铸造支架可摘局部义齿修复（加收）",
    "price": 224.0,
    "unit": "牙",
    "sourceRow": 44
  },
  {
    "category": "restore",
    "code": "013105010230000",
    "name": "咬合板治疗费",
    "price": 2000.0,
    "unit": "每件",
    "sourceRow": 45
  },
  {
    "category": "restore",
    "code": "013105190030000",
    "name": "修复体维护费",
    "price": 129.6,
    "unit": "牙位",
    "sourceRow": 46
  },
  {
    "category": "restore",
    "code": "013105190020000",
    "name": "修复体拆除费",
    "price": 129.6,
    "unit": "修复体",
    "sourceRow": 47
  },
  {
    "category": "other",
    "code": "013306020290000",
    "name": "牙龈成形费",
    "price": 273.0,
    "unit": "牙",
    "sourceRow": 48
  },
  {
    "category": "other",
    "code": "013306020290001",
    "name": "牙龈成形费-儿童（加收）",
    "price": 40.95,
    "unit": "次",
    "sourceRow": 49
  },
  {
    "category": "other",
    "code": "013306020290100",
    "name": "牙龈成形费-龈瘤切除费（扩展）",
    "price": 273.0,
    "unit": "牙",
    "sourceRow": 50
  },
  {
    "category": "other",
    "code": "013105010160000",
    "name": "牙脱敏治疗费",
    "price": 8.0,
    "unit": "牙位",
    "sourceRow": 51
  },
  {
    "category": "other",
    "code": "013105010220000",
    "name": "口腔无回吸辅助治疗费",
    "price": 0.0,
    "unit": "次",
    "sourceRow": 52
  },
  {
    "category": "other",
    "code": "LOCAL-0053",
    "name": "数字化取模（口扫）",
    "price": 20.0,
    "unit": "次",
    "sourceRow": 53
  },
  {
    "category": "other",
    "code": "LOCAL-0054",
    "name": "挑刺",
    "price": 20.0,
    "unit": "次",
    "sourceRow": 54
  },
  {
    "category": "other",
    "code": "LOCAL-0055",
    "name": "调磨费",
    "price": 50.0,
    "unit": "次",
    "sourceRow": 55
  },
  {
    "category": "other",
    "code": "LOCAL-0056",
    "name": "定金",
    "price": 0.0,
    "unit": "次",
    "sourceRow": 56
  },
  {
    "category": "other",
    "code": "LOCAL-0057",
    "name": "抛光",
    "price": 10.0,
    "unit": "/颗",
    "sourceRow": 57
  },
  {
    "category": "other",
    "code": "LOCAL-0058",
    "name": "拆牙套",
    "price": 200.0,
    "unit": "半口",
    "sourceRow": 58
  },
  {
    "category": "other",
    "code": "LOCAL-0059",
    "name": "粘牙冠",
    "price": 50.0,
    "unit": "颗",
    "sourceRow": 59
  },
  {
    "category": "other",
    "code": "LOCAL-0060",
    "name": "临时牙",
    "price": 100.0,
    "unit": "颗",
    "sourceRow": 60
  },
  {
    "category": "other",
    "code": "LOCAL-0061",
    "name": "硅橡胶取模",
    "price": 100.0,
    "unit": "副",
    "sourceRow": 61
  },
  {
    "category": "other",
    "code": "LOCAL-0062",
    "name": "粘接",
    "price": 100.0,
    "unit": "颗",
    "sourceRow": 62
  },
  {
    "category": "other",
    "code": "LOCAL-0063",
    "name": "洗牙卡",
    "price": 198.0,
    "unit": "张",
    "sourceRow": 63
  },
  {
    "category": "other",
    "code": "LOCAL-0064",
    "name": "修复押金",
    "price": 0.0,
    "unit": "次",
    "sourceRow": 64
  },
  {
    "category": "other",
    "code": "LOCAL-0065",
    "name": "拆冠",
    "price": 50.0,
    "unit": "项",
    "sourceRow": 65
  },
  {
    "category": "perio",
    "code": "LOCAL-0066",
    "name": "超声波洁牙",
    "price": 88.0,
    "unit": "全口",
    "sourceRow": 66
  },
  {
    "category": "perio",
    "code": "LOCAL-0067",
    "name": "超声洁治（含喷砂）",
    "price": 145.0,
    "unit": "全口",
    "sourceRow": 67
  },
  {
    "category": "perio",
    "code": "LOCAL-0068",
    "name": "龈下刮治",
    "price": 100.0,
    "unit": "颗",
    "sourceRow": 68
  },
  {
    "category": "perio",
    "code": "LOCAL-0069",
    "name": "冠周冲洗",
    "price": 80.0,
    "unit": "次",
    "sourceRow": 69
  },
  {
    "category": "perio",
    "code": "LOCAL-0070",
    "name": "碘甘油",
    "price": 10.0,
    "unit": "全口",
    "sourceRow": 70
  },
  {
    "category": "perio",
    "code": "LOCAL-0071",
    "name": "牙周药物（普）",
    "price": 50.0,
    "unit": "支",
    "sourceRow": 71
  },
  {
    "category": "perio",
    "code": "LOCAL-0072",
    "name": "派力奥",
    "price": 88.0,
    "unit": "支",
    "sourceRow": 72
  },
  {
    "category": "perio",
    "code": "012406000050000",
    "name": "牙周指数检查费",
    "price": 14.4,
    "unit": "项",
    "sourceRow": 73
  },
  {
    "category": "perio",
    "code": "012406000040000",
    "name": "牙周探诊费",
    "price": 31.2,
    "unit": "次",
    "sourceRow": 74
  },
  {
    "category": "perio",
    "code": "013105010240000",
    "name": "牙周冲洗上药费",
    "price": 7.2,
    "unit": "牙",
    "sourceRow": 75
  },
  {
    "category": "perio",
    "code": "013105010250000",
    "name": "牙周塞治费",
    "price": 8.0,
    "unit": "牙",
    "sourceRow": 76
  },
  {
    "category": "perio",
    "code": "013105010250100",
    "name": "牙周塞治费-口腔局部止血费（扩展）",
    "price": 8.0,
    "unit": "牙",
    "sourceRow": 77
  },
  {
    "category": "perio",
    "code": "013105010260000",
    "name": "龈上洁治费",
    "price": 4.8,
    "unit": "牙",
    "sourceRow": 78
  },
  {
    "category": "perio",
    "code": "013105010260001",
    "name": "龈上洁治费-种植牙洁治（加收）",
    "price": 4.8,
    "unit": "牙",
    "sourceRow": 79
  },
  {
    "category": "perio",
    "code": "013105010270000",
    "name": "牙面抛光费",
    "price": 3.2,
    "unit": "牙",
    "sourceRow": 80
  },
  {
    "category": "perio",
    "code": "013105010280000",
    "name": "牙面喷砂费",
    "price": 4.0,
    "unit": "牙",
    "sourceRow": 81
  },
  {
    "category": "perio",
    "code": "013105010290000",
    "name": "龈下刮治费",
    "price": 9.6,
    "unit": "牙",
    "sourceRow": 82
  },
  {
    "category": "perio",
    "code": "013105010290001",
    "name": "龈下刮治费-种植体龈下刮治（加收）",
    "price": 9.6,
    "unit": "牙",
    "sourceRow": 83
  },
  {
    "category": "perio",
    "code": "013306020270000",
    "name": "根面平整费",
    "price": 21.0,
    "unit": "牙",
    "sourceRow": 84
  },
  {
    "category": "perio",
    "code": "013306020270001",
    "name": "根面平整费-儿童（加收）",
    "price": 3.15,
    "unit": "牙",
    "sourceRow": 85
  },
  {
    "category": "perio",
    "code": "013105010300000",
    "name": "松牙固定费",
    "price": 44.0,
    "unit": "牙",
    "sourceRow": 86
  },
  {
    "category": "perio",
    "code": "013105010300100",
    "name": "松牙固定费-外伤牙固定费（扩展）",
    "price": 44.0,
    "unit": "牙",
    "sourceRow": 87
  },
  {
    "category": "perio",
    "code": "013105010310000",
    "name": "松牙固定拆除费",
    "price": 4.0,
    "unit": "牙",
    "sourceRow": 88
  },
  {
    "category": "perio",
    "code": "013306020280000",
    "name": "牙周翻瓣费",
    "price": 140.0,
    "unit": "牙",
    "sourceRow": 89
  },
  {
    "category": "perio",
    "code": "013306020280001",
    "name": "牙周翻瓣费-儿童（加收）",
    "price": 21.0,
    "unit": "次",
    "sourceRow": 90
  },
  {
    "category": "perio",
    "code": "013306020280011",
    "name": "牙周翻瓣费-复杂牙周翻瓣（加收）",
    "price": 70.0,
    "unit": "牙",
    "sourceRow": 91
  },
  {
    "category": "extract",
    "code": "LOCAL-0092",
    "name": "拔残根",
    "price": 150.0,
    "unit": "颗",
    "sourceRow": 92
  },
  {
    "category": "extract",
    "code": "LOCAL-0093",
    "name": "埋入智齿",
    "price": 2000.0,
    "unit": "颗",
    "sourceRow": 93
  },
  {
    "category": "extract",
    "code": "LOCAL-0094",
    "name": "倾斜智齿",
    "price": 1000.0,
    "unit": "颗",
    "sourceRow": 94
  },
  {
    "category": "extract",
    "code": "LOCAL-0095",
    "name": "正位智齿",
    "price": 300.0,
    "unit": "颗",
    "sourceRow": 95
  },
  {
    "category": "extract",
    "code": "LOCAL-0096",
    "name": "磨牙",
    "price": 300.0,
    "unit": "颗",
    "sourceRow": 96
  },
  {
    "category": "extract",
    "code": "LOCAL-0097",
    "name": "前磨牙",
    "price": 150.0,
    "unit": "颗",
    "sourceRow": 97
  },
  {
    "category": "extract",
    "code": "LOCAL-0098",
    "name": "前牙",
    "price": 150.0,
    "unit": "颗",
    "sourceRow": 98
  },
  {
    "category": "extract",
    "code": "LOCAL-0099",
    "name": "拔松动牙",
    "price": 50.0,
    "unit": "颗",
    "sourceRow": 99
  },
  {
    "category": "extract",
    "code": "013306020050000",
    "name": "牙拔除费",
    "price": 77.0,
    "unit": "牙",
    "sourceRow": 100
  },
  {
    "category": "extract",
    "code": "013306020080000",
    "name": "阻生牙牙冠切除",
    "price": 210.0,
    "unit": "牙",
    "sourceRow": 101
  },
  {
    "category": "extract",
    "code": "013306020050011",
    "name": "牙拔除费-复杂牙拔除（加收）",
    "price": 77.0,
    "unit": "牙",
    "sourceRow": 102
  },
  {
    "category": "extract",
    "code": "013306020060000",
    "name": "阻生牙拔除费",
    "price": 182.0,
    "unit": "牙",
    "sourceRow": 103
  },
  {
    "category": "extract",
    "code": "013306020060001",
    "name": "阻生牙拔除费-儿童（加",
    "price": 27.3,
    "unit": "次",
    "sourceRow": 104
  },
  {
    "category": "extract",
    "code": "013306020060011",
    "name": "阻生牙拔除费-复杂阻生牙（加收）",
    "price": 182.0,
    "unit": "牙",
    "sourceRow": 105
  },
  {
    "category": "extract",
    "code": "013306020060100",
    "name": "阻生牙拔除费-多生牙拔除费（扩展）",
    "price": 182.0,
    "unit": "牙",
    "sourceRow": 106
  },
  {
    "category": "extract",
    "code": "013306020070000",
    "name": "阻生牙开窗助萌费",
    "price": 75.6,
    "unit": "牙",
    "sourceRow": 107
  },
  {
    "category": "extract",
    "code": "013306020070001",
    "name": "阻生牙开窗助萌费-儿童（加收）",
    "price": 11.34,
    "unit": "次",
    "sourceRow": 108
  },
  {
    "category": "extract",
    "code": "013306020070011",
    "name": "阻生牙开窗助萌费-骨阻生开窗助萌（加收）",
    "price": 75.6,
    "unit": "牙",
    "sourceRow": 109
  },
  {
    "category": "extract",
    "code": "013306020080000",
    "name": "阻生牙牙冠切除费",
    "price": 210.0,
    "unit": "牙",
    "sourceRow": 110
  },
  {
    "category": "extract",
    "code": "013306020080001",
    "name": "阻生牙牙冠切除费-儿童（加收）",
    "price": 31.5,
    "unit": "次",
    "sourceRow": 111
  },
  {
    "category": "extract",
    "code": "013306020090000",
    "name": "拔牙创搔刮费",
    "price": 21.0,
    "unit": "牙",
    "sourceRow": 112
  },
  {
    "category": "extract",
    "code": "013306020090001",
    "name": "拔牙创搔刮费-儿童（加",
    "price": 3.15,
    "unit": "次",
    "sourceRow": 113
  },
  {
    "category": "extract",
    "code": "013306020100000",
    "name": "阻生牙龈瓣修整费",
    "price": 79.8,
    "unit": "牙",
    "sourceRow": 114
  },
  {
    "category": "extract",
    "code": "013306020100001",
    "name": "阻生牙龈瓣修整费-儿童（加收）",
    "price": 11.97,
    "unit": "次",
    "sourceRow": 115
  },
  {
    "category": "extract",
    "code": "013306020110000",
    "name": "预防性拔牙窝组织封闭费",
    "price": 560.0,
    "unit": "牙",
    "sourceRow": 116
  },
  {
    "category": "extract",
    "code": "013306020110001",
    "name": "预防性拔牙窝组织封闭费-儿童（加收）",
    "price": 84.0,
    "unit": "次",
    "sourceRow": 117
  },
  {
    "category": "fill",
    "code": "LOCAL-0118",
    "name": "卡瑞斯玛",
    "price": 260.0,
    "unit": "颗",
    "sourceRow": 118
  },
  {
    "category": "fill",
    "code": "LOCAL-0119",
    "name": "3MZ350",
    "price": 350.0,
    "unit": "颗",
    "sourceRow": 119
  },
  {
    "category": "fill",
    "code": "LOCAL-0120",
    "name": "3MP60",
    "price": 450.0,
    "unit": "颗",
    "sourceRow": 120
  },
  {
    "category": "fill",
    "code": "LOCAL-0121",
    "name": "光固化氢氧化钙",
    "price": 100.0,
    "unit": "颗",
    "sourceRow": 121
  },
  {
    "category": "fill",
    "code": "LOCAL-0122",
    "name": "3M树脂",
    "price": 500.0,
    "unit": "颗",
    "sourceRow": 122
  },
  {
    "category": "fill",
    "code": "LOCAL-0123",
    "name": "3M大块流动树脂",
    "price": 450.0,
    "unit": "颗",
    "sourceRow": 123
  },
  {
    "category": "fill",
    "code": "LOCAL-0124",
    "name": "登泰克",
    "price": 300.0,
    "unit": "颗",
    "sourceRow": 124
  },
  {
    "category": "fill",
    "code": "LOCAL-0125",
    "name": "玻璃离子",
    "price": 80.0,
    "unit": "颗",
    "sourceRow": 125
  },
  {
    "category": "fill",
    "code": "LOCAL-0126",
    "name": "3m通用粘接剂",
    "price": 8.0,
    "unit": "次",
    "sourceRow": 126
  },
  {
    "category": "fill",
    "code": "LOCAL-0127",
    "name": "德国美学树脂",
    "price": 800.0,
    "unit": "颗",
    "sourceRow": 127
  },
  {
    "category": "fill",
    "code": "LOCAL-0128",
    "name": "意大利美塑",
    "price": 1200.0,
    "unit": "颗",
    "sourceRow": 128
  },
  {
    "category": "fill",
    "code": "013105010100001",
    "name": "活髓保存治疗费-间接盖髓（减收）",
    "price": 60.0,
    "unit": "牙",
    "sourceRow": 129
  },
  {
    "category": "fill",
    "code": "013105010120000",
    "name": "牙体缺损直接粘接修复费",
    "price": 128.0,
    "unit": "牙",
    "sourceRow": 130
  },
  {
    "category": "fill",
    "code": "013105010120001",
    "name": "牙体缺损直接粘接修复费-儿童（加收）",
    "price": 19.2,
    "unit": "次",
    "sourceRow": 131
  },
  {
    "category": "fill",
    "code": "013105010120011",
    "name": "牙体缺损直接粘接修复费-牙体大面积缺损（加收）",
    "price": 128.0,
    "unit": "牙",
    "sourceRow": 132
  },
  {
    "category": "fill",
    "code": "013105010120012",
    "name": "牙体缺损直接粘接修复费-暂封（减收）",
    "price": 102.4,
    "unit": "牙",
    "sourceRow": 133
  },
  {
    "category": "fill",
    "code": "013105010130000",
    "name": "前牙形态修复费",
    "price": 0.0,
    "unit": "牙",
    "sourceRow": 134
  },
  {
    "category": "fill",
    "code": "013105010130001",
    "name": "前牙形态修复费-舌腭面形态辅助修复（加收）",
    "price": 0.0,
    "unit": "牙",
    "sourceRow": 135
  },
  {
    "category": "adult",
    "code": "LOCAL-0136",
    "name": "安抚治疗",
    "price": 100.0,
    "unit": "次",
    "sourceRow": 136
  },
  {
    "category": "adult",
    "code": "LOCAL-0137",
    "name": "根管治疗(前牙)",
    "price": 350.0,
    "unit": "颗",
    "sourceRow": 137
  },
  {
    "category": "adult",
    "code": "LOCAL-0138",
    "name": "普通纤维桩",
    "price": 100.0,
    "unit": "根",
    "sourceRow": 138
  },
  {
    "category": "adult",
    "code": "LOCAL-0139",
    "name": "根管再治疗",
    "price": 650.0,
    "unit": "颗",
    "sourceRow": 139
  },
  {
    "category": "adult",
    "code": "LOCAL-0140",
    "name": "根管治疗(前磨牙)",
    "price": 450.0,
    "unit": "颗",
    "sourceRow": 140
  },
  {
    "category": "adult",
    "code": "LOCAL-0141",
    "name": "根管治疗（磨牙）",
    "price": 550.0,
    "unit": "颗",
    "sourceRow": 141
  },
  {
    "category": "adult",
    "code": "LOCAL-0142",
    "name": "干髓治疗",
    "price": 200.0,
    "unit": "颗",
    "sourceRow": 142
  },
  {
    "category": "adult",
    "code": "013105010020000",
    "name": "牙体开髓引流费",
    "price": 56.0,
    "unit": "牙",
    "sourceRow": 143
  },
  {
    "category": "adult",
    "code": "013105010020001",
    "name": "牙体开髓引流费-儿童（加收）",
    "price": 8.4,
    "unit": "次",
    "sourceRow": 144
  },
  {
    "category": "adult",
    "code": "013105010050000",
    "name": "根管预备费",
    "price": 112.0,
    "unit": "根管",
    "sourceRow": 145
  },
  {
    "category": "adult",
    "code": "013105010050001",
    "name": "根管预备费-儿童（加收）",
    "price": 16.8,
    "unit": "次",
    "sourceRow": 146
  },
  {
    "category": "adult",
    "code": "013105010050011",
    "name": "根管预备费-根管异常（加收）",
    "price": 56.0,
    "unit": "根管",
    "sourceRow": 147
  },
  {
    "category": "adult",
    "code": "013105010060000",
    "name": "根管冲洗",
    "price": 14.4,
    "unit": "根",
    "sourceRow": 148
  },
  {
    "category": "adult",
    "code": "013105010070000",
    "name": "根管充填费",
    "price": 108.0,
    "unit": "根",
    "sourceRow": 149
  },
  {
    "category": "adult",
    "code": "013105010070100",
    "name": "根管充填费-乳牙根管充填费（扩展）",
    "price": 106.0,
    "unit": "根管",
    "sourceRow": 150
  },
  {
    "category": "adult",
    "code": "013105010070011",
    "name": "根管充填费-根管异常（加收）",
    "price": 54.0,
    "unit": "根管",
    "sourceRow": 151
  },
  {
    "category": "adult",
    "code": "013105010060100",
    "name": "根管冲洗-封药（扩展项）",
    "price": 14.4,
    "unit": "根",
    "sourceRow": 152
  },
  {
    "category": "adult",
    "code": "013105010030000",
    "name": "牙髓失活费",
    "price": 20.0,
    "unit": "牙",
    "sourceRow": 153
  },
  {
    "category": "adult",
    "code": "013105010030001",
    "name": "牙髓失活费-儿童（加收）",
    "price": 3.0,
    "unit": "次",
    "sourceRow": 154
  },
  {
    "category": "adult",
    "code": "013306020040011",
    "name": "根尖手术费-复杂根尖手术（加收）",
    "price": 300.0,
    "unit": "根管",
    "sourceRow": 155
  },
  {
    "category": "adult",
    "code": "013306020040001",
    "name": "根尖手术费-儿童（加收）",
    "price": 45.0,
    "unit": "次",
    "sourceRow": 156
  },
  {
    "category": "adult",
    "code": "013105010070001",
    "name": "根管充填费-儿童（加收）",
    "price": 16.2,
    "unit": "次",
    "sourceRow": 157
  },
  {
    "category": "adult",
    "code": "013105010080000",
    "name": "根管再治疗",
    "price": 120.0,
    "unit": "根",
    "sourceRow": 158
  },
  {
    "category": "adult",
    "code": "013105010090000",
    "name": "根管内异物取出费",
    "price": 640.0,
    "unit": "根管",
    "sourceRow": 159
  },
  {
    "category": "adult",
    "code": "013306020040000",
    "name": "根尖手术费",
    "price": 300.0,
    "unit": "根管",
    "sourceRow": 160
  },
  {
    "category": "adult",
    "code": "013306020020000",
    "name": "根尖诱导成形费",
    "price": 45.5,
    "unit": "根",
    "sourceRow": 161
  },
  {
    "category": "adult",
    "code": "013105010040000",
    "name": "干髓治疗费",
    "price": 8.0,
    "unit": "颗",
    "sourceRow": 162
  },
  {
    "category": "adult",
    "code": "LOCAL-0163",
    "name": "显微根管",
    "price": 1200.0,
    "unit": "颗",
    "sourceRow": 163
  },
  {
    "category": "child",
    "code": "LOCAL-0164",
    "name": "乳牙拔除",
    "price": 50.0,
    "unit": "颗",
    "sourceRow": 164
  },
  {
    "category": "child",
    "code": "LOCAL-0165",
    "name": "涂氟",
    "price": 88.0,
    "unit": "全口",
    "sourceRow": 165
  },
  {
    "category": "child",
    "code": "LOCAL-0166",
    "name": "窝沟封闭",
    "price": 50.0,
    "unit": "颗",
    "sourceRow": 166
  },
  {
    "category": "child",
    "code": "LOCAL-0167",
    "name": "间隙保持器",
    "price": 500.0,
    "unit": "个",
    "sourceRow": 167
  },
  {
    "category": "child",
    "code": "LOCAL-0168",
    "name": "阻萌器",
    "price": 500.0,
    "unit": "个",
    "sourceRow": 168
  },
  {
    "category": "child",
    "code": "LOCAL-0169",
    "name": "乳牙根管治疗",
    "price": 400.0,
    "unit": "颗",
    "sourceRow": 169
  },
  {
    "category": "child",
    "code": "LOCAL-0170",
    "name": "乳牙根管再治疗",
    "price": 400.0,
    "unit": "颗",
    "sourceRow": 170
  },
  {
    "category": "child",
    "code": "LOCAL-0171",
    "name": "早矫",
    "price": 0.0,
    "unit": "次",
    "sourceRow": 171
  },
  {
    "category": "child",
    "code": "LOCAL-0172",
    "name": "国产窝沟封闭剂",
    "price": 20.0,
    "unit": "次",
    "sourceRow": 172
  },
  {
    "category": "child",
    "code": "LOCAL-0173",
    "name": "高露洁多乐氟进口",
    "price": 20.0,
    "unit": "次",
    "sourceRow": 173
  },
  {
    "category": "child",
    "code": "013105010140000",
    "name": "窝沟封闭费",
    "price": 32.0,
    "unit": "牙",
    "sourceRow": 174
  },
  {
    "category": "child",
    "code": "013105010150000",
    "name": "氟防龋治疗费",
    "price": 4.0,
    "unit": "牙",
    "sourceRow": 175
  },
  {
    "category": "child",
    "code": "013105010190000",
    "name": "预成冠修复费",
    "price": 400.0,
    "unit": "牙",
    "sourceRow": 176
  },
  {
    "category": "child",
    "code": "013105010100000",
    "name": "活髓保存治疗费",
    "price": 120.0,
    "unit": "牙",
    "sourceRow": 177
  },
  {
    "category": "child",
    "code": "013105010110001",
    "name": "牙髓再生治疗费",
    "price": 720.0,
    "unit": "牙",
    "sourceRow": 178
  },
  {
    "category": "child",
    "code": "013105010110001",
    "name": "牙髓再生治疗费-自体血支架制备（加收）",
    "price": 720.0,
    "unit": "牙",
    "sourceRow": 179
  },
  {
    "category": "removable",
    "code": "LOCAL-0180",
    "name": "peek支架",
    "price": 6000.0,
    "unit": "半口",
    "sourceRow": 180
  },
  {
    "category": "removable",
    "code": "LOCAL-0181",
    "name": "维他灵（美国）",
    "price": 4500.0,
    "unit": "次",
    "sourceRow": 181
  },
  {
    "category": "removable",
    "code": "LOCAL-0182",
    "name": "诺必灵",
    "price": 4000.0,
    "unit": "半口",
    "sourceRow": 182
  },
  {
    "category": "removable",
    "code": "LOCAL-0183",
    "name": "纯钛支架",
    "price": 3500.0,
    "unit": "半口",
    "sourceRow": 183
  },
  {
    "category": "removable",
    "code": "LOCAL-0184",
    "name": "钛合金支架",
    "price": 2500.0,
    "unit": "半口",
    "sourceRow": 184
  },
  {
    "category": "removable",
    "code": "LOCAL-0185",
    "name": "钴铬支架",
    "price": 2000.0,
    "unit": "半口",
    "sourceRow": 185
  },
  {
    "category": "removable",
    "code": "LOCAL-0186",
    "name": "普通钢托",
    "price": 1500.0,
    "unit": "半口",
    "sourceRow": 186
  },
  {
    "category": "removable",
    "code": "LOCAL-0187",
    "name": "胶托内置金属网",
    "price": 1000.0,
    "unit": "个",
    "sourceRow": 187
  },
  {
    "category": "removable",
    "code": "LOCAL-0188",
    "name": "吸附性义齿",
    "price": 15000.0,
    "unit": "全口",
    "sourceRow": 188
  },
  {
    "category": "removable",
    "code": "LOCAL-0189",
    "name": "日本不碎胶",
    "price": 3000.0,
    "unit": "半口",
    "sourceRow": 189
  },
  {
    "category": "removable",
    "code": "LOCAL-0190",
    "name": "普通胶托",
    "price": 1300.0,
    "unit": "半口",
    "sourceRow": 190
  },
  {
    "category": "removable",
    "code": "LOCAL-0191",
    "name": "隐形义齿",
    "price": 350.0,
    "unit": "颗",
    "sourceRow": 191
  },
  {
    "category": "removable",
    "code": "LOCAL-0192",
    "name": "德国进口塑钢牙",
    "price": 500.0,
    "unit": "颗",
    "sourceRow": 192
  },
  {
    "category": "removable",
    "code": "LOCAL-0193",
    "name": "松风塑钢牙",
    "price": 300.0,
    "unit": "颗",
    "sourceRow": 193
  },
  {
    "category": "removable",
    "code": "LOCAL-0194",
    "name": "国产塑钢牙",
    "price": 200.0,
    "unit": "颗",
    "sourceRow": 194
  },
  {
    "category": "removable",
    "code": "LOCAL-0195",
    "name": "日本松风树脂牙",
    "price": 200.0,
    "unit": "颗",
    "sourceRow": 195
  },
  {
    "category": "removable",
    "code": "LOCAL-0196",
    "name": "拜尔树脂牙",
    "price": 180.0,
    "unit": "颗",
    "sourceRow": 196
  },
  {
    "category": "removable",
    "code": "LOCAL-0197",
    "name": "多层树脂牙",
    "price": 150.0,
    "unit": "颗",
    "sourceRow": 197
  },
  {
    "category": "removable",
    "code": "LOCAL-0198",
    "name": "树脂牙",
    "price": 80.0,
    "unit": "颗",
    "sourceRow": 198
  },
  {
    "category": "removable",
    "code": "LOCAL-0199",
    "name": "重衬",
    "price": 100.0,
    "unit": "次",
    "sourceRow": 199
  },
  {
    "category": "porcelain",
    "code": "LOCAL-0200",
    "name": "镍铬合金烤瓷牙",
    "price": 350.0,
    "unit": "颗",
    "sourceRow": 200
  },
  {
    "category": "porcelain",
    "code": "LOCAL-0201",
    "name": "3D数字化烤瓷牙",
    "price": 480.0,
    "unit": "颗",
    "sourceRow": 201
  },
  {
    "category": "porcelain",
    "code": "LOCAL-0202",
    "name": "钴铬合金烤瓷牙",
    "price": 600.0,
    "unit": "颗",
    "sourceRow": 202
  },
  {
    "category": "porcelain",
    "code": "LOCAL-0203",
    "name": "BEGO钴铬",
    "price": 800.0,
    "unit": "颗",
    "sourceRow": 203
  },
  {
    "category": "porcelain",
    "code": "LOCAL-0204",
    "name": "钛合金烤瓷牙",
    "price": 900.0,
    "unit": "颗",
    "sourceRow": 204
  },
  {
    "category": "porcelain",
    "code": "LOCAL-0205",
    "name": "纯钛烤瓷牙",
    "price": 1500.0,
    "unit": "颗",
    "sourceRow": 205
  },
  {
    "category": "zirconia",
    "code": "LOCAL-0206",
    "name": "晶美锆全瓷牙",
    "price": 1200.0,
    "unit": "颗",
    "sourceRow": 206
  },
  {
    "category": "zirconia",
    "code": "LOCAL-0207",
    "name": "爱尔创全瓷牙",
    "price": 1600.0,
    "unit": "颗",
    "sourceRow": 207
  },
  {
    "category": "zirconia",
    "code": "LOCAL-0208",
    "name": "韩国帝美克思",
    "price": 2000.0,
    "unit": "颗",
    "sourceRow": 208
  },
  {
    "category": "zirconia",
    "code": "LOCAL-0209",
    "name": "日进全瓷牙",
    "price": 2500.0,
    "unit": "颗",
    "sourceRow": 209
  },
  {
    "category": "zirconia",
    "code": "LOCAL-0210",
    "name": "德国复赛拉姆",
    "price": 3600.0,
    "unit": "颗",
    "sourceRow": 210
  },
  {
    "category": "zirconia",
    "code": "LOCAL-0211",
    "name": "威兰德全瓷牙",
    "price": 4000.0,
    "unit": "颗",
    "sourceRow": 211
  },
  {
    "category": "zirconia",
    "code": "LOCAL-0212",
    "name": "泽康全瓷牙",
    "price": 4500.0,
    "unit": "颗",
    "sourceRow": 212
  },
  {
    "category": "zirconia",
    "code": "LOCAL-0213",
    "name": "Lava全瓷牙",
    "price": 5000.0,
    "unit": "颗",
    "sourceRow": 213
  },
  {
    "category": "zirconia",
    "code": "LOCAL-0214",
    "name": "氧化锆CAD/CAD全瓷冠/桥（爱尔创/烤瓷）",
    "price": 229.0,
    "unit": "颗",
    "sourceRow": 214
  },
  {
    "category": "implant-service",
    "code": "TTJH1 319",
    "name": "种植体植入费（单颗）",
    "price": 1418.0,
    "unit": "牙位",
    "sourceRow": 215
  },
  {
    "category": "implant-service",
    "code": "TTJH1320",
    "name": "种植体植入费（全牙弓）",
    "price": 7695.0,
    "unit": "例",
    "sourceRow": 216
  },
  {
    "category": "implant-service",
    "code": "TTJK0910",
    "name": "种植牙冠修复置入费（单颗）",
    "price": 1013.0,
    "unit": "牙位",
    "sourceRow": 217
  },
  {
    "category": "implant-service",
    "code": "TTJK0911",
    "name": "种植牙冠修复置入费（连续冠桥修复）",
    "price": 1580.0,
    "unit": "牙位",
    "sourceRow": 218
  },
  {
    "category": "implant-service",
    "code": "TTJK0912",
    "name": "种植牙冠修复置入费（固定咬合重建）",
    "price": 7290.0,
    "unit": "件",
    "sourceRow": 219
  },
  {
    "category": "implant-service",
    "code": "TTJK0913",
    "name": "种植可摘修复置入费",
    "price": 5670.0,
    "unit": "件",
    "sourceRow": 220
  },
  {
    "category": "implant-service",
    "code": "TTJH1321",
    "name": "口腔内植骨费（简单",
    "price": 891.0,
    "unit": "牙位",
    "sourceRow": 221
  },
  {
    "category": "implant-service",
    "code": "TTJH1322",
    "name": "口腔内植骨费（一般）",
    "price": 1620.0,
    "unit": "牙位",
    "sourceRow": 222
  },
  {
    "category": "implant-service",
    "code": "TTJH1323",
    "name": "口腔内植骨费（复杂）",
    "price": 2835.0,
    "unit": "牙位",
    "sourceRow": 223
  },
  {
    "category": "implant-service",
    "code": "TTJH1324",
    "name": "种植体周软组织移植费",
    "price": 810.0,
    "unit": "牙位",
    "sourceRow": 224
  },
  {
    "category": "implant-service",
    "code": "TTJK0914",
    "name": "种植牙冠修理费",
    "price": 162.0,
    "unit": "牙位",
    "sourceRow": 225
  },
  {
    "category": "implant-service",
    "code": "TTJH1325",
    "name": "种植体取出费",
    "price": 567.0,
    "unit": "牙位",
    "sourceRow": 226
  },
  {
    "category": "implant-service",
    "code": "TTJK0915",
    "name": "医学3D建",
    "price": 203.0,
    "unit": "例",
    "sourceRow": 227
  },
  {
    "category": "implant-service",
    "code": "TTJK0916",
    "name": "医学3D模型打印（口腔）",
    "price": 340.0,
    "unit": "件",
    "sourceRow": 228
  },
  {
    "category": "implant-service",
    "code": "TTJK0917",
    "name": "医学3D导板打印（口腔）",
    "price": 1094.0,
    "unit": "件",
    "sourceRow": 229
  },
  {
    "category": "implant-material",
    "code": "LOCAL-0230",
    "name": "胶原蛋白海绵",
    "price": 55.0,
    "unit": "个",
    "sourceRow": 230
  },
  {
    "category": "implant-material",
    "code": "LOCAL-0231",
    "name": "瑞士百丹特",
    "price": 10000.0,
    "unit": "颗",
    "sourceRow": 231
  },
  {
    "category": "implant-material",
    "code": "LOCAL-0232",
    "name": "意大利bb",
    "price": 8000.0,
    "unit": "颗",
    "sourceRow": 232
  },
  {
    "category": "implant-material",
    "code": "LOCAL-0233",
    "name": "伊诺亲水",
    "price": 6000.0,
    "unit": "颗",
    "sourceRow": 233
  },
  {
    "category": "implant-material",
    "code": "LOCAL-0234",
    "name": "奥齿泰",
    "price": 5000.0,
    "unit": "颗",
    "sourceRow": 234
  },
  {
    "category": "implant-material",
    "code": "LOCAL-0235",
    "name": "百康特",
    "price": 4000.0,
    "unit": "颗",
    "sourceRow": 235
  },
  {
    "category": "implant-material",
    "code": "LOCAL-0236",
    "name": "百康特",
    "price": 4000.0,
    "unit": "次",
    "sourceRow": 236
  },
  {
    "category": "implant-material",
    "code": "LOCAL-0237",
    "name": "骨膜",
    "price": 1000.0,
    "unit": "张",
    "sourceRow": 237
  },
  {
    "category": "implant-material",
    "code": "LOCAL-0238",
    "name": "骨粉",
    "price": 1000.0,
    "unit": "克",
    "sourceRow": 238
  },
  {
    "category": "whitening",
    "code": "013105010170000",
    "name": "牙齿内漂白费",
    "price": 30.0,
    "unit": "牙",
    "sourceRow": 239
  },
  {
    "category": "whitening",
    "code": "013105010170100",
    "name": "牙齿内漂白费-牙脱色费（扩展）",
    "price": 0.0,
    "unit": "牙",
    "sourceRow": 240
  },
  {
    "category": "whitening",
    "code": "013105010180000",
    "name": "全口牙齿漂白费",
    "price": 600.0,
    "unit": "次",
    "sourceRow": 241
  },
  {
    "category": "whitening",
    "code": "013105010180100",
    "name": "全口牙齿漂白费-牙列套漂白费（扩展）",
    "price": 0.0,
    "unit": "次",
    "sourceRow": 242
  },
  {
    "category": "whitening",
    "code": "C07050314301002077890000019",
    "name": "皓齿牙齿美白胶40%过氧化氢",
    "price": 298.19,
    "unit": "支",
    "sourceRow": 243
  },
  {
    "category": "whitening",
    "code": "LOCAL-0244",
    "name": "皓齿OpalescneceGO牙齿美白托盘6%",
    "price": 77.86,
    "unit": "副",
    "sourceRow": 244
  },
  {
    "category": "aesthetic",
    "code": "LOCAL-0245",
    "name": "美加嵌体",
    "price": 6000.0,
    "unit": "颗",
    "sourceRow": 245
  },
  {
    "category": "aesthetic",
    "code": "LOCAL-0246",
    "name": "3M嵌体",
    "price": 3500.0,
    "unit": "颗",
    "sourceRow": 246
  },
  {
    "category": "aesthetic",
    "code": "LOCAL-0247",
    "name": "瓷嵌体",
    "price": 2800.0,
    "unit": "颗",
    "sourceRow": 247
  },
  {
    "category": "aesthetic",
    "code": "LOCAL-0248",
    "name": "树脂嵌体",
    "price": 1000.0,
    "unit": "颗",
    "sourceRow": 248
  },
  {
    "category": "aesthetic",
    "code": "LOCAL-0249",
    "name": "美加贴面",
    "price": 6000.0,
    "unit": "颗",
    "sourceRow": 249
  },
  {
    "category": "aesthetic",
    "code": "LOCAL-0250",
    "name": "3M贴面",
    "price": 3500.0,
    "unit": "颗",
    "sourceRow": 250
  },
  {
    "category": "aesthetic",
    "code": "LOCAL-0251",
    "name": "瓷贴面",
    "price": 2800.0,
    "unit": "颗",
    "sourceRow": 251
  },
  {
    "category": "aesthetic",
    "code": "LOCAL-0252",
    "name": "树脂贴面",
    "price": 1000.0,
    "unit": "颗",
    "sourceRow": 252
  },
  {
    "category": "orthodontic",
    "code": "013306020010001",
    "name": "正畸支抗钉植入费-儿童（加收）",
    "price": 43.2,
    "unit": "次",
    "sourceRow": 253
  },
  {
    "category": "orthodontic",
    "code": "013306020010000",
    "name": "正畸支抗钉植入费",
    "price": 288.0,
    "unit": "每钉",
    "sourceRow": 254
  },
  {
    "category": "orthodontic",
    "code": "013105020230000",
    "name": "错合畸形治疗设计费",
    "price": 480.0,
    "unit": "次",
    "sourceRow": 255
  },
  {
    "category": "orthodontic",
    "code": "013105020010000",
    "name": "乳牙期错合矫治费（常规）",
    "price": 2160.0,
    "unit": "疗程",
    "sourceRow": 256
  },
  {
    "category": "orthodontic",
    "code": "013105020020000",
    "name": "乳牙期错合矫治费（复杂）",
    "price": 3200.0,
    "unit": "疗程",
    "sourceRow": 257
  },
  {
    "category": "orthodontic",
    "code": "013105020030000",
    "name": "替牙期Ⅰ类错合矫治费（常规）",
    "price": 3200.0,
    "unit": "疗程",
    "sourceRow": 258
  },
  {
    "category": "orthodontic",
    "code": "013105020040000",
    "name": "替牙期Ⅰ类错合矫治费（复杂）",
    "price": 4800.0,
    "unit": "疗程",
    "sourceRow": 259
  },
  {
    "category": "orthodontic",
    "code": "013105020050000",
    "name": "替牙期Ⅱ类错合矫治费（常规）",
    "price": 4000.0,
    "unit": "疗程",
    "sourceRow": 260
  },
  {
    "category": "orthodontic",
    "code": "013105020060000",
    "name": "替牙期Ⅱ类错合矫治费（复杂）",
    "price": 6000.0,
    "unit": "疗程",
    "sourceRow": 261
  },
  {
    "category": "orthodontic",
    "code": "013105020070000",
    "name": "替牙期Ⅲ类错合矫治费（常规）",
    "price": 5400.0,
    "unit": "疗程",
    "sourceRow": 262
  },
  {
    "category": "orthodontic",
    "code": "013105020080000",
    "name": "替牙期Ⅲ类错合矫治费（复杂）",
    "price": 8160.0,
    "unit": "疗程",
    "sourceRow": 263
  },
  {
    "category": "orthodontic",
    "code": "013105020090000",
    "name": "恒牙期Ⅰ类错合矫治费（常规）",
    "price": 12800.0,
    "unit": "疗程",
    "sourceRow": 264
  },
  {
    "category": "orthodontic",
    "code": "013105020100000",
    "name": "恒牙期Ⅰ类错合矫治费（复杂）",
    "price": 16000.0,
    "unit": "疗程",
    "sourceRow": 265
  },
  {
    "category": "orthodontic",
    "code": "013105020110000",
    "name": "恒牙期Ⅱ类错合矫治费（常规）",
    "price": 14880.0,
    "unit": "疗程",
    "sourceRow": 266
  },
  {
    "category": "orthodontic",
    "code": "013105020120000",
    "name": "恒牙期Ⅱ类错合矫治费（复杂）",
    "price": 22400.0,
    "unit": "疗程",
    "sourceRow": 267
  },
  {
    "category": "orthodontic",
    "code": "013105020130000",
    "name": "恒牙期Ⅲ类错合矫治费（常规）",
    "price": 14880.0,
    "unit": "疗程",
    "sourceRow": 268
  },
  {
    "category": "orthodontic",
    "code": "013105020140000",
    "name": "恒牙期Ⅲ类错合矫治费（复杂）",
    "price": 20800.0,
    "unit": "疗程",
    "sourceRow": 269
  },
  {
    "category": "orthodontic",
    "code": "013105020150000",
    "name": "恒牙期Ⅰ类错合矫形功能治疗费",
    "price": 5600.0,
    "unit": "疗程",
    "sourceRow": 270
  },
  {
    "category": "orthodontic",
    "code": "013105020160000",
    "name": "恒牙期Ⅱ类错合矫形功能治疗费",
    "price": 6400.0,
    "unit": "疗程",
    "sourceRow": 271
  },
  {
    "category": "orthodontic",
    "code": "013105020170000",
    "name": "恒牙期Ⅲ类错合矫形功能治疗费",
    "price": 7200.0,
    "unit": "疗程",
    "sourceRow": 272
  },
  {
    "category": "orthodontic",
    "code": "013105020210000",
    "name": "口腔固定保持器安装费",
    "price": 432.0,
    "unit": "单颌",
    "sourceRow": 273
  },
  {
    "category": "orthodontic",
    "code": "013105020220000",
    "name": "口腔固定保持器拆除费",
    "price": 216.0,
    "unit": "单颌",
    "sourceRow": 274
  },
  {
    "category": "orthodontic",
    "code": "013105020200000",
    "name": "局部正畸矫治费",
    "price": 5760.0,
    "unit": "象限•疗程",
    "sourceRow": 275
  },
  {
    "category": "orthodontic",
    "code": "LOCAL-0276",
    "name": "保持器",
    "price": 500.0,
    "unit": "次",
    "sourceRow": 276
  },
  {
    "category": "orthodontic",
    "code": "LOCAL-0277",
    "name": "舌侧矫正",
    "price": 25000.0,
    "unit": "次",
    "sourceRow": 277
  },
  {
    "category": "orthodontic",
    "code": "LOCAL-0278",
    "name": "隐形矫正",
    "price": 20000.0,
    "unit": "次",
    "sourceRow": 278
  },
  {
    "category": "orthodontic",
    "code": "LOCAL-0279",
    "name": "自锁陶瓷托槽",
    "price": 15000.0,
    "unit": "次",
    "sourceRow": 279
  },
  {
    "category": "orthodontic",
    "code": "LOCAL-0280",
    "name": "自锁金属托槽",
    "price": 8000.0,
    "unit": "次",
    "sourceRow": 280
  },
  {
    "category": "orthodontic",
    "code": "LOCAL-0281",
    "name": "金属托槽",
    "price": 6000.0,
    "unit": "次",
    "sourceRow": 281
  },
  {
    "category": "orthodontic-material",
    "code": "LOCAL-0282",
    "name": "奥瑞诗瓷系列陶瓷自锁托槽",
    "price": 320.0,
    "unit": "副",
    "sourceRow": 282
  },
  {
    "category": "orthodontic-material",
    "code": "LOCAL-0283",
    "name": "舒雅齐-经典系列-经典版",
    "price": 2980.0,
    "unit": "次服务周期5年",
    "sourceRow": 283
  },
  {
    "category": "orthodontic-material",
    "code": "LOCAL-0284",
    "name": "支抗钉",
    "price": 180.0,
    "unit": "个",
    "sourceRow": 284
  },
  {
    "category": "surgery",
    "code": "LOCAL-0285",
    "name": "拆线",
    "price": 50.0,
    "unit": "/牙位",
    "sourceRow": 285
  },
  {
    "category": "surgery",
    "code": "LOCAL-0286",
    "name": "缝合",
    "price": 60.0,
    "unit": "项",
    "sourceRow": 286
  },
  {
    "category": "surgery",
    "code": "LOCAL-0287",
    "name": "基础牙周治疗",
    "price": 800.0,
    "unit": "全口",
    "sourceRow": 287
  },
  {
    "category": "anesthesia",
    "code": "013301000030000",
    "name": "局部麻醉费（神经阻滞麻醉）非手术室20%收取",
    "price": 38.4,
    "unit": "次",
    "sourceRow": 288
  },
  {
    "category": "anesthesia",
    "code": "013301000010000",
    "name": "局部麻醉费（局部浸润麻醉）",
    "price": 24.0,
    "unit": "次",
    "sourceRow": 289
  },
  {
    "category": "anesthesia",
    "code": "013301000030000",
    "name": "局部麻醉费（神经阻滞麻醉）",
    "price": 192.0,
    "unit": "次",
    "sourceRow": 290
  },
  {
    "category": "radiology",
    "code": "213514",
    "name": "X线摄影成像（牙片）-人工智能辅助诊断（扩展）",
    "price": 22.0,
    "unit": "部位",
    "sourceRow": 291
  },
  {
    "category": "radiology",
    "code": "213513",
    "name": "X线摄影成像（牙片）",
    "price": 22.0,
    "unit": "部位",
    "sourceRow": 292
  },
  {
    "category": "radiology",
    "code": "213527",
    "name": "计算机体层成像（CT）平扫-口腔颌面锥形束CT（CBCT）（扩展）",
    "price": 252.0,
    "unit": "部位",
    "sourceRow": 293
  },
  {
    "category": "radiology",
    "code": "LOCAL-0294",
    "name": "全景片",
    "price": 100.0,
    "unit": "项",
    "sourceRow": 294
  },
  {
    "category": "radiology",
    "code": "LOCAL-0295",
    "name": "头颅定位侧位片",
    "price": 100.0,
    "unit": "项",
    "sourceRow": 295
  },
  {
    "category": "radiology",
    "code": "LOCAL-0296",
    "name": "头颅定位正位片",
    "price": 100.0,
    "unit": "项",
    "sourceRow": 296
  },
  {
    "category": "consumable",
    "code": "LOCAL-0297",
    "name": "纤维带",
    "price": 6.0,
    "unit": "条",
    "sourceRow": 297
  },
  {
    "category": "consumable",
    "code": "LOCAL-0298",
    "name": "氯己定漱口水",
    "price": 3.5,
    "unit": "瓶",
    "sourceRow": 298
  },
  {
    "category": "consumable",
    "code": "LOCAL-0299",
    "name": "白翡翠（根管冲洗液）",
    "price": 2.5,
    "unit": "次",
    "sourceRow": 299
  },
  {
    "category": "consumable",
    "code": "LOCAL-0300",
    "name": "过氧化氢",
    "price": 2.0,
    "unit": "次",
    "sourceRow": 300
  },
  {
    "category": "consumable",
    "code": "LOCAL-0301",
    "name": "氯化钠注射液",
    "price": 6.27,
    "unit": "次",
    "sourceRow": 301
  },
  {
    "category": "consumable",
    "code": "LOCAL-0302",
    "name": "盐酸利多卡因注射液",
    "price": 2.7,
    "unit": "支",
    "sourceRow": 302
  },
  {
    "category": "consumable",
    "code": "LOCAL-0303",
    "name": "阿替卡因肾上腺素注射液（必兰麻）",
    "price": 69.0,
    "unit": "支",
    "sourceRow": 303
  },
  {
    "category": "consumable",
    "code": "LOCAL-0304",
    "name": "一次性使用冲洗管",
    "price": 14.5,
    "unit": "次",
    "sourceRow": 304
  }
];
