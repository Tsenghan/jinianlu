export type AchievementCategory =
  | 'project'
  | 'paper'
  | 'patent'
  | 'honor'
  | 'standard'
  | 'other';

/**
 * A contributor (author / inventor / participant) of an achievement.
 *
 * - Internal contributor: `memberId` references a MemberProfile in the archive. Counted in all
 *   per-member statistics, perspectives, lead/funding accounting and highlighting.
 * - External contributor: `memberId === ''`. Only the name / rank / role are kept so the author
 *   list stays complete and correctly ordered (citations, rank such as "第 3 作者"), but the
 *   person is never counted in any statistics and has no member profile.
 */
export interface Contributor {
  memberId: string;
  name: string;
  role: string;
  rank: number;
  isCorresponding: boolean;
}

export interface AchievementAttachment {
  id: string;
  name: string;
  label: string;
  storedName: string;
  mimeType: string;
  size: number;
  uploadedAt: string;
}

export interface ArchiveWorkspace {
  id: string;
  name: string;
  description: string;
  ownerUid: string;
  createdAt: string;
  updatedAt: string;
}

export interface MemberProfile {
  id: string;
  archiveId: string;
  name: string;
  title: string;
  affiliation: string;
  email: string;
  researchAreas: string[];
  bio: string;
  /** Alternative spellings used for matching & highlighting, e.g. "Lin Z.", "Zhiyuan Lin". */
  aliases: string[];
  createdByUid: string;
  updatedByUid: string;
  createdAt: string;
  updatedAt: string;
}

export type AchievementDetailMap = Record<string, string>;

export interface Achievement {
  id: string;
  archiveId: string;
  category: AchievementCategory;
  title: string;
  date: string; // YYYY or YYYY-MM or YYYY-MM-DD (category-specific primary date)
  year: number;
  level: string;
  organization: string;
  code: string;
  status: string;
  funding: number; // 万元
  summary: string;
  url: string;
  tags: string[];
  detail: AchievementDetailMap;
  attachments: AchievementAttachment[];
  contributors: Contributor[];
  memberIds: string[];
  featuredByMemberIds: string[];
  createdByUid: string;
  updatedByUid: string;
  createdAt: string;
  updatedAt: string;
}

export interface TrashEntry {
  achievement: Achievement;
  deletedAt: string;
}

export interface ArchiveSnapshotV1 {
  schemaVersion: '1.0.0';
  exportedAt: string;
  source: 'jinianlu-web';
  workspace: {
    name: string;
    description: string;
  };
  members: Array<{
    id: string;
    name: string;
    title: string;
    affiliation: string;
    email: string;
    researchAreas: string[];
    bio: string;
    aliases?: string[];
    createdAt: string;
    updatedAt: string;
  }>;
  achievements: Array<{
    id: string;
    category: AchievementCategory;
    title: string;
    date: string;
    year: number;
    level: string;
    organization: string;
    code: string;
    status: string;
    funding: number;
    summary: string;
    url: string;
    tags: string[];
    detail: AchievementDetailMap;
    attachments?: AchievementAttachment[];
    contributors: Contributor[];
    memberIds: string[];
    featuredByMemberIds: string[];
    createdAt: string;
    updatedAt: string;
  }>;
}

export type ViewTab = 'overview' | 'records' | 'analytics' | 'invoke';
export type ActivePerspective = 'all' | string;
export type RoleFilterMode = 'all' | 'lead' | 'participate';
export type AttachmentFilterMode = 'all' | 'with' | 'without';
export type SortMode =
  | 'date_desc'
  | 'date_asc'
  | 'lead_first'
  | 'funding_desc'
  | 'attachments_desc';

export interface RecordsDrillFilter {
  nonce: number;
  category?: 'all' | AchievementCategory;
  year?: number | 'all';
  roleMode?: RoleFilterMode;
  incompleteOnly?: boolean;
  attachmentFilter?: AttachmentFilterMode;
  statusFilter?: string;
  excludeCollective?: boolean;
  /** Filter by an internal contributor (member id). */
  memberId?: string;
  tag?: string;
  level?: string;
  yearFrom?: number;
  yearTo?: number;
  /** Explicit id set (e.g. "30 天内到期项目"); RecordsView shows only these with a removable chip. */
  ids?: string[];
  idsLabel?: string;
  /** Only focus the search box; keep all other current filters untouched. */
  focusSearch?: boolean;
}

export interface DetailFieldSpec {
  key: string;
  label: string;
  placeholder: string;
  options?: string[];
}

export const BLUEPRINT_LIMITS = {
  ID_PATTERN: /^[a-zA-Z0-9_-]+$/,
  STORED_FILE_PATTERN: /^att_[a-zA-Z0-9_-]+\.[a-z0-9]{2,5}$/,
  DATE_PATTERN: /^[0-9]{4}(-[0-9]{2})?(-[0-9]{2})?$/,
  ID_MAX: 128,
  ARCHIVE_NAME_MAX: 120,
  ARCHIVE_DESC_MAX: 500,
  ACCESS_LABEL_MAX: 80,
  MEMBER_NAME_MAX: 80,
  MEMBER_TITLE_MAX: 100,
  MEMBER_AFFILIATION_MAX: 160,
  MEMBER_EMAIL_MAX: 160,
  MEMBER_BIO_MAX: 600,
  RESEARCH_AREAS_MAX: 8,
  MEMBER_ALIASES_MAX: 8,
  ACHIEVEMENT_TITLE_MAX: 240,
  ACHIEVEMENT_DATE_MAX: 20,
  ACHIEVEMENT_LEVEL_MAX: 80,
  ACHIEVEMENT_ORG_MAX: 180,
  ACHIEVEMENT_CODE_MAX: 120,
  ACHIEVEMENT_STATUS_MAX: 40,
  ACHIEVEMENT_SUMMARY_MAX: 1500,
  ACHIEVEMENT_URL_MAX: 500,
  ACHIEVEMENT_TAGS_MAX: 8,
  ACHIEVEMENT_DETAIL_MAX_KEYS: 12,
  ACHIEVEMENT_DETAIL_VAL_MAX: 200,
  ACHIEVEMENT_CONTRIBUTORS_MAX: 60, // internal members + external authors (full author list)
  CONTRIBUTOR_ROLE_MAX: 60,
  ACHIEVEMENT_ATTACHMENTS_MAX: 12,
  ATTACHMENT_NAME_MAX: 180,
  ATTACHMENT_LABEL_MAX: 40,
  ATTACHMENT_SIZE_MAX: 25 * 1024 * 1024, // 25 MB
  YEAR_MIN: 1950,
  YEAR_MAX: 2100,
  FUNDING_MAX: 1000000,
} as const;

export const ALLOWED_DETAIL_KEYS = new Set<string>([
  // 承担项目
  'end_date',
  'source',
  'undertaking_unit',
  'funding_received',
  'conclusion',
  // 学术论文
  'paper_type',
  'volume_issue',
  'impact_factor',
  'issn',
  // 专利
  'patent_type',
  'apply_no',
  'grant_date',
  'transfer',
  // 荣誉奖励
  'award_grade',
  'rank',
  'award_project',
  'honor_scope',
  'collective_name',
  // 标准与软著
  'implement_date',
  'drafting_unit',
  // 其他成果
  'work_scale',
]);

export interface CategoryMetaSpec {
  label: string;
  shortLabel: string;
  titlePlaceholder: string;
  dateLabel: string;
  datePlaceholder: string;
  orgLabel: string;
  orgPlaceholder: string;
  codeLabel: string;
  codePlaceholder: string;
  hasLevel: boolean;
  levelLabel: string;
  levelPlaceholder: string;
  levelOptions: string[];
  fundingLabel?: string;
  statusOptions: string[];
  rolePresets: string[];
  attachmentLabels: string[];
  detailFields: DetailFieldSpec[];
  color: string;
}

export const CATEGORY_META: Record<AchievementCategory, CategoryMetaSpec> = {
  project: {
    label: '承担项目',
    shortLabel: '项目',
    titlePlaceholder: '项目或课题全称',
    dateLabel: '立项 / 开始日期',
    datePlaceholder: '如 2025-01-01 或 2025-01',
    orgLabel: '下达 / 委托方',
    orgPlaceholder: '如：国家自然科学基金委 / 科技部 / 省市科委 / 委托企业',
    codeLabel: '项目 / 合同编号',
    codePlaceholder: '如：62470001 或 2025YFB0000100',
    hasLevel: true,
    levelLabel: '项目级别',
    levelPlaceholder: '选择或输入项目级别',
    levelOptions: [
      '国家级',
      '省部级',
      '市厅局级',
      '校级 / 院所级',
      '横向委托',
      '企业自研',
      '国际合作',
    ],
    fundingLabel: '合同 / 立项经费（万元）',
    statusOptions: ['在研', '结题', '已立项', '申报中', '延期'],
    rolePresets: ['主持', '共同主持', '子课题负责人', '技术负责人', '核心骨干', '参与'],
    attachmentLabels: ['立项合同 / 任务书', '结题 / 验收证书', '立项批文', '经费凭证'],
    detailFields: [
      {
        key: 'end_date',
        label: '结题 / 截止日期',
        placeholder: '如 2027-12-31 或 2027-12',
      },
      {
        key: 'source',
        label: '所属计划 / 专项',
        placeholder: '如：国家自然科学基金面上项目 / 国家重点研发计划 / 企业横向',
      },
      {
        key: 'undertaking_unit',
        label: '承担单位',
        placeholder: '如：某大学 / 某研究所 / 某研发中心',
      },
      {
        key: 'funding_received',
        label: '到账 / 本人支配经费(万)',
        placeholder: '如：80.0',
      },
      {
        key: 'conclusion',
        label: '验收 / 结题结论',
        placeholder: '如：通过验收 / 优秀结题',
        options: ['通过验收', '优秀结题', '正常结题', '阶段评审通过'],
      },
    ],
    color: '#1E3A5F',
  },
  paper: {
    label: '学术论文',
    shortLabel: '论文',
    titlePlaceholder: '论文完整题名',
    dateLabel: '发表 / 出版日期',
    datePlaceholder: '如 2025-06 或 2025',
    orgLabel: '期刊 / 会议名称',
    orgPlaceholder: '如：Nature Communications / IEEE TPAMI / 自动化学报',
    codeLabel: 'DOI',
    codePlaceholder: '如：10.1038/s41467-025-00001-x',
    hasLevel: true,
    levelLabel: '收录与分区',
    levelPlaceholder: '选择或输入收录分区（如 SCI 一区 / CCF-A / CSSCI）',
    levelOptions: [
      'SCI 一区 (中科院)',
      'SCI 二区 (中科院)',
      'SCI 三区 (中科院)',
      'SCI 四区 (中科院)',
      'SCI · JCR Q1',
      'SCI · JCR Q2',
      'SCI · JCR Q3',
      'SCI · JCR Q4',
      'CCF-A',
      'CCF-B',
      'CCF-C',
      'SSCI',
      'A&HCI',
      'EI 期刊',
      'EI 会议',
      '中文卓越期刊',
      'CSSCI',
      'CSCD 核心',
      '中文核心',
      '科技核心',
      '一般期刊 / 会议',
    ],
    statusOptions: ['已发表', '在线发表', '已录用', '审稿中'],
    rolePresets: ['第一作者', '共同第一作者', '通讯作者', '共同通讯作者', '第二作者', '参与作者'],
    attachmentLabels: ['论文全文 PDF', '检索收录报告', '录用通知', '封面及目录页'],
    detailFields: [
      {
        key: 'paper_type',
        label: '论文类型',
        placeholder: '期刊论文 / 综述 / 会议论文',
        options: ['期刊论文', '综述论文', '国际会议论文', '国内会议论文', '短文 / 快报', '预印本'],
      },
      {
        key: 'volume_issue',
        label: '卷(期): 页码',
        placeholder: '如：16(4): 1024-1038',
      },
      {
        key: 'impact_factor',
        label: '影响因子 (IF)',
        placeholder: '如：8.6',
      },
      {
        key: 'issn',
        label: 'ISSN / CN 刊号',
        placeholder: '如：2041-1723',
      },
    ],
    color: '#8C6239',
  },
  patent: {
    label: '专利',
    shortLabel: '专利',
    titlePlaceholder: '专利名称',
    dateLabel: '申请日期',
    datePlaceholder: '如 2025-04-15 或 2025',
    orgLabel: '专利权人 / 申请人',
    orgPlaceholder: '如：某大学 / 某研究院 / 某科技有限公司',
    codeLabel: '公开(公告)号 / 专利号',
    codePlaceholder: '如：CN118000001B 或 US12000001B2',
    hasLevel: false,
    levelLabel: '',
    levelPlaceholder: '',
    levelOptions: [],
    statusOptions: ['已授权', '实审中', '申请中', '已公开', '已转化', '已失效'],
    rolePresets: ['第一发明人', '共同第一发明人', '主要发明人', '参与发明人', '设计人'],
    attachmentLabels: ['专利证书', '受理通知书', '专利公开/授权文本', '转化许可合同'],
    detailFields: [
      {
        key: 'patent_type',
        label: '专利类型',
        placeholder: '发明专利 / 实用新型 / PCT 国际专利',
        options: ['发明专利', '实用新型', '外观设计', 'PCT 国际专利', '海外发明专利'],
      },
      {
        key: 'apply_no',
        label: '申请号',
        placeholder: '如：CN202510100001.X',
      },
      {
        key: 'grant_date',
        label: '授权公告日',
        placeholder: 'YYYY-MM-DD（授权后填写）',
      },
      {
        key: 'transfer',
        label: '转化 / 许可情况',
        placeholder: '如：技术转让 / 独占许可 / 作价入股 / 自行实施',
      },
    ],
    color: '#1F4E3D',
  },
  honor: {
    label: '荣誉奖励',
    shortLabel: '荣誉',
    titlePlaceholder: '奖项或荣誉称号全称',
    dateLabel: '获奖 / 授奖日期',
    datePlaceholder: '如 2025-10-18 或 2025',
    orgLabel: '授奖单位 / 机构',
    orgPlaceholder: '如：国务院 / 教育部 / 省市人民政府 / 国家级学会',
    codeLabel: '证书编号 / 文号',
    codePlaceholder: '如：2025-J-201-1-01',
    hasLevel: true,
    levelLabel: '奖励级别',
    levelPlaceholder: '选择或输入奖励级别',
    levelOptions: [
      '国家级',
      '省部级',
      '市厅局级',
      '行业协会 / 学会级',
      '校级 / 院所 / 单位级',
      '国际级',
    ],
    statusOptions: ['已获奖', '已入选', '公示中'],
    rolePresets: [
      '独立获奖',
      '排名第一',
      '排名第二',
      '排名第三及以后',
      '集体负责人',
      '集体成员',
    ],
    attachmentLabels: ['获奖证书', '表彰决定 / 红头文件', '集体奖牌照片', '公示截图'],
    detailFields: [
      {
        key: 'award_grade',
        label: '奖项等次',
        placeholder: '如：一等奖 / 金奖 / 人才入选',
        options: [
          '特等奖',
          '一等奖',
          '二等奖',
          '三等奖',
          '金奖',
          '银奖',
          '铜奖',
          '最佳论文 / 专项奖',
          '荣誉称号 / 人才入选',
        ],
      },
      {
        key: 'collective_name',
        label: '获奖集体名称',
        placeholder: '如：智能系统创新团队 / 重点实验室集体',
      },
      {
        key: 'rank',
        label: '证书排名说明',
        placeholder: '如：第 3 / 共 10 人（跨单位未全录时填写）',
      },
      {
        key: 'award_project',
        label: '获奖项目 / 成果名称',
        placeholder: '报奖项目或获奖作品名称（与标题不同时选填）',
      },
    ],
    color: '#8F3D2E',
  },
  standard: {
    label: '标准与软著',
    shortLabel: '标准软著',
    titlePlaceholder: '标准名称或软件著作权全称（含版本号）',
    dateLabel: '发布 / 登记日期',
    datePlaceholder: '如 2025-05-01 或 2025-05',
    orgLabel: '发布主管部门 / 著作权人',
    orgPlaceholder: '如：国家市场监督管理总局 / 国家版权局 / 著作权单位',
    codeLabel: '标准编号 / 软著登记号',
    codePlaceholder: '如：GB/T 12345-2025 或 2025SR0123456',
    hasLevel: true,
    levelLabel: '标准 / 软著类别',
    levelPlaceholder: '选择标准级别或软件著作权',
    levelOptions: [
      '国际标准 (ISO/IEC/IEEE)',
      '国家标准 (GB)',
      '行业标准',
      '地方标准',
      '团体标准',
      '企业标准',
      '软件著作权',
    ],
    statusOptions: ['已实施', '已发布', '已登记', '报批中', '征求意见', '起草中'],
    rolePresets: ['第一起草人', '主要起草人', '参与起草人', '著作权人', '主要开发人'],
    attachmentLabels: ['标准正式文本 PDF', '软著登记证书', '发布公告', '编制说明'],
    detailFields: [
      {
        key: 'implement_date',
        label: '实施日期 / 开发完成日',
        placeholder: '标准填实施日 YYYY-MM-DD；软著填开发完成日',
      },
      {
        key: 'drafting_unit',
        label: '归口 / 第一起草单位',
        placeholder: '如：全国专业标准化技术委员会 / 第一起草单位',
      },
    ],
    color: '#3B5249',
  },
  other: {
    label: '其他成果',
    shortLabel: '其他',
    titlePlaceholder: '学术专著、教材、咨询报告、成果评价、开源系统或新产品名称',
    dateLabel: '出版 / 完成日期',
    datePlaceholder: '如 2025-09 或 2025',
    orgLabel: '出版社 / 采纳或评价机构',
    orgPlaceholder: '如：科学出版社 / 高等教育出版社 / 鉴定评价机构',
    codeLabel: 'ISBN / 证书或备案号',
    codePlaceholder: '如：978-7-03-000000-0',
    hasLevel: true,
    levelLabel: '成果类型',
    levelPlaceholder: '选择专著、教材、咨询报告、成果评价等',
    levelOptions: [
      '学术专著',
      '编著 / 译著',
      '教材',
      '政策咨询报告 / 批示',
      '行业 / 产业报告',
      '科技成果评价 / 鉴定',
      '新产品 / 新技术 / 临床指南',
      '开源项目 / 数据集',
      '专有技术 / 工艺包',
      '其他产出',
    ],
    statusOptions: ['已出版', '已完成', '已采纳/批示', '已鉴定/认定', '编写中'],
    rolePresets: ['主编', '副主编', '独立作者', '第一完成人', '主要完成人', '参编'],
    attachmentLabels: ['封面及版权页扫描件', '成果评价/采纳证明', '参编证明', '全文或章节 PDF'],
    detailFields: [
      {
        key: 'work_scale',
        label: '撰写章节 / 字数 / 采纳评价结论',
        placeholder: '如：撰写第1-3章（8万字） / 鉴定结论：国际先进',
      },
    ],
    color: '#57534E',
  },
};

export const CATEGORY_ORDER: AchievementCategory[] = [
  'project',
  'paper',
  'patent',
  'honor',
  'standard',
  'other',
];
