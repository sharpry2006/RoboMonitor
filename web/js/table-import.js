// 文档/表格解析与智能列映射引擎（纯 JS、零依赖、无 DOM）
// 支持 CSV / TSV / Markdown / JSON / XLSX / DOCX / 纯文本，统一解析为表格与段落。

// ---------------------------------------------------------------------------
// 基础工具
// ---------------------------------------------------------------------------

function str(value) {
  if (value === null || value === undefined) return '';
  return typeof value === 'string' ? value : String(value);
}

function errorMessage(error) {
  if (!error) return '未知错误';
  if (typeof error === 'string') return error;
  return str(error.message || error);
}

function stripBom(value) {
  return str(value).replace(/^\uFEFF/, '');
}

function todayISO(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function cloneValue(value) {
  if (value === null || typeof value !== 'object') return value;
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return Array.isArray(value) ? [...value] : { ...value };
  }
}

function baseNameOf(fileName) {
  const raw = str(fileName).trim();
  if (!raw) return '';
  const base = raw.split(/[\\/]/).pop() || '';
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(0, dot) : base;
}

function getExtension(fileName) {
  const raw = str(fileName).trim();
  if (!raw) return '';
  const base = raw.split(/[\\/]/).pop() || '';
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return '';
  return base.slice(dot + 1).toLowerCase();
}

// 表头归一化：全角转半角、去括号及单位、去空白与标点、转小写
export function normalizeHeaderName(name) {
  let textValue = str(name);
  if (!textValue) return '';
  textValue = textValue.normalize('NFKC');
  textValue = textValue
    .replace(/\([^)]*\)?/g, '')
    .replace(/\[[^\]]*\]?/g, '')
    .replace(/\{[^}]*\}?/g, '')
    .replace(/【[^】]*】?/g, '');
  textValue = textValue.replace(/[^\p{L}\p{N}]+/gu, '').toLowerCase();
  return textValue;
}

function cellToString(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value).trim();
  return str(value).trim();
}

function cellText(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value).trim();
  return '';
}

function padRow(row, width) {
  const out = new Array(width).fill('');
  const source = Array.isArray(row) ? row : [];
  for (let i = 0; i < width; i++) {
    if (source[i] !== undefined) out[i] = source[i];
  }
  return out;
}

// ---------------------------------------------------------------------------
// 导入目标定义
// ---------------------------------------------------------------------------

const TODAY_AT_LOAD = todayISO();

export const IMPORT_FORMATS = ['csv', 'tsv', 'markdown', 'json', 'xlsx', 'docx', 'text'];

export const FORMAT_LABELS = {
  csv: 'CSV 表格',
  tsv: 'TSV 表格',
  markdown: 'Markdown 表格',
  json: 'JSON 数据',
  xlsx: 'Excel 工作簿',
  docx: 'Word 文档',
  text: '纯文本',
};

export const IMPORT_TARGETS = {
  tasks: {
    key: 'tasks',
    label: '任务',
    collection: 'tasks',
    idPrefix: 'tsk',
    icon: 'kanban',
    defaults: {
      vehicleId: '', category: '机械', ownerId: '', status: '待开始', priority: '中',
      progress: 0, dueDate: '', description: '',
    },
    fields: [
      {
        key: 'title', label: '任务名称', type: 'text', required: true,
        aliases: ['任务', '任务名称', '任务标题', '任务名', '标题', '事项', '工作内容', '工作事项', '内容', '待办事项', '待办', 'title', 'name', 'task', 'taskName', 'taskTitle', 'subject', 'item'],
      },
      {
        key: 'vehicleId', label: '关联车辆', type: 'ref-vehicle',
        aliases: ['车辆', '关联车辆', '所属车辆', '车型', '车号', '车辆编号', '车辆id', 'vehicle', 'vehicleId', 'car'],
      },
      {
        key: 'category', label: '组别', type: 'select', options: ['机械', '电控', '算法', '硬件', '运营'], default: '机械',
        aliases: ['组别', '分类', '类别', '专业', '部门', '分组', '组', 'category', 'group', 'team', 'field', 'domain'],
      },
      {
        key: 'ownerId', label: '负责人', type: 'ref-member',
        aliases: ['负责人', '责任人', '成员', '队员', '执行人', '经办人', '负责', 'owner', 'ownerId', 'assignee', 'member', 'responsible', 'leader'],
      },
      {
        key: 'status', label: '状态', type: 'select', options: ['待开始', '进行中', '待验收', '已完成', '受阻'], default: '待开始',
        aliases: ['状态', '进度状态', '完成状态', '任务状态', 'status', 'state'],
      },
      {
        key: 'priority', label: '优先级', type: 'select', options: ['高', '中', '低'], default: '中',
        aliases: ['优先级', '重要程度', '紧急程度', '紧要程度', 'priority', 'urgency', 'level'],
      },
      {
        key: 'progress', label: '完成度', type: 'int', min: 0, max: 100, default: 0,
        aliases: ['完成度', '进度', '完成率', '进度百分比', '百分比', 'progress', 'percent', 'percentage', 'completion'],
      },
      {
        key: 'dueDate', label: '截止日期', type: 'date',
        aliases: ['截止日期', '截止时间', '截止', '期限', '日期', '交付日期', '到期日', '到期日期', 'dueDate', 'deadline', 'due', 'dueOn'],
      },
      {
        key: 'description', label: '说明', type: 'text',
        aliases: ['说明', '描述', '备注', '验收标准', '详情', '备注说明', 'description', 'note', 'notes', 'remark', 'detail', 'details'],
      },
    ],
  },

  vehicles: {
    key: 'vehicles',
    label: '车辆',
    collection: 'vehicles',
    idPrefix: 'veh',
    icon: 'car',
    defaults: {
      name: '', code: '', type: '步兵', status: '预研中', ownerId: '', dueDate: '',
      budget: 0, order: 99, description: '',
      progress: { mechanical: 0, electrical: 0, algorithm: 0, hardware: 0 },
    },
    fields: [
      {
        key: 'name', label: '车辆名称', type: 'text', required: true,
        aliases: ['车辆名称', '车辆', '车名', '名称', '车辆名', 'name', 'vehicle', 'vehicleName', 'title'],
      },
      {
        key: 'code', label: '车号/编号', type: 'text',
        aliases: ['车号', '车辆编号', '编号', '代号', '车辆代号', '车牌', '车牌号', 'code', 'vehicleNo', 'number', 'no', 'serial'],
      },
      {
        key: 'type', label: '车型', type: 'select', options: ['英雄', '步兵', '哨兵', '工程', '空中', '自定义'], default: '步兵',
        aliases: ['类型', '车型', '车辆类型', '车辆类别', '组别', 'type', 'kind', 'vehicleType', 'category'],
      },
      {
        key: 'status', label: '状态', type: 'select', options: ['预研中', '设计中', '加工中', '装配中', '联调中', '测试中', '已完成'], default: '预研中',
        aliases: ['状态', '阶段', '进度状态', '研发状态', '当前阶段', 'status', 'stage', 'state', 'phase'],
      },
      {
        key: 'ownerId', label: '负责人', type: 'ref-member',
        aliases: ['负责人', '队长', '成员', '队员', '车长', 'owner', 'ownerId', 'assignee', 'member', 'leader'],
      },
      {
        key: 'dueDate', label: '截止日期', type: 'date',
        aliases: ['截止日期', '截止', '期限', '交付日期', '日期', '到期日', 'dueDate', 'deadline', 'due'],
      },
      {
        key: 'budget', label: '预算', type: 'number', min: 0, default: 0,
        aliases: ['预算', '预算金额', '预算（元）', '经费', '总预算', 'budget', 'budgetAmount', 'amount', 'cost'],
      },
      {
        key: 'order', label: '排序', type: 'int', default: 99,
        aliases: ['排序', '序号', '顺序', 'order', 'sort', 'sortOrder', 'index', 'seq'],
      },
      {
        key: 'description', label: '说明', type: 'text',
        aliases: ['说明', '描述', '备注', '简介', 'description', 'note', 'notes', 'remark', 'desc'],
      },
      {
        key: 'mechanical', label: '机械进度', type: 'int', min: 0, max: 100, default: 0,
        aliases: ['机械', '机械进度', '机械组', '结构', '结构进度', 'mechanical', 'mech', 'structure'],
      },
      {
        key: 'electrical', label: '电控进度', type: 'int', min: 0, max: 100, default: 0,
        aliases: ['电控', '电控进度', '电控组', '电气', '电气进度', '电路', 'electrical', 'electric', 'electronics'],
      },
      {
        key: 'algorithm', label: '算法进度', type: 'int', min: 0, max: 100, default: 0,
        aliases: ['算法', '算法进度', '算法组', '视觉', '视觉算法', 'algorithm', 'algo', 'vision'],
      },
      {
        key: 'hardware', label: '硬件进度', type: 'int', min: 0, max: 100, default: 0,
        aliases: ['硬件', '硬件进度', '硬件组', 'hardware'],
      },
    ],
  },

  members: {
    key: 'members',
    label: '队员',
    collection: 'members',
    idPrefix: 'mem',
    icon: 'users',
    defaults: {
      studentId: '', group: '机械', role: '组员', status: '在队', order: 99,
      skills: '', contact: '', note: '',
    },
    fields: [
      {
        key: 'name', label: '姓名', type: 'text', required: true,
        aliases: ['姓名', '名字', '成员姓名', '队员姓名', '名称', '成员', '队员', 'name', 'member', 'memberName', 'fullName', 'studentName'],
      },
      {
        key: 'studentId', label: '学号', type: 'text',
        aliases: ['学号', '学生学号', '学号/工号', '工号', 'studentId', 'studentNo', 'studentNumber', 'stuNo', 'sno', 'student_id'],
      },
      {
        key: 'group', label: '组别', type: 'select', options: ['机械', '电控', '算法', '硬件', '运营'], default: '机械',
        aliases: ['组别', '分组', '专业', '部门', '组', '所属组别', '类别', 'group', 'team', 'department', 'dept', 'category'],
      },
      {
        key: 'role', label: '角色', type: 'text', default: '组员',
        aliases: ['角色', '职务', '职位', '身份', '岗位', 'role', 'position', 'title', 'job'],
      },
      {
        key: 'status', label: '状态', type: 'select', options: ['在队', '休假', '离队'], default: '在队',
        aliases: ['状态', '在队状态', '成员状态', 'status', 'state'],
      },
      {
        key: 'order', label: '排序', type: 'int', default: 99,
        aliases: ['排序', '序号', '顺序', 'order', 'sort', 'index', 'seq'],
      },
      {
        key: 'skills', label: '技能', type: 'text',
        aliases: ['技能', '技能标签', '擅长', '特长', '技能特长', 'skills', 'skill', 'tags'],
      },
      {
        key: 'contact', label: '联系方式', type: 'text',
        aliases: ['联系方式', '联系', '电话', '手机', '手机号', '邮箱', '微信', 'contact', 'phone', 'tel', 'mobile', 'email', 'wechat'],
      },
      {
        key: 'note', label: '备注', type: 'text',
        aliases: ['备注', '说明', 'note', 'notes', 'remark', 'remarks'],
      },
    ],
  },

  budgets: {
    key: 'budgets',
    label: '预算分类',
    collection: 'budgets',
    idPrefix: 'bud',
    icon: 'wallet',
    defaults: { amount: 0, order: 99, note: '' },
    fields: [
      {
        key: 'name', label: '分类名称', type: 'text', required: true,
        aliases: ['预算分类', '分类名称', '预算科目', '科目', '类别', '分类', '名称', '预算类别', '预算项目', 'name', 'category', 'budgetName', 'title'],
      },
      {
        key: 'amount', label: '金额', type: 'number', min: 0, default: 0,
        aliases: ['预算金额', '金额', '额度', '预算额度', '预算（元）', '金额（元）', '费用', '数额', 'amount', 'budget', 'money', 'limit', 'quota'],
      },
      {
        key: 'order', label: '排序', type: 'int', default: 99,
        aliases: ['排序', '序号', '顺序', 'order', 'sort', 'index', 'seq'],
      },
      {
        key: 'note', label: '备注', type: 'text',
        aliases: ['备注', '说明', 'note', 'notes', 'remark', 'remarks', 'description'],
      },
    ],
  },

  transactions: {
    key: 'transactions',
    label: '流水',
    collection: 'transactions',
    idPrefix: 'txn',
    icon: 'receipt',
    defaults: {
      amount: 0, type: '支出', budgetId: '', date: TODAY_AT_LOAD,
      handlerId: '', vehicleId: '', note: '',
    },
    fields: [
      {
        key: 'title', label: '摘要', type: 'text', required: true,
        aliases: ['摘要', '事由', '标题', '名称', '事项', '交易标题', '流水标题', '用途', '项目', '交易说明', 'title', 'name', 'summary', 'item', 'reason'],
      },
      {
        key: 'amount', label: '金额', type: 'number', required: true, default: 0,
        aliases: ['金额', '金额（元）', '费用', '支出金额', '收入金额', '数额', '交易金额', 'amount', 'money', 'value', 'total'],
      },
      {
        key: 'type', label: '类型', type: 'select', options: ['支出', '收入'], default: '支出',
        aliases: ['类型', '收支类型', '收支', '方向', '交易类型', 'type', 'direction', 'kind'],
      },
      {
        key: 'budgetId', label: '预算分类', type: 'ref-budget',
        aliases: ['预算分类', '预算', '预算科目', '所属预算', '所属分类', '预算项目', 'budget', 'budgetId', 'category'],
      },
      {
        key: 'date', label: '日期', type: 'date',
        aliases: ['日期', '时间', '交易日期', '发生日期', '记账日期', 'date', 'time', 'day', 'createdAt', 'occurredAt'],
      },
      {
        key: 'handlerId', label: '经办人', type: 'ref-member',
        aliases: ['经办人', '经手人', '负责人', '处理人', '操作人', '成员', 'handler', 'handlerId', 'owner', 'member', 'operator'],
      },
      {
        key: 'vehicleId', label: '关联车辆', type: 'ref-vehicle',
        aliases: ['关联车辆', '车辆', '车号', '车型', '所属车辆', 'vehicle', 'vehicleId', 'car'],
      },
      {
        key: 'note', label: '备注', type: 'text',
        aliases: ['备注', '说明', 'note', 'notes', 'remark', 'remarks', 'description'],
      },
    ],
  },

  reimbursements: {
    key: 'reimbursements',
    label: '报销单',
    collection: 'reimbursements',
    idPrefix: 'reimb',
    icon: 'file',
    defaults: {
      amount: 0, status: '待审核', submittedAt: TODAY_AT_LOAD, invoiceCount: 1, note: '',
    },
    fields: [
      {
        key: 'title', label: '报销事项', type: 'text', required: true,
        aliases: ['报销单', '报销事项', '报销标题', '报销名称', '标题', '事由', '名称', '项目', '用途', '摘要', '报销内容', 'title', 'name', 'item', 'reason', 'subject'],
      },
      {
        key: 'applicantId', label: '申请人', type: 'ref-member',
        aliases: ['申请人', '报销人', '提交人', '经办人', '成员', '申请', 'applicant', 'applicantId', 'member', 'owner', 'submitter'],
      },
      {
        key: 'amount', label: '金额', type: 'number', required: true, default: 0,
        aliases: ['金额', '金额（元）', '报销金额', '费用', '费用（元）', 'total', 'amount', 'money'],
      },
      {
        key: 'budgetId', label: '预算分类', type: 'ref-budget',
        aliases: ['预算分类', '预算', '所属预算', '预算科目', '预算项目', '分类', 'budget', 'budgetId', 'category'],
      },
      {
        key: 'status', label: '状态', type: 'select', options: ['待审核', '审核中', '已批准', '已打款', '已驳回'], default: '待审核',
        aliases: ['状态', '审核状态', '报销状态', '审批状态', 'status', 'state'],
      },
      {
        key: 'submittedAt', label: '提交日期', type: 'date',
        aliases: ['提交日期', '提交时间', '申请日期', '日期', '报销日期', 'submittedAt', 'date', 'submitted', 'submittedDate'],
      },
      {
        key: 'invoiceCount', label: '发票数', type: 'int', min: 0, default: 1,
        aliases: ['发票数', '发票数量', '票据数', '票据数量', '发票', '票数', 'invoiceCount', 'invoices', 'invoice'],
      },
      {
        key: 'note', label: '备注', type: 'text',
        aliases: ['备注', '说明', 'note', 'notes', 'remark', 'remarks', 'description'],
      },
    ],
  },

  projects: {
    key: 'projects',
    label: '额外项目',
    collection: 'projects',
    idPrefix: 'prj',
    icon: 'folder',
    defaults: {
      status: '规划中', progress: 0, budget: 0, spent: 0, dueDate: '', description: '',
    },
    fields: [
      {
        key: 'name', label: '项目名称', type: 'text', required: true,
        aliases: ['项目名称', '项目', '名称', '项目名', '工程名称', 'name', 'project', 'projectName', 'title'],
      },
      {
        key: 'ownerId', label: '负责人', type: 'ref-member',
        aliases: ['负责人', '项目负责人', '队长', '成员', 'owner', 'ownerId', 'assignee', 'member', 'leader'],
      },
      {
        key: 'status', label: '状态', type: 'select', options: ['规划中', '进行中', '待验收', '已完成', '已暂停'], default: '规划中',
        aliases: ['状态', '项目状态', '进度状态', 'status', 'state'],
      },
      {
        key: 'progress', label: '完成度', type: 'int', min: 0, max: 100, default: 0,
        aliases: ['完成度', '进度', '完成率', '进度百分比', '百分比', 'progress', 'percent', 'completion'],
      },
      {
        key: 'budget', label: '预算', type: 'number', min: 0, default: 0,
        aliases: ['预算', '预算金额', '预算（元）', '经费', '总预算', 'budget', 'amount', 'budgetAmount'],
      },
      {
        key: 'spent', label: '已花费', type: 'number', min: 0, default: 0,
        aliases: ['已花费', '已支出', '花费', '支出', '实际支出', '已用金额', '已用预算', 'spent', 'cost', 'expense', 'actual', 'used'],
      },
      {
        key: 'dueDate', label: '截止日期', type: 'date',
        aliases: ['截止日期', '截止', '期限', '交付日期', '日期', '到期日', 'dueDate', 'deadline', 'due'],
      },
      {
        key: 'description', label: '说明', type: 'text',
        aliases: ['说明', '描述', '备注', '简介', 'description', 'note', 'notes', 'remark', 'desc'],
      },
    ],
  },

  manufacturers: {
    key: 'manufacturers',
    label: '加工商',
    collection: 'manufacturers',
    idPrefix: 'mfr',
    icon: 'factory',
    defaults: {
      processes: '', contact: '', phone: '', rating: 4.5, onTimeRate: 90, leadTimeDays: 3,
      status: '合作中', orderCount: 0, totalAmount: 0, favorite: false, note: '',
    },
    fields: [
      {
        key: 'name', label: '加工商名称', type: 'text', required: true,
        aliases: ['加工商名称', '加工商', '供应商名称', '供应商', '厂家', '厂商', '名称', '加工厂', 'name', 'manufacturer', 'manufacturerName', 'supplier', 'supplierName', 'vendor'],
      },
      {
        key: 'processes', label: '加工工艺', type: 'text',
        aliases: ['加工工艺', '工艺', '加工能力', '擅长工艺', '主营', '主营工艺', '经营范围', '加工范围', '工艺能力', 'processes', 'process', 'capabilities', 'capability', 'craft'],
      },
      {
        key: 'contact', label: '联系人', type: 'text',
        aliases: ['联系人', '对接人', '联系', '联系人姓名', 'contact', 'contactName', 'contactPerson', 'liaison'],
      },
      {
        key: 'phone', label: '电话', type: 'text',
        aliases: ['电话', '联系电话', '手机', '手机号', '联系方式', 'phone', 'tel', 'telephone', 'mobile', 'cell'],
      },
      {
        key: 'status', label: '状态', type: 'select', options: ['核心合作', '合作中', '观察中', '暂停合作'], default: '合作中',
        aliases: ['状态', '合作状态', '供应商状态', 'status', 'state'],
      },
      {
        key: 'favorite', label: '收藏', type: 'bool', default: false,
        aliases: ['收藏', '是否收藏', '优质供应商', '常用', '关注', '星标', 'favorite', 'favourite', 'star', 'starred', 'preferred'],
      },
      {
        key: 'rating', label: '评分', type: 'number', min: 0, max: 5, default: 4.5,
        aliases: ['评分', '评级', '星级', '分数', 'rating', 'score', 'stars', 'rate'],
      },
      {
        key: 'onTimeRate', label: '准时率', type: 'number', min: 0, max: 100, default: 90,
        aliases: ['准时率', '准时交付率', '按时交付率', '交期达成率', '准交率', 'onTimeRate', 'onTime', 'punctualRate', 'deliveryRate'],
      },
      {
        key: 'leadTimeDays', label: '交期(天)', type: 'int', min: 0, default: 3,
        aliases: ['交期', '交货周期', '交货天数', '加工周期', '交付周期', '周期天数', '生产周期', 'leadTimeDays', 'leadTimeDay', 'deliveryDays', 'cycle'],
      },
      {
        key: 'orderCount', label: '合作次数', type: 'int', min: 0, default: 0,
        aliases: ['合作次数', '订单数', '订单数量', '下单次数', '加工次数', 'orderCount', 'orders'],
      },
      {
        key: 'totalAmount', label: '累计金额', type: 'number', min: 0, default: 0,
        aliases: ['累计金额', '总金额', '累计加工额', '累计成交金额', '合作金额', 'totalAmount', 'amount', 'total'],
      },
      {
        key: 'note', label: '备注', type: 'text',
        aliases: ['备注', '说明', 'note', 'notes', 'remark', 'remarks', 'description', 'desc'],
      },
    ],
  },

  sponsors: {
    key: 'sponsors',
    label: '赞助商',
    collection: 'sponsors',
    idPrefix: 'spo',
    icon: 'handshake',
    defaults: {
      type: '现金', amount: 0, received: 0, status: '洽谈中', contact: '',
      benefits: '', signedAt: '', dueDate: '', note: '',
    },
    fields: [
      {
        key: 'name', label: '赞助商名称', type: 'text', required: true,
        aliases: ['赞助商名称', '赞助商', '赞助单位', '赞助企业', '赞助方', '名称', '公司名称', 'name', 'sponsor', 'sponsorName', 'company', 'partner'],
      },
      {
        key: 'type', label: '类型', type: 'select', options: ['现金', '物资', '技术'], default: '现金',
        aliases: ['类型', '赞助类型', '赞助方式', '方式', '类别', 'type', 'kind', 'category'],
      },
      {
        key: 'amount', label: '金额', type: 'number', min: 0, default: 0,
        aliases: ['金额', '赞助金额', '金额（元）', '承诺金额', '总金额', '费用', 'amount', 'money', 'total'],
      },
      {
        key: 'received', label: '已到账', type: 'number', min: 0, default: 0,
        aliases: ['已到账', '已到账金额', '到账金额', '已收金额', '回款金额', '已收款', '已收到', 'received', 'receivedAmount', 'paid', 'arrived'],
      },
      {
        key: 'status', label: '状态', type: 'select', options: ['洽谈中', '已签约', '部分到账', '已到账', '已结束'], default: '洽谈中',
        aliases: ['状态', '赞助状态', '合作状态', '进展', 'status', 'state', 'stage'],
      },
      {
        key: 'contact', label: '联系人', type: 'text',
        aliases: ['联系人', '对接人', '联系方式', '联系', 'contact', 'contactName', 'liaison'],
      },
      {
        key: 'benefits', label: '权益', type: 'text',
        aliases: ['权益', '赞助权益', '回报', '权益说明', '合作权益', 'benefits', 'benefit', 'rights', 'returns'],
      },
      {
        key: 'signedAt', label: '签约日期', type: 'date',
        aliases: ['签约日期', '签约时间', '签订日期', '签署日期', 'signedAt', 'signed', 'signDate', 'contractDate'],
      },
      {
        key: 'dueDate', label: '截止日期', type: 'date',
        aliases: ['截止日期', '到期日', '到期日期', '尾款日期', '截止', '期限', 'dueDate', 'deadline', 'due'],
      },
      {
        key: 'note', label: '备注', type: 'text',
        aliases: ['备注', '说明', 'note', 'notes', 'remark', 'remarks', 'description'],
      },
    ],
  },

  standardParts: {
    key: 'standardParts',
    label: '车辆标准件',
    collection: 'vehicleParts',
    partKind: 'standard',
    idPrefix: 'part',
    icon: 'cube',
    defaults: {
      spec: '', qty: 1, unitPrice: 0, supplierId: '', supplierName: '', link: '', note: '',
    },
    fields: [
      {
        key: 'name', label: '名称', type: 'text', required: true,
        aliases: ['零件名称', '标准件名称', '标准件', '名称', '零件', '品名', '物料名称', '物品名称', 'name', 'part', 'partName', 'item', 'title', 'standardPart'],
      },
      {
        key: 'spec', label: '规格', type: 'text',
        aliases: ['规格', '型号', '规格型号', '尺寸', '材质', '材质规格', 'spec', 'specification', 'model', 'size', 'material'],
      },
      {
        key: 'qty', label: '数量', type: 'int', min: 1, default: 1,
        aliases: ['数量', '个数', '件数', '需求数量', '采购数量', '用量', '数目', 'qty', 'quantity', 'count', 'num', 'pcs'],
      },
      {
        key: 'unitPrice', label: '单价', type: 'number', min: 0, default: 0,
        aliases: ['单价', '单价（元）', '单价(元)', '价格', '单价/元', '元/个', '单位价格', 'unitPrice', 'price', 'unitCost', 'cost'],
      },
      {
        key: 'supplierId', label: '供应商', type: 'ref-manufacturer',
        aliases: ['供应商', '加工商', '厂家', '厂商', '供应商名称', '加工商名称', '厂家名称', '厂商名称', '供应商id', '加工商id', 'supplier', 'supplierId', 'supplierName', 'manufacturer', 'manufacturerId', 'manufacturerName', 'vendor', 'vendorName', 'mfr'],
      },
      {
        key: 'supplierName', label: '自定义供应商', type: 'text',
        aliases: ['自定义供应商', '自定义加工商', '其他供应商', '临时供应商', '手工供应商', '未收录供应商', 'customSupplier', 'otherSupplier', 'manualSupplier'],
      },
      {
        key: 'link', label: '链接', type: 'text',
        aliases: ['链接', '网址', '购买链接', '商品链接', '采购链接', '报价链接', 'url', 'link', 'href', 'website', 'purchaseUrl'],
      },
      {
        key: 'note', label: '备注', type: 'text',
        aliases: ['备注', '说明', 'note', 'notes', 'remark', 'remarks', 'description'],
      },
    ],
  },

  machinedParts: {
    key: 'machinedParts',
    label: '车辆加工件',
    collection: 'vehicleParts',
    partKind: 'machined',
    idPrefix: 'part',
    icon: 'wrench',
    defaults: {
      spec: '', qty: 1, unitPrice: 0, supplierId: '', supplierName: '', link: '', note: '',
    },
    fields: [
      {
        key: 'name', label: '名称', type: 'text', required: true,
        aliases: ['零件名称', '加工件名称', '加工件', '名称', '零件', '品名', '物料名称', '物品名称', 'name', 'part', 'partName', 'item', 'title', 'machinedPart'],
      },
      {
        key: 'spec', label: '规格', type: 'text',
        aliases: ['规格', '型号', '规格型号', '尺寸', '材质', '材质规格', 'spec', 'specification', 'model', 'size', 'material'],
      },
      {
        key: 'qty', label: '数量', type: 'int', min: 1, default: 1,
        aliases: ['数量', '个数', '件数', '需求数量', '采购数量', '用量', '数目', 'qty', 'quantity', 'count', 'num', 'pcs'],
      },
      {
        key: 'unitPrice', label: '单价', type: 'number', min: 0, default: 0,
        aliases: ['单价', '单价（元）', '单价(元)', '价格', '单价/元', '元/个', '单位价格', 'unitPrice', 'price', 'unitCost', 'cost'],
      },
      {
        key: 'supplierId', label: '加工商', type: 'ref-manufacturer',
        aliases: ['供应商', '加工商', '厂家', '厂商', '供应商名称', '加工商名称', '厂家名称', '厂商名称', '供应商id', '加工商id', 'supplier', 'supplierId', 'supplierName', 'manufacturer', 'manufacturerId', 'manufacturerName', 'vendor', 'vendorName', 'mfr'],
      },
      {
        key: 'supplierName', label: '自定义加工商', type: 'text',
        aliases: ['自定义供应商', '自定义加工商', '其他供应商', '临时供应商', '手工供应商', '未收录供应商', 'customSupplier', 'otherSupplier', 'manualSupplier'],
      },
      {
        key: 'link', label: '链接', type: 'text',
        aliases: ['链接', '网址', '购买链接', '商品链接', '采购链接', '报价链接', 'url', 'link', 'href', 'website', 'purchaseUrl'],
      },
      {
        key: 'note', label: '备注', type: 'text',
        aliases: ['备注', '说明', 'note', 'notes', 'remark', 'remarks', 'description'],
      },
    ],
  },
};

// ---------------------------------------------------------------------------
// 枚举同义词、布尔值
// ---------------------------------------------------------------------------

const SELECT_SYNONYMS = {
  // 通用状态
  待开始: ['未开始', '未启动', '待办', '未处理', '待处理', '待开展', 'todo', 'not started', 'notstarted', 'pending', 'new', 'open', 'backlog'],
  进行中: ['处理中', '正在做', '进行', '开展中', '执行中', 'doing', 'in progress', 'inprogress', 'ongoing', 'processing', 'wip', 'underway'],
  待验收: ['待审核', '审核中', '待审查', '待确认', '验收中', '待验收', 'review', 'reviewing', 'pending review', 'pendingreview', 'waiting review', 'under review', 'underreview', 'to review'],
  已完成: ['完成', '已完成', '完成100%', '100%', '已办', '已办结', 'done', 'completed', 'complete', 'finished', 'finish', 'closed'],
  受阻: ['阻塞', '被阻塞', '卡住', '受阻', 'blocked', 'block', 'stuck', 'on hold', 'onhold', 'obstacle'],
  // 优先级
  高: ['高优先级', '高优先', '重要', '紧急', '加急', 'high', 'urgent', 'p0', 'high priority', 'highpriority', 'important'],
  中: ['中优先级', '中优先', '中等', '普通', '一般', '正常', 'medium', 'normal', 'mid', 'middle', 'p1', 'medium priority', 'mediumpriority'],
  低: ['低优先级', '低优先', '次要', '不急', '低', 'low', 'minor', 'p2', 'p3', 'low priority', 'lowpriority'],
  // 组别
  机械: ['机械组', '结构', '结构组', '机械结构', 'mechanical', 'mech', 'structure'],
  电控: ['电控组', '电子', '电气', '电气组', '电路', 'electrical', 'electric', 'electronics'],
  算法: ['算法组', '视觉', '视觉组', '识别', 'algorithm', 'algo', 'vision'],
  硬件: ['硬件组', '硬件设计', '电路板', 'hardware'],
  运营: ['运营组', '宣传', '财务', '管理', 'operation', 'operations', 'ops'],
  // 车辆类型
  英雄: ['英雄机器人', '英雄车', 'hero', 'heroes'],
  步兵: ['步兵机器人', '步兵车', '标准步兵', 'infantry', 'infantryrobot'],
  哨兵: ['哨兵机器人', '哨兵车', '自动步兵', 'sentry', 'sentryrobot'],
  工程: ['工程机器人', '工程车', 'engineer', 'engineering', 'eng'],
  空中: ['空中机器人', '无人机', '空中车', 'drone', 'drones', 'aerial', 'dart'],
  自定义: ['其他', '其它', 'custom', 'other', '自定义类型'],
  // 车辆研发状态
  预研中: ['预研', '调研中', '调研', '立项', '预研阶段', 'preresearch', 'researching', 'research'],
  设计中: ['设计', '方案设计', '建模中', '设计阶段', 'design', 'designing'],
  加工中: ['加工', '制作中', '生产', '制造', '加工阶段', 'cnc', 'machining', 'manufacturing', 'producing'],
  装配中: ['装配', '组装', '组装中', '装配阶段', 'assembly', 'assembling'],
  联调中: ['联调', '调试中', '调试', '集成', '联调阶段', 'integration', 'commissioning', 'tuning', 'debugging'],
  测试中: ['测试', '试验', '测试阶段', 'testing', 'test', 'trials'],
  // 队员状态
  在队: ['在役', '正式', '现役', '在岗', '在队', 'active', 'in team', 'inteam', 'on the team'],
  休假: ['请假', '病假', '事假', '调休', '休假中', 'leave', 'on leave', 'onleave', 'vacation', 'rest'],
  离队: ['退出', '退队', '离职', '离任', '已退出', '离队', 'left', 'inactive', 'retired', 'quit', 'resigned'],
  // 收支类型
  支出: ['支', '付款', '花费', '消费', '出账', '支出', 'expense', 'expenditure', 'out', 'spend', 'spending', 'payment'],
  收入: ['收', '收款', '入账', '进账', '收入', 'income', 'revenue', 'in', 'earning', 'earnings'],
  // 项目状态
  规划中: ['规划', '计划中', '立项', '筹备', '筹备中', '规划阶段', 'planned', 'planning', 'idea'],
  已暂停: ['暂停', '挂起', '搁置', '暂停中', '暂缓', 'paused', 'pause', 'suspended', 'suspension'],
  // 加工商状态
  核心合作: ['核心', '核心供应商', '核心合作', '战略合作', '优质', '优质供应商', '核心伙伴', 'core', 'strategic', 'preferred', 'key partner'],
  合作中: ['合作', '正常', '合作中', '长期合作', 'active', 'cooperating', 'partner', 'cooperative'],
  观察中: ['观察', '考察', '试用', '试用中', '备选', '观察中', 'watching', 'observing', 'trial', 'probation'],
  暂停合作: ['暂停', '停止合作', '不合作', '终止合作', '暂停合作', 'paused', 'suspended', 'stopped', 'terminated'],
  // 赞助类型
  现金: ['资金', '钱', '现金', '现金赞助', 'money', 'cash', 'fund'],
  物资: ['物品', '实物', '物料', '物资', '实物赞助', 'goods', 'material', 'in kind', 'inkind'],
  技术: ['技术服务', '技术支持', '技术赞助', '技术', 'tech', 'technology', 'technical'],
  // 赞助状态
  洽谈中: ['洽谈', '沟通中', '谈判中', '意向', '跟进中', '洽谈中', 'contacting', 'negotiating', 'negotiation', 'talking', 'discussing'],
  已签约: ['签约', '已签', '合同已签', '签订', '已签订', '已签约', 'signed', 'contracted', 'contract signed'],
  部分到账: ['部分回款', '部分收款', '部分到账', '部分支付', 'partially paid', 'partiallypaid', 'partial', 'partially received', 'partial payment'],
  已到账: ['到账', '已收款', '收款', '回款', '已付', '已打款', '已到账', 'paid', 'received', 'arrived', 'fully paid'],
  已结束: ['结束', '已终止', '终止', '完成', '完结', '已完结', '已结束', 'ended', 'finished', 'closed', 'done', 'terminated'],
  // 报销状态
  待审核: ['待审', '待审批', '待审核', '提交', '新提交', '待处理', 'pending', 'pending review', 'pendingreview', 'submitted', 'waiting review'],
  审核中: ['审批中', '审核', '复核中', '审核中', 'in review', 'inreview', 'under review', 'underreview', 'reviewing'],
  已批准: ['批准', '已通过', '通过', '已同意', '已批', '已批准', 'approved', 'approve', 'passed', 'accepted'],
  已打款: ['已付款', '已支付', '打款', '付款完成', '已转账', '已报销', '已打款', 'paid', 'paid out', 'paidout', 'reimbursed', 'transferred'],
  已驳回: ['驳回', '已拒绝', '拒绝', '不通过', '未通过', '已退回', '退回', '已驳回', 'rejected', 'reject', 'denied', 'refused'],
};

const BOOL_TRUE = new Set([
  '是', '对', 'true', '1', 'yes', 'y', 't', '真', '收藏', '★', '⭐', '√', '✓',
  '有', '启用', '已收藏', '喜欢', 'on',
]);
const BOOL_FALSE = new Set([
  '否', '错', 'false', '0', 'no', 'n', 'f', '假', '空', '无', '×', '✗', 'x',
  '没有', '未收藏', 'none', 'null', '-', '—', 'off', '',
]);

// ---------------------------------------------------------------------------
// 格式嗅探
// ---------------------------------------------------------------------------

function looksLikeDataCell(cell) {
  const value = str(cell).trim();
  if (!value) return false;
  if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value)) return true;
  if (/^[¥￥$€£]?\s*[+-]?\d[\d,]*(?:\.\d+)?\s*(?:元|%|％|万|亿)?$/.test(value)) return true;
  if (/^\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?$/.test(value)) return true;
  if (/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(value)) return true;
  if (/^(?:true|false|yes|no)$/i.test(value)) return true;
  return false;
}

function looksLikeDataRow(row) {
  const cells = (Array.isArray(row) ? row : []).map(cell => str(cell).trim()).filter(Boolean);
  if (cells.length === 0) return false;
  return cells.every(looksLikeDataCell);
}

function isMarkdownSeparator(line) {
  const trimmed = str(line).trim();
  if (!trimmed || !trimmed.includes('|') || !trimmed.includes('-')) return false;
  let inner = trimmed;
  if (inner.startsWith('|')) inner = inner.slice(1);
  if (inner.endsWith('|')) inner = inner.slice(0, -1);
  const cells = inner.split('|').map(cell => cell.trim());
  if (cells.length === 0) return false;
  return cells.every(cell => /^:?-{1,}:?$/.test(cell));
}

function splitMarkdownRow(line) {
  let textValue = str(line).trim();
  if (textValue.startsWith('|')) textValue = textValue.slice(1);
  if (textValue.endsWith('|') && !textValue.endsWith('\\|')) textValue = textValue.slice(0, -1);
  const cells = [];
  let current = '';
  for (let i = 0; i < textValue.length; i++) {
    const ch = textValue[i];
    if (ch === '\\' && i + 1 < textValue.length && (textValue[i + 1] === '|' || textValue[i + 1] === '\\')) {
      current += textValue[i + 1];
      i += 1;
      continue;
    }
    if (ch === '|') {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function looksLikeMarkdown(textValue) {
  const lines = str(textValue).split(/\r?\n/);
  if (lines.some(line => line.includes('|') && isMarkdownSeparator(line))) return true;
  if (lines.some(line => {
    const trimmed = line.trim();
    return trimmed.length > 2 && trimmed.startsWith('|') && trimmed.endsWith('|');
  })) return true;
  if (lines.some(line => /^#{1,6}\s+\S/.test(line.trim()))) return true;
  return false;
}

// ---------------------------------------------------------------------------
// 分隔文本（CSV/TSV）解析
// ---------------------------------------------------------------------------

function parseDelimited(textValue, delimiter, warnings = []) {
  const input = stripBom(str(textValue));
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  let quoteStarted = false;
  let quoteWarned = false;
  let i = 0;
  const len = input.length;
  while (i < len) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      field += ch;
      i += 1;
      continue;
    }
    if (ch === '"' && field === '') {
      inQuotes = true;
      quoteStarted = true;
      i += 1;
      continue;
    }
    if (ch === delimiter) {
      row.push(field);
      field = '';
      quoteStarted = false;
      i += 1;
      continue;
    }
    if (ch === '\r' || ch === '\n') {
      row.push(field);
      field = '';
      quoteStarted = false;
      rows.push(row);
      row = [];
      if (ch === '\r' && input[i + 1] === '\n') i += 2;
      else i += 1;
      continue;
    }
    field += ch;
    i += 1;
  }
  if (inQuotes && !quoteWarned) {
    quoteWarned = true;
    warnings.push('CSV 中存在未闭合的引号，已尽力解析');
  }
  if (field !== '' || row.length > 0 || quoteStarted) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function detectDelimiter(textValue) {
  const input = str(textValue);
  const candidates = [',', '\t', ';', '|'];
  let best = { delimiter: ',', score: 0, modeCols: 1, consistency: 0, rowCount: 0, rows: [] };
  for (const delimiter of candidates) {
    const parsed = parseDelimited(input, delimiter, []);
    const rows = parsed
      .filter(row => row.some(cell => str(cell).trim() !== ''))
      .slice(0, 200);
    if (rows.length === 0) continue;
    const counts = rows.map(row => row.length);
    const maxCols = Math.max(...counts);
    if (maxCols < 2) continue;
    const freq = new Map();
    for (const count of counts) freq.set(count, (freq.get(count) || 0) + 1);
    let modeCols = 1;
    let modeCount = 0;
    for (const [cols, count] of freq) {
      if (count > modeCount || (count === modeCount && cols > modeCols)) {
        modeCols = cols;
        modeCount = count;
      }
    }
    if (modeCols < 2) continue;
    const consistency = modeCount / rows.length;
    const multiRatio = rows.filter(row => row.length >= 2).length / rows.length;
    const rowBonus = rows.length >= 2 ? 10 : 0;
    const score = modeCols * 8 + consistency * 45 + multiRatio * 25 + rowBonus;
    if (score > best.score) {
      best = { delimiter, score, modeCols, consistency, rowCount: rows.length, rows };
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// 通用表格构造
// ---------------------------------------------------------------------------

function buildTable(name, rawRows, warnings = [], options = {}) {
  const rows = (Array.isArray(rawRows) ? rawRows : [])
    .map(row => (Array.isArray(row) ? row.map(cellToString) : [cellToString(row)]))
    .filter(row => row.some(cell => cell !== ''));
  if (rows.length === 0) return null;
  const maxCols = rows.reduce((max, row) => Math.max(max, row.length), 0);
  if (maxCols === 0) return null;
  const dataLike = rows.length >= 2 && looksLikeDataRow(rows[0]);
  let headers;
  let dataRows;
  if (dataLike) {
    headers = Array.from({ length: maxCols }, (_, index) => `列${index + 1}`);
    dataRows = rows.map(row => padRow(row, maxCols));
  } else {
    const headerRaw = rows[0];
    const dataRaw = rows.slice(1);
    let width = maxCols;
    while (width > 1) {
      const headerCell = headerRaw[width - 1] !== undefined ? headerRaw[width - 1] : '';
      const columnEmpty = headerCell === '' && dataRaw.every(row => (row[width - 1] ?? '') === '');
      if (!columnEmpty) break;
      width -= 1;
    }
    headers = [];
    for (let index = 0; index < width; index++) {
      const headerCell = index < headerRaw.length ? headerRaw[index] : '';
      headers.push(headerCell !== '' ? headerCell : `列${index + 1}`);
    }
    dataRows = dataRaw.map(row => padRow(row, width));
    if (dataRows.length > 0 && !options.skipRaggedWarning && warnings) {
      const headerLen = headerRaw.length;
      if (dataRaw.some(row => row.length !== headerLen)) {
        warnings.push(`表格「${str(name) || '表格'}」中部分行的列数与表头不一致，已自动补齐或截断`);
      }
    }
  }
  return {
    name: str(name) || '表格',
    headers,
    rows: dataRows,
    rowCount: dataRows.length,
  };
}

// ---------------------------------------------------------------------------
// Markdown / JSON / 纯文本解析
// ---------------------------------------------------------------------------

function parseMarkdownContent(textValue, fileName) {
  const warnings = [];
  const raw = stripBom(str(textValue)).replace(/\r\n?/g, '\n');
  const result = {
    format: 'markdown', fileName, tables: [], paragraphs: [], text: '', warnings,
  };
  const lines = raw.split('\n');
  const paragraphs = [];
  let paraLines = [];
  const flushParagraph = () => {
    const paragraph = paraLines.join('\n').trim();
    if (paragraph) paragraphs.push(paragraph);
    paraLines = [];
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) {
      flushParagraph();
      i += 1;
      continue;
    }
    const separator = isMarkdownSeparator(trimmed);
    const nextIsSeparator = i + 1 < lines.length && isMarkdownSeparator(lines[i + 1]);
    const hasPipe = trimmed.includes('|');
    const startsTable = !separator && hasPipe
      && (trimmed.startsWith('|') || trimmed.endsWith('|') || nextIsSeparator);
    if (startsTable) {
      flushParagraph();
      const rawRows = [];
      while (i < lines.length) {
        const current = lines[i].trim();
        if (!current) break;
        if (isMarkdownSeparator(current)) {
          i += 1;
          continue;
        }
        if (!current.includes('|')) break;
        const looksRow = current.startsWith('|') || current.endsWith('|')
          || (i + 1 < lines.length && isMarkdownSeparator(lines[i + 1]));
        if (rawRows.length === 0 && !looksRow) break;
        rawRows.push(splitMarkdownRow(current));
        i += 1;
      }
      const table = buildTable(`表格${result.tables.length + 1}`, rawRows, warnings);
      if (table) result.tables.push(table);
      continue;
    }
    paraLines.push(trimmed);
    i += 1;
  }
  flushParagraph();
  result.paragraphs = paragraphs;
  result.text = paragraphs.join('\n\n');
  // 兜底：没有符合标准 Markdown 表格结构，但存在稳定的管道分隔行
  if (result.tables.length === 0) {
    const nonEmpty = lines.map(line => line.trim()).filter(Boolean);
    if (nonEmpty.length >= 2 && nonEmpty.some(line => line.includes('|'))) {
      const detected = detectDelimiter(nonEmpty.join('\n'));
      if (detected.score > 0 && detected.delimiter === '|' && detected.modeCols >= 2 && detected.rowCount >= 2) {
        const table = buildTable(baseNameOf(fileName) || '表格1', detected.rows, warnings);
        if (table) result.tables.push(table);
      }
    }
  }
  if (result.tables.length === 0 && result.paragraphs.length === 0) {
    warnings.push('内容为空，未解析到表格数据');
  }
  return result;
}

function jsonCell(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return str(value);
  }
}

function parseJsonContent(textValue, fileName) {
  const warnings = [];
  const raw = stripBom(str(textValue)).trim();
  const result = {
    format: 'json', fileName, tables: [], paragraphs: [], text: raw, warnings,
  };
  if (!raw) {
    warnings.push('内容为空，未解析到 JSON 数据');
    return result;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    warnings.push(`JSON 解析失败：${errorMessage(error)}`);
    return result;
  }
  const rootName = baseNameOf(fileName) || '数据';
  const tables = result.tables;
  let sawArray = false;
  const addFromArray = (value, name) => {
    if (!Array.isArray(value)) return false;
    sawArray = true;
    if (value.length === 0) return false;
    const allObjects = value.every(item => item && typeof item === 'object' && !Array.isArray(item));
    if (allObjects) {
      const headers = [];
      const seen = new Set();
      for (const item of value) {
        for (const key of Object.keys(item)) {
          if (!seen.has(key)) {
            seen.add(key);
            headers.push(key);
          }
        }
      }
      if (headers.length === 0) return false;
      const rows = value.map(item => headers.map(key => jsonCell(item[key])));
      const table = buildTable(name, [headers, ...rows], warnings);
      if (table) {
        tables.push(table);
        return true;
      }
      return false;
    }
    if (value.every(item => Array.isArray(item))) {
      const table = buildTable(name, value.map(row => row.map(jsonCell)), warnings);
      if (table) {
        tables.push(table);
        return true;
      }
      return false;
    }
    const rows = value.map(item => [jsonCell(item)]);
    const table = buildTable(name, [['值'], ...rows], warnings);
    if (table) {
      tables.push(table);
      return true;
    }
    return false;
  };

  if (Array.isArray(parsed)) {
    addFromArray(parsed, rootName);
  } else if (parsed && typeof parsed === 'object') {
    const collections = parsed.collections;
    if (collections && typeof collections === 'object' && !Array.isArray(collections)) {
      for (const [key, value] of Object.entries(collections)) {
        if (Array.isArray(value)) addFromArray(value, key || rootName);
        else if (value && typeof value === 'object' && Array.isArray(value.items)) addFromArray(value.items, key || rootName);
      }
    }
    if (tables.length === 0) {
      const visit = (node, path, depth) => {
        if (!node || typeof node !== 'object' || depth > 3) return;
        for (const [key, value] of Object.entries(node)) {
          if (Array.isArray(value)) addFromArray(value, key || path || rootName);
          else if (value && typeof value === 'object') visit(value, key || path, depth + 1);
        }
      };
      visit(parsed, '', 0);
    }
    if (tables.length === 0 && !sawArray) {
      const keys = Object.keys(parsed);
      if (keys.length > 0) {
        const row = keys.map(key => jsonCell(parsed[key]));
        const table = buildTable(rootName, [keys, row], warnings);
        if (table) tables.push(table);
      }
    }
  } else {
    warnings.push('JSON 内容不是对象或数组，无法生成表格');
  }
  if (tables.length === 0 && warnings.length === 0) {
    warnings.push(sawArray ? 'JSON 中的数组为空，未提取到表格数据' : '未能从 JSON 中提取到表格数据');
  }
  return result;
}

function parseCsvContent(textValue, fileName, format) {
  const warnings = [];
  const raw = stripBom(str(textValue));
  const trimmed = raw.trim();
  const result = {
    format, fileName, tables: [], paragraphs: [], text: trimmed, warnings,
  };
  if (!trimmed) {
    warnings.push('内容为空，未解析到表格数据');
    return result;
  }
  const detected = detectDelimiter(raw);
  let delimiter;
  if (format === 'tsv') {
    if (detected.delimiter === '\t') delimiter = '\t';
    else if (raw.includes('\t')) delimiter = '\t';
    else delimiter = detected.score > 0 ? detected.delimiter : '\t';
  } else {
    delimiter = detected.score > 0 ? detected.delimiter : ',';
  }
  const rawRows = parseDelimited(raw, delimiter, warnings);
  const tableName = baseNameOf(fileName) || '表格1';
  const table = buildTable(tableName, rawRows, warnings);
  if (table) result.tables.push(table);
  else warnings.push('未解析到有效的表格数据');
  return result;
}

function parseTextContent(textValue, fileName) {
  const warnings = [];
  const raw = stripBom(str(textValue)).replace(/\r\n?/g, '\n');
  const paragraphs = raw
    .split(/\n\s*\n/)
    .map(part => part.split('\n').map(line => line.trim()).join('\n').trim())
    .filter(Boolean);
  const result = {
    format: 'text', fileName, tables: [], paragraphs, text: paragraphs.join('\n\n'), warnings,
  };
  const lines = raw.split('\n').map(line => line.trim()).filter(Boolean);
  if (lines.length >= 2) {
    const detected = detectDelimiter(lines.join('\n'));
    if (detected.score > 0 && detected.modeCols >= 2 && detected.rowCount >= 2 && detected.consistency >= 0.6) {
      const table = buildTable(baseNameOf(fileName) || '文本表格', detected.rows, warnings);
      if (table) result.tables.push(table);
    }
  }
  if (result.tables.length === 0 && result.paragraphs.length === 0) {
    warnings.push('内容为空，未解析到文本数据');
  }
  return result;
}

// ---------------------------------------------------------------------------
// 二进制/编码工具
// ---------------------------------------------------------------------------

function toUint8Array(data) {
  if (data instanceof Uint8Array) return data;
  if (typeof ArrayBuffer !== 'undefined') {
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    if (typeof SharedArrayBuffer !== 'undefined' && data instanceof SharedArrayBuffer) return new Uint8Array(data);
  }
  if (typeof data === 'string') return new TextEncoder().encode(data);
  return new Uint8Array(0);
}

function bytesIncludesAscii(bytes, textValue) {
  const len = bytes.length;
  const target = textValue.length;
  if (target === 0) return true;
  if (target > len) return false;
  const first = textValue.charCodeAt(0);
  outer: for (let i = 0; i <= len - target; i++) {
    if (bytes[i] !== first) continue;
    for (let j = 1; j < target; j++) {
      if (bytes[i + j] !== textValue.charCodeAt(j)) continue outer;
    }
    return true;
  }
  return false;
}

function sniffZipKind(bytes) {
  if (bytesIncludesAscii(bytes, 'word/document.xml')) return 'docx';
  if (bytesIncludesAscii(bytes, 'xl/workbook.xml') || bytesIncludesAscii(bytes, 'xl/worksheets/')) return 'xlsx';
  return '';
}

function decodeTextSmart(bytes) {
  if (!bytes || bytes.length === 0) return { text: '', encoding: 'utf-8' };
  if (bytes.length >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) {
    return { text: new TextDecoder('utf-8').decode(bytes.subarray(3)), encoding: 'utf-8' };
  }
  if (bytes.length >= 2 && bytes[0] === 0xFF && bytes[1] === 0xFE) {
    return { text: new TextDecoder('utf-16le').decode(bytes.subarray(2)), encoding: 'utf-16le' };
  }
  if (bytes.length >= 2 && bytes[0] === 0xFE && bytes[1] === 0xFF) {
    try {
      return { text: new TextDecoder('utf-16be').decode(bytes.subarray(2)), encoding: 'utf-16be' };
    } catch {
      return { text: new TextDecoder('utf-8').decode(bytes), encoding: 'utf-8' };
    }
  }
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), encoding: 'utf-8' };
  } catch {
    try {
      return { text: new TextDecoder('gbk').decode(bytes), encoding: 'gbk' };
    } catch {
      return { text: new TextDecoder('utf-8').decode(bytes), encoding: 'utf-8' };
    }
  }
}

function isBinaryBytes(bytes) {
  if (!bytes || bytes.length === 0) return false;
  if (bytes.length >= 2) {
    if (bytes[0] === 0xFF && bytes[1] === 0xFE) return false;
    if (bytes[0] === 0xFE && bytes[1] === 0xFF) return false;
  }
  const limit = Math.min(bytes.length, 8192);
  let suspicious = 0;
  for (let i = 0; i < limit; i++) {
    const byte = bytes[i];
    if (byte === 0) return true;
    if (byte < 7 || (byte > 13 && byte < 32)) suspicious += 1;
  }
  return suspicious > Math.max(2, limit * 0.05);
}

function sniffTextFormat(textValue) {
  const textOnly = stripBom(str(textValue)).trim();
  if (!textOnly) return 'text';
  if (textOnly.startsWith('{') || textOnly.startsWith('[')) {
    try {
      JSON.parse(textOnly);
      return 'json';
    } catch {
      // 继续按其他格式嗅探
    }
  }
  if (looksLikeMarkdown(textOnly)) return 'markdown';
  const detected = detectDelimiter(textOnly);
  if (detected.score > 0 && detected.modeCols >= 2) {
    // 多行：列数一致当然算表格；即使个别行参差，只要每行都有分隔符也按表格处理
    // 单行：至少 3 列（2 个分隔符）才按表头行处理，避免把带逗号的句子误判为 CSV
    const multiRowTable = detected.rowCount >= 2
      && (detected.consistency >= 0.5 || detected.rows.every(row => row.length >= 2));
    const singleHeaderRow = detected.rowCount === 1 && detected.modeCols >= 3;
    if (multiRowTable || singleHeaderRow) {
      if (detected.delimiter === '\t') return 'tsv';
      return 'csv';
    }
  }
  return 'text';
}

const MIME_EXT_MAP = {
  'application/json': 'json',
  'text/csv': 'csv',
  'text/tab-separated-values': 'tsv',
  'text/markdown': 'markdown',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
};

function sniffBytesFromData(data) {
  if (typeof data === 'string') return new TextEncoder().encode(data);
  if (data && typeof data === 'object') {
    const isBlobLike = typeof data.arrayBuffer === 'function'
      && !(typeof ArrayBuffer !== 'undefined' && data instanceof ArrayBuffer)
      && !ArrayBuffer.isView(data);
    if (isBlobLike) return new Uint8Array(0);
  }
  return toUint8Array(data);
}

// 根据文件名/魔数/内容判断格式
export function detectFormat(fileName, data) {
  try {
    let name = '';
    let payload = data;
    if (typeof fileName === 'string') {
      name = fileName;
    } else if (fileName && typeof fileName === 'object') {
      if (typeof data === 'string') {
        name = data;
        payload = fileName;
      } else {
        name = typeof fileName.name === 'string' ? fileName.name : '';
        if (payload === undefined) payload = fileName;
      }
    } else if (typeof data === 'string') {
      name = data;
      payload = fileName;
    }
    let ext = getExtension(name);
    if (!ext && fileName && typeof fileName === 'object' && typeof fileName.type === 'string') {
      ext = MIME_EXT_MAP[fileName.type.toLowerCase()] || '';
    }
    const bytes = sniffBytesFromData(payload);
    if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4B) {
      const zipKind = sniffZipKind(bytes);
      if (zipKind) return zipKind;
      if (ext === 'xlsx' || ext === 'xlsm') return 'xlsx';
      if (ext === 'docx') return 'docx';
    }
    if (ext === 'xlsx' || ext === 'xlsm') return 'xlsx';
    if (ext === 'docx') return 'docx';
    if (ext === 'csv') return 'csv';
    if (ext === 'tsv' || ext === 'tab') return 'tsv';
    if (ext === 'md' || ext === 'markdown') return 'markdown';
    if (ext === 'json') return 'json';
    let textValue = '';
    if (typeof payload === 'string') textValue = payload;
    else if (payload && typeof payload === 'object' && typeof payload.arrayBuffer === 'function'
      && !(typeof ArrayBuffer !== 'undefined' && payload instanceof ArrayBuffer) && !ArrayBuffer.isView(payload)) {
      textValue = '';
    } else if (bytes.length > 0 && !isBinaryBytes(bytes)) {
      textValue = decodeTextSmart(bytes).text;
    }
    return sniffTextFormat(textValue);
  } catch {
    return 'text';
  }
}

// ---------------------------------------------------------------------------
// ZIP 读取与解压（Web 标准 DecompressionStream）
// ---------------------------------------------------------------------------

async function inflateRaw(bytes) {
  if (typeof DecompressionStream === 'undefined' || typeof Response === 'undefined' || typeof Blob === 'undefined') {
    throw new Error('当前环境不支持 DecompressionStream，无法解压 ZIP 文件');
  }
  try {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch (error) {
    throw new Error(`ZIP 解压失败：${errorMessage(error)}`);
  }
}

function readZipEntries(bytes) {
  if (!bytes || bytes.length < 22) throw new Error('不是有效的 ZIP 文件');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const minEocd = Math.max(0, bytes.length - 65557);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= minEocd; i--) {
    if (bytes[i] === 0x50 && bytes[i + 1] === 0x4B && bytes[i + 2] === 0x05 && bytes[i + 3] === 0x06) {
      const commentLen = view.getUint16(i + 20, true);
      if (i + 22 + commentLen <= bytes.length) {
        eocd = i;
        break;
      }
    }
  }
  if (eocd < 0) throw new Error('未找到 ZIP 中央目录结束记录');
  const totalEntries = view.getUint16(eocd + 10, true);
  const cdSize = view.getUint32(eocd + 12, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  if (totalEntries === 0xFFFF || cdOffset === 0xFFFFFFFF || cdSize === 0xFFFFFFFF) {
    throw new Error('暂不支持 ZIP64 格式');
  }
  if (cdOffset + cdSize > bytes.length) throw new Error('ZIP 中央目录损坏');
  const entries = new Map();
  let pointer = cdOffset;
  for (let index = 0; index < totalEntries; index++) {
    if (pointer + 46 > bytes.length) throw new Error('ZIP 中央目录损坏');
    if (view.getUint32(pointer, true) !== 0x02014b50) throw new Error('ZIP 中央目录条目损坏');
    const method = view.getUint16(pointer + 10, true);
    const compressedSize = view.getUint32(pointer + 20, true);
    const uncompressedSize = view.getUint32(pointer + 24, true);
    const nameLen = view.getUint16(pointer + 28, true);
    const extraLen = view.getUint16(pointer + 30, true);
    const commentLen = view.getUint16(pointer + 32, true);
    const localOffset = view.getUint32(pointer + 42, true);
    const nameBytes = bytes.subarray(pointer + 46, pointer + 46 + nameLen);
    const name = new TextDecoder('utf-8').decode(nameBytes).replace(/\\/g, '/');
    entries.set(name, {
      name, method, compressedSize, uncompressedSize, localOffset,
    });
    pointer += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function getZipEntry(entries, path) {
  if (entries.has(path)) return entries.get(path);
  const lower = str(path).toLowerCase();
  for (const entry of entries.values()) {
    if (entry.name.toLowerCase() === lower) return entry;
  }
  return null;
}

async function readZipEntryData(bytes, entry) {
  if (!entry) throw new Error('ZIP 条目不存在');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const offset = entry.localOffset;
  if (offset + 30 > bytes.length || view.getUint32(offset, true) !== 0x04034B50) {
    throw new Error(`ZIP 本地文件头损坏：${entry.name}`);
  }
  const nameLen = view.getUint16(offset + 26, true);
  const extraLen = view.getUint16(offset + 28, true);
  const start = offset + 30 + nameLen + extraLen;
  const end = start + entry.compressedSize;
  if (end > bytes.length) throw new Error(`ZIP 条目数据越界：${entry.name}`);
  const raw = bytes.subarray(start, end);
  if (entry.method === 0) return raw.slice();
  if (entry.method === 8) return inflateRaw(raw);
  throw new Error(`不支持的 ZIP 压缩方式（${entry.method}）：${entry.name}`);
}

// ---------------------------------------------------------------------------
// XML 工具（仅正则/字符串扫描，处理可选命名空间前缀）
// ---------------------------------------------------------------------------

function decodeXmlEntities(textValue) {
  const named = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00A0',
  };
  return str(textValue).replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (match, entity) => {
    if (entity[0] === '#') {
      const isHex = entity[1] === 'x' || entity[1] === 'X';
      const code = isHex ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
      if (Number.isFinite(code) && code > 0 && code <= 0x10FFFF) {
        try {
          return String.fromCodePoint(code);
        } catch {
          return match;
        }
      }
      return match;
    }
    const lower = entity.toLowerCase();
    return Object.prototype.hasOwnProperty.call(named, lower) ? named[lower] : match;
  });
}

function parseXmlAttrs(textValue) {
  const attrs = {};
  const re = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match;
  while ((match = re.exec(str(textValue)))) {
    attrs[match[1]] = match[2] !== undefined ? match[2] : match[3];
  }
  return attrs;
}

function xmlTagText(fragment, tagName) {
  const re = new RegExp(`<(?:\\w+:)?${tagName}\\b[^>]*>([\\s\\S]*?)<\\/(?:\\w+:)?${tagName}>`);
  const match = re.exec(str(fragment));
  return match ? decodeXmlEntities(match[1]) : '';
}

function xmlTextRuns(fragment) {
  const runs = [];
  const re = /<(?:\w+:)?t\b[^>]*>([\s\S]*?)<\/(?:\w+:)?t>/g;
  let match;
  const source = str(fragment);
  while ((match = re.exec(source))) runs.push(decodeXmlEntities(match[1]));
  return runs.join('');
}

// ---------------------------------------------------------------------------
// XLSX 解析
// ---------------------------------------------------------------------------

function parseSharedStrings(xml) {
  const strings = [];
  if (!xml) return strings;
  const re = /<(?:\w+:)?si\b[^>]*>([\s\S]*?)<\/(?:\w+:)?si>/g;
  let match;
  while ((match = re.exec(xml))) {
    const body = match[1].replace(/<(?:\w+:)?rPh\b[^>]*>[\s\S]*?<\/(?:\w+:)?rPh>/g, '');
    strings.push(xmlTextRuns(body));
  }
  return strings;
}

function parseWorkbookSheets(xml) {
  const sheets = [];
  if (!xml) return sheets;
  const re = /<(?:\w+:)?sheet\b([^>]*?)\/?>/g;
  let match;
  while ((match = re.exec(xml))) {
    const attrs = parseXmlAttrs(match[1]);
    if (attrs.name === undefined) continue;
    sheets.push({
      name: decodeXmlEntities(attrs.name),
      relId: attrs['r:id'] || attrs.id || '',
    });
  }
  return sheets;
}

function parseWorkbookRels(xml) {
  const rels = {};
  if (!xml) return rels;
  const re = /<(?:\w+:)?Relationship\b([^>]*?)\/?>/g;
  let match;
  while ((match = re.exec(xml))) {
    const attrs = parseXmlAttrs(match[1]);
    if (attrs.Id && attrs.Target) rels[attrs.Id] = attrs.Target;
  }
  return rels;
}

function resolveWorkbookTarget(target) {
  let textValue = str(target).replace(/\\/g, '/').replace(/^\/+/, '');
  if (!textValue) return '';
  if (!textValue.startsWith('xl/')) textValue = `xl/${textValue}`;
  const parts = [];
  for (const part of textValue.split('/')) {
    if (part === '..') parts.pop();
    else if (part !== '.' && part !== '') parts.push(part);
  }
  return parts.join('/');
}

function columnLettersToIndex(letters) {
  let n = 0;
  const source = str(letters).toUpperCase();
  for (let i = 0; i < source.length; i++) {
    const code = source.charCodeAt(i) - 64;
    if (code < 1 || code > 26) return -1;
    n = n * 26 + code;
  }
  return n - 1;
}

function parseCellRef(ref) {
  const match = /^([A-Za-z]+)(\d+)$/.exec(str(ref).trim());
  if (!match) return null;
  const col = columnLettersToIndex(match[1]);
  const row = parseInt(match[2], 10);
  if (col < 0 || !Number.isFinite(row) || row < 1) return null;
  return { col, row };
}

function parseWorksheetRows(xml, sharedStrings, warnings) {
  const rowMap = new Map();
  if (!xml) return [];
  const rowRe = /<(?:\w+:)?row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?row>)/g;
  let rowMatch;
  let nextRow = 1;
  let sharedIndexWarned = false;
  while ((rowMatch = rowRe.exec(xml))) {
    const rowAttrs = parseXmlAttrs(rowMatch[1] || '');
    const parsedRow = parseInt(rowAttrs.r, 10);
    const hasRowNumber = Number.isFinite(parsedRow) && parsedRow > 0;
    const rowNum = hasRowNumber ? parsedRow : nextRow;
    nextRow = rowNum + 1;
    const body = rowMatch[2] || '';
    if (!body) continue;
    const cellRe = /<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g;
    let cellMatch;
    let nextCol = 0;
    while ((cellMatch = cellRe.exec(body))) {
      const attrs = parseXmlAttrs(cellMatch[1] || '');
      const cellBody = cellMatch[2] || '';
      let col = nextCol;
      let targetRow = rowNum;
      const ref = parseCellRef(attrs.r);
      if (ref) {
        col = ref.col;
        if (!hasRowNumber) targetRow = ref.row;
      }
      nextCol = col + 1;
      const type = attrs.t || '';
      let value = '';
      if (type === 's') {
        const rawIndex = xmlTagText(cellBody, 'v').trim();
        if (rawIndex) {
          const sharedIndex = parseInt(rawIndex, 10);
          if (Number.isFinite(sharedIndex) && sharedIndex >= 0 && sharedIndex < sharedStrings.length) {
            value = sharedStrings[sharedIndex];
          } else if (!sharedIndexWarned) {
            sharedIndexWarned = true;
            warnings.push(`共享字符串索引越界：${rawIndex}`);
          }
        }
      } else if (type === 'inlineStr') {
        const cleaned = cellBody.replace(/<(?:\w+:)?rPh\b[^>]*>[\s\S]*?<\/(?:\w+:)?rPh>/g, '');
        value = xmlTextRuns(cleaned);
        if (!value) value = xmlTagText(cleaned, 'v');
      } else {
        value = xmlTagText(cellBody, 'v');
      }
      // 跳过空单元格（包括仅有样式没有内容的单元格），避免产生幽灵列
      if (value !== '') {
        let cells = rowMap.get(targetRow);
        if (!cells) {
          cells = new Map();
          rowMap.set(targetRow, cells);
        }
        cells.set(col, value);
      }
    }
  }
  if (rowMap.size === 0) return [];
  const rowNums = Array.from(rowMap.keys()).sort((a, b) => a - b);
  let maxCol = 0;
  for (const cells of rowMap.values()) {
    for (const col of cells.keys()) {
      if (col + 1 > maxCol) maxCol = col + 1;
    }
  }
  if (maxCol === 0) return [];
  const rows = [];
  for (const rowNum of rowNums) {
    const cells = rowMap.get(rowNum);
    const row = new Array(maxCol).fill('');
    for (const [col, value] of cells) {
      if (col >= 0 && col < maxCol) row[col] = value;
    }
    rows.push(row);
  }
  return rows;
}

function workbookHasDateFormat(stylesXml) {
  if (!stylesXml) return false;
  const cellXfs = /<(?:\w+:)?cellXfs\b[\s\S]*?<\/(?:\w+:)?cellXfs>/.exec(stylesXml);
  if (cellXfs && /numFmtId="(?:1[4-9]|2[0-2]|4[5-7])"/.test(cellXfs[0])) return true;
  const numFmts = stylesXml.match(/<(?:\w+:)?numFmt\b[^>]*>/g) || [];
  for (const tag of numFmts) {
    const attrs = parseXmlAttrs(tag);
    const code = str(attrs.formatCode).toLowerCase().replace(/"[^"]*"/g, '').replace(/\[[^\]]*\]/g, '');
    if (code && code !== 'general' && /[ymdhs]/.test(code)) return true;
  }
  return false;
}

async function parseXlsxBytes(bytes, fileName) {
  const warnings = [];
  const result = {
    format: 'xlsx', fileName, tables: [], paragraphs: [], text: '', warnings,
  };
  let entries;
  try {
    entries = readZipEntries(bytes);
  } catch (error) {
    warnings.push(`Excel 文件解析失败：${errorMessage(error)}`);
    return result;
  }
  const decodeXml = data => new TextDecoder('utf-8').decode(data).replace(/^\uFEFF/, '');
  const readPart = async (path) => {
    const entry = getZipEntry(entries, path);
    if (!entry) return '';
    const data = await readZipEntryData(bytes, entry);
    return decodeXml(data);
  };
  const safeReadPart = async (path, label) => {
    try {
      return await readPart(path);
    } catch (error) {
      warnings.push(`读取 ${label} 失败：${errorMessage(error)}`);
      return '';
    }
  };
  const workbookXml = await safeReadPart('xl/workbook.xml', '工作簿定义');
  const relsXml = await safeReadPart('xl/_rels/workbook.xml.rels', '工作簿关系');
  const sharedXml = await safeReadPart('xl/sharedStrings.xml', '共享字符串');
  const stylesXml = await safeReadPart('xl/styles.xml', '样式表');
  const sharedStrings = parseSharedStrings(sharedXml);
  const rels = parseWorkbookRels(relsXml);
  const sheetDefs = parseWorkbookSheets(workbookXml);
  if (workbookHasDateFormat(stylesXml)) {
    warnings.push('工作簿包含日期样式，Excel 日期序列号会按原始数字保留，请核对日期列');
  }
  const sheetList = [];
  for (let index = 0; index < sheetDefs.length; index++) {
    const def = sheetDefs[index];
    const target = resolveWorkbookTarget(rels[def.relId] || '');
    let entry = target ? getZipEntry(entries, target) : null;
    if (!entry) entry = getZipEntry(entries, `xl/worksheets/sheet${index + 1}.xml`);
    if (entry) {
      sheetList.push({ name: def.name || `Sheet${index + 1}`, entry });
    } else {
      warnings.push(`未找到工作表「${def.name || index + 1}」的数据文件`);
    }
  }
  if (sheetList.length === 0) {
    const worksheetEntries = Array.from(entries.values())
      .filter(entry => /^xl\/worksheets\/[^/]+\.xml$/i.test(entry.name))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    worksheetEntries.forEach((entry, index) => {
      const def = sheetDefs[index];
      sheetList.push({ name: def?.name || `Sheet${index + 1}`, entry });
    });
  }
  if (sheetList.length === 0) {
    warnings.push('工作簿中未找到任何工作表数据');
    return result;
  }
  for (const sheet of sheetList) {
    try {
      const xml = decodeXml(await readZipEntryData(bytes, sheet.entry));
      const rawRows = parseWorksheetRows(xml, sharedStrings, warnings);
      const table = buildTable(sheet.name, rawRows, warnings, { skipRaggedWarning: true });
      if (table) result.tables.push(table);
    } catch (error) {
      warnings.push(`解析工作表「${sheet.name}」失败：${errorMessage(error)}`);
    }
  }
  if (result.tables.length > 0) {
    result.text = result.tables
      .map(table => [table.headers.join(' '), ...table.rows.map(row => row.join(' '))].join('\n'))
      .join('\n');
  } else if (warnings.length === 0) {
    warnings.push('未从工作簿中解析到表格数据');
  }
  return result;
}

// ---------------------------------------------------------------------------
// DOCX 解析
// ---------------------------------------------------------------------------

function extractWordParagraphText(body) {
  const prepared = str(body)
    .replace(/<(?:\w+:)?tab\b[^>]*\/>/g, '\t')
    .replace(/<(?:\w+:)?(?:br|cr)\b[^>]*\/>/g, '\n');
  return xmlTextRuns(prepared);
}

function extractWordParagraphs(xml) {
  const paragraphs = [];
  const re = /<(?:\w+:)?p\b[^>]*>([\s\S]*?)<\/(?:\w+:)?p>/g;
  let match;
  const source = str(xml);
  while ((match = re.exec(source))) {
    const textValue = extractWordParagraphText(match[1]).replace(/[ \t]+\n/g, '\n').trim();
    if (textValue) paragraphs.push(textValue);
  }
  return paragraphs;
}

function extractWordTableRows(tableXml) {
  const rows = [];
  const rowRe = /<(?:\w+:)?tr\b[^>]*>([\s\S]*?)<\/(?:\w+:)?tr>/g;
  let rowMatch;
  while ((rowMatch = rowRe.exec(tableXml))) {
    const cells = [];
    const cellRe = /<(?:\w+:)?tc\b[^>]*>([\s\S]*?)<\/(?:\w+:)?tc>/g;
    let cellMatch;
    const rowBody = rowMatch[1];
    while ((cellMatch = cellRe.exec(rowBody))) {
      const parts = extractWordParagraphs(cellMatch[1]);
      cells.push(parts.join('\n'));
    }
    rows.push(cells);
  }
  return rows;
}

async function parseDocxBytes(bytes, fileName) {
  const warnings = [];
  const result = {
    format: 'docx', fileName, tables: [], paragraphs: [], text: '', warnings,
  };
  let entries;
  try {
    entries = readZipEntries(bytes);
  } catch (error) {
    warnings.push(`Word 文档解析失败：${errorMessage(error)}`);
    return result;
  }
  const documentEntry = getZipEntry(entries, 'word/document.xml');
  if (!documentEntry) {
    warnings.push('Word 文档中缺少 word/document.xml，无法解析内容');
    return result;
  }
  let xml;
  try {
    const data = await readZipEntryData(bytes, documentEntry);
    xml = new TextDecoder('utf-8').decode(data).replace(/^\uFEFF/, '');
  } catch (error) {
    warnings.push(`Word 文档内容解压失败：${errorMessage(error)}`);
    return result;
  }
  const tableRanges = [];
  const tableRe = /<(?:\w+:)?tbl\b[^>]*>[\s\S]*?<\/(?:\w+:)?tbl>/g;
  let tableMatch;
  while ((tableMatch = tableRe.exec(xml))) {
    tableRanges.push({ start: tableMatch.index, end: tableMatch.index + tableMatch[0].length, xml: tableMatch[0] });
  }
  for (const range of tableRanges) {
    const rawRows = extractWordTableRows(range.xml);
    const table = buildTable(`表格${result.tables.length + 1}`, rawRows, warnings);
    if (table) result.tables.push(table);
  }
  let masked = '';
  let cursor = 0;
  for (const range of tableRanges) {
    masked += xml.slice(cursor, range.start);
    masked += ' ';
    cursor = range.end;
  }
  masked += xml.slice(cursor);
  const paragraphs = extractWordParagraphs(masked);
  result.paragraphs = paragraphs;
  result.text = paragraphs.join('\n');
  if (result.tables.length === 0 && paragraphs.length === 0) {
    warnings.push('Word 文档内容为空，未解析到表格或段落');
  } else if (result.tables.length === 0) {
    warnings.push('文档中未检测到表格，仅提取到段落文本，可使用「文本导入」或直接粘贴内容');
  }
  return result;
}

// ---------------------------------------------------------------------------
// 文件 / 文本解析入口
// ---------------------------------------------------------------------------

function emptyParseResult(format, fileName, warnings = []) {
  const safeFormat = IMPORT_FORMATS.includes(format) ? format : 'text';
  return {
    format: safeFormat, fileName: str(fileName), tables: [], paragraphs: [], text: '', warnings,
  };
}

function parseTextByFormat(textValue, fileName, format) {
  if (format === 'json') return parseJsonContent(textValue, fileName);
  if (format === 'markdown') return parseMarkdownContent(textValue, fileName);
  if (format === 'csv' || format === 'tsv') return parseCsvContent(textValue, fileName, format);
  return parseTextContent(textValue, fileName);
}

// 解析文件（异步；兼容 (fileName, data) 与 (data, fileName) 及 File/Blob）
export async function parseFile(fileName, data) {
  let name = '';
  let payload = data;
  if (typeof fileName === 'string') {
    name = fileName;
  } else if (fileName && typeof fileName === 'object') {
    if (typeof data === 'string') {
      name = data;
      payload = fileName;
    } else {
      name = typeof fileName.name === 'string' ? fileName.name : '';
      if (payload === undefined) payload = fileName;
    }
  } else if (typeof data === 'string') {
    name = data;
    payload = fileName;
  }
  try {
    if (payload && typeof payload === 'object' && typeof payload.arrayBuffer === 'function'
      && !(typeof ArrayBuffer !== 'undefined' && payload instanceof ArrayBuffer) && !ArrayBuffer.isView(payload)) {
      payload = await payload.arrayBuffer();
    }
    if (typeof payload === 'string') {
      const format = detectFormat(name, payload);
      if (format === 'xlsx') return await parseXlsxBytes(new TextEncoder().encode(payload), name);
      if (format === 'docx') return await parseDocxBytes(new TextEncoder().encode(payload), name);
      return parseTextByFormat(payload, name, format);
    }
    const bytes = toUint8Array(payload);
    const format = detectFormat(name, bytes);
    if (format === 'xlsx') return await parseXlsxBytes(bytes, name);
    if (format === 'docx') return await parseDocxBytes(bytes, name);
    if (bytes.length === 0) {
      const emptyText = parseTextByFormat('', name, format);
      return emptyText;
    }
    if (isBinaryBytes(bytes)) {
      return emptyParseResult(format, name, [`文件「${name || '未命名'}」包含二进制内容，暂不支持解析`]);
    }
    const decoded = decodeTextSmart(bytes);
    return parseTextByFormat(decoded.text, name, format);
  } catch (error) {
    return emptyParseResult(detectFormatSafe(name, payload), name, [`文件解析失败：${errorMessage(error)}`]);
  }
}

function detectFormatSafe(name, payload) {
  try {
    return detectFormat(name, payload);
  } catch {
    return 'text';
  }
}

// 兼容主控/导入向导可能使用的别名
export const parseTableFile = parseFile;
export const parseImportFile = parseFile;
export const parseTable = parseFile;

// 解析粘贴的文本（自动识别 markdown/csv/tsv/json/text）
export async function parseTableText(textValue, fileName = '') {
  const content = typeof textValue === 'string' ? textValue : str(textValue);
  const name = typeof fileName === 'string' ? fileName : '';
  try {
    let format = detectFormat(name, content);
    if (format === 'xlsx' || format === 'docx') format = detectFormat('', content);
    return parseTextByFormat(content, name, format);
  } catch (error) {
    return {
      format: 'text', fileName: name, tables: [], paragraphs: [], text: '', warnings: [`文本解析失败：${errorMessage(error)}`],
    };
  }
}

// ---------------------------------------------------------------------------
// 字段别名匹配与列映射建议
// ---------------------------------------------------------------------------

function diceCoefficient(a, b) {
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const grams = new Map();
  for (let i = 0; i < a.length - 1; i++) {
    const gram = a.slice(i, i + 2);
    grams.set(gram, (grams.get(gram) || 0) + 1);
  }
  let overlap = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const gram = b.slice(i, i + 2);
    const count = grams.get(gram) || 0;
    if (count > 0) {
      overlap += 1;
      grams.set(gram, count - 1);
    }
  }
  return (2 * overlap) / ((a.length - 1) + (b.length - 1));
}

function normalizeAliasList(field) {
  const raw = [field.key, field.label, ...(Array.isArray(field.aliases) ? field.aliases : [])];
  const set = new Set();
  for (const item of raw) {
    const norm = normalizeHeaderName(item);
    if (norm) set.add(norm);
  }
  return Array.from(set);
}

function headerAliasScore(headerNorm, aliases) {
  if (!headerNorm) return 0;
  let best = 0;
  for (const alias of aliases) {
    if (!alias) continue;
    if (alias === headerNorm) {
      const score = 100 + alias.length;
      if (score > best) best = score;
      continue;
    }
    if (alias.length >= 2 && headerNorm.includes(alias)) {
      const ratio = alias.length / headerNorm.length;
      const score = 50 + alias.length * 3 + Math.min(15, ratio * 10);
      if (score > best) best = score;
      continue;
    }
    if (headerNorm.length >= 2 && alias.includes(headerNorm)) {
      const score = 35 + headerNorm.length * 3;
      if (score > best) best = score;
      continue;
    }
    if (alias.length >= 2 && headerNorm.length >= 2) {
      const dice = diceCoefficient(headerNorm, alias);
      if (dice >= 0.62) {
        const score = 15 + dice * 20;
        if (score > best) best = score;
      }
    }
  }
  return best;
}

export function suggestColumnMapping(targetKey, headers) {
  const list = Array.isArray(headers) ? headers : [];
  const mapping = list.map(() => '');
  try {
    const target = IMPORT_TARGETS[targetKey];
    if (!target) return mapping;
    const fieldInfos = target.fields.map((field, order) => ({
      field, order, aliases: normalizeAliasList(field),
    }));
    const candidates = [];
    list.forEach((header, colIndex) => {
      const headerNorm = normalizeHeaderName(header);
      if (!headerNorm) return;
      for (const info of fieldInfos) {
        let score = headerAliasScore(headerNorm, info.aliases);
        if (score <= 0) continue;
        if (info.field.required) score += 2;
        candidates.push({
          colIndex, fieldKey: info.field.key, score, order: info.order,
        });
      }
    });
    candidates.sort((a, b) => b.score - a.score || a.colIndex - b.colIndex || a.order - b.order);
    const usedCols = new Set();
    const usedFields = new Set();
    for (const candidate of candidates) {
      if (usedCols.has(candidate.colIndex) || usedFields.has(candidate.fieldKey)) continue;
      usedCols.add(candidate.colIndex);
      usedFields.add(candidate.fieldKey);
      mapping[candidate.colIndex] = candidate.fieldKey;
    }
  } catch {
    // 永不抛异常
  }
  return mapping;
}

// ---------------------------------------------------------------------------
// 导入目标自动识别
// ---------------------------------------------------------------------------

const TARGET_KEYWORDS = {
  tasks: [['任务', 5], ['待办', 3], ['事项', 2], ['负责人', 2], ['截止', 2], ['优先级', 3], ['验收', 2], ['完成度', 2]],
  vehicles: [['车辆', 5], ['车号', 2], ['车型', 3], ['英雄', 2], ['步兵', 2], ['哨兵', 2], ['机械', 2], ['电控', 2], ['算法', 2], ['硬件', 2], ['联调', 2], ['装配', 2]],
  members: [['队员', 4], ['成员', 3], ['学号', 4], ['姓名', 2], ['组别', 2], ['技能', 2], ['在队', 2], ['角色', 2], ['联系方式', 1]],
  budgets: [['预算分类', 5], ['预算科目', 4], ['预算类别', 4], ['经费', 2], ['额度', 2], ['科目', 2]],
  transactions: [['流水', 5], ['收支', 4], ['支出', 2], ['收入', 2], ['经办人', 3], ['经手人', 3], ['交易', 2], ['记账', 2], ['摘要', 1]],
  reimbursements: [['报销', 5], ['报销单', 4], ['发票', 3], ['申请人', 2], ['打款', 2], ['审核', 1]],
  projects: [['额外项目', 6], ['项目', 3], ['已花费', 3], ['花费', 2], ['项目负责人', 3], ['进度', 1]],
  manufacturers: [['加工商', 5], ['供应商', 3], ['厂家', 3], ['加工厂', 3], ['工艺', 3], ['准时率', 3], ['评分', 2], ['交期', 2], ['收藏', 1]],
  sponsors: [['赞助', 6], ['赞助商', 4], ['权益', 3], ['到账', 2], ['签约', 2], ['回款', 2]],
  standardParts: [['标准件', 6], ['零件', 2], ['规格', 2], ['单价', 2], ['数量', 1], ['购买', 1], ['链接', 1]],
  machinedParts: [['加工件', 6], ['加工', 2], ['cnc', 3], ['机加工', 4], ['车削', 2], ['铣削', 2], ['规格', 2], ['单价', 2], ['数量', 1], ['链接', 1]],
};

function keywordPresent(word, corpus) {
  if (!corpus) return false;
  if (word === '加工') return /加工(?!商|厂|件)/.test(corpus);
  return corpus.includes(word);
}

export function detectTarget(parsed, options = {}) {
  const targetKeys = Object.keys(IMPORT_TARGETS);
  const candidates = [];
  try {
    const data = parsed && typeof parsed === 'object' ? parsed : {};
    const tables = Array.isArray(data.tables) ? data.tables : [];
    const headers = [];
    for (const table of tables) {
      if (table && Array.isArray(table.headers)) {
        for (const header of table.headers) {
          if (str(header).trim()) headers.push(str(header));
        }
      }
    }
    const paragraphs = Array.isArray(data.paragraphs) ? data.paragraphs.map(str) : [];
    const textParts = [...paragraphs, str(data.text)];
    const fileName = str(data.fileName);
    const base = baseNameOf(fileName);
    const compact = value => str(value).normalize('NFKC').toLowerCase().replace(/[\s\u3000]+/g, '');
    const headerCorpus = compact(headers.join(' | '));
    const textCorpus = compact(textParts.join('\n'));
    const fileCorpus = compact(base);
    const headerNorms = headers.map(header => normalizeHeaderName(header)).filter(Boolean);
    const opts = options && typeof options === 'object' ? options : {};
    const preferred = opts.preferredTarget || opts.target || opts.hint || '';
    for (const key of targetKeys) {
      const target = IMPORT_TARGETS[key];
      let score = 0;
      const matchedFields = [];
      const matchedKeywords = [];
      for (const field of target.fields) {
        const aliases = normalizeAliasList(field);
        let best = 0;
        for (const headerNorm of headerNorms) {
          const current = headerAliasScore(headerNorm, aliases);
          if (current > best) best = current;
        }
        if (best > 0) {
          score += field.required ? 3 : 1;
          matchedFields.push(field.label);
        }
      }
      const keywords = TARGET_KEYWORDS[key] || [];
      for (const [word, weight] of keywords) {
        const inHeader = keywordPresent(word, headerCorpus);
        const inText = keywordPresent(word, textCorpus);
        const inFile = keywordPresent(word, fileCorpus);
        let hit = 0;
        if (inHeader) hit = weight;
        else if (inText) hit = weight * 0.6;
        else if (inFile) hit = weight * 0.8;
        if (hit > 0) {
          score += hit;
          matchedKeywords.push(word);
        }
      }
      if (preferred && preferred === key) score += 2;
      candidates.push({
        target: key, score: Math.round(score * 100) / 100, matchedFields, matchedKeywords,
      });
    }
  } catch {
    // 下面统一兜底
  }
  if (candidates.length === 0) {
    for (const key of targetKeys) candidates.push({ target: key, score: 0, matchedFields: [], matchedKeywords: [] });
  }
  candidates.sort((a, b) => b.score - a.score || targetKeys.indexOf(a.target) - targetKeys.indexOf(b.target));
  const top = candidates[0];
  const second = candidates[1] || { score: 0 };
  const shaped = candidates.map(item => ({ target: item.target, score: item.score }));
  if (!top || top.score <= 0) {
    return {
      target: 'tasks',
      confidence: 0,
      candidates: shaped,
      reason: '未找到明显匹配的表头或关键词，默认选择「任务」',
    };
  }
  const separation = (top.score - (second.score || 0)) / Math.max(top.score, 1e-9);
  const confidence = Math.round(Math.min(1, Math.max(0, 0.65 * Math.min(1, top.score / 16) + 0.35 * separation)) * 100) / 100;
  const reasonParts = [];
  if (top.matchedFields.length) reasonParts.push(`匹配字段：${top.matchedFields.slice(0, 5).join('、')}`);
  if (top.matchedKeywords.length) reasonParts.push(`关键词：${top.matchedKeywords.slice(0, 5).join('、')}`);
  const label = IMPORT_TARGETS[top.target]?.label || top.target;
  const reason = reasonParts.length
    ? `根据${reasonParts.join('；')}识别为「${label}」`
    : `最接近「${label}」`;
  return {
    target: top.target,
    confidence,
    candidates: shaped,
    reason,
  };
}

// ---------------------------------------------------------------------------
// 值解析（数字 / 日期 / 枚举 / 布尔）
// ---------------------------------------------------------------------------

function parseNumberValue(raw) {
  let textValue = str(raw).normalize('NFKC').trim();
  if (!textValue) return { ok: false, value: 0 };
  textValue = textValue.replace(/[¥￥$€£]/g, '');
  textValue = textValue.replace(/人民币|rmb|cny/gi, '');
  textValue = textValue.replace(/[元圆块]/g, '');
  textValue = textValue.replace(/[%,，\s\u3000]/g, '');
  let multiplier = 1;
  if (textValue.endsWith('万')) {
    multiplier = 10000;
    textValue = textValue.slice(0, -1);
  } else if (textValue.endsWith('亿')) {
    multiplier = 100000000;
    textValue = textValue.slice(0, -1);
  }
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(textValue)) {
    return { ok: false, value: 0 };
  }
  const number = Number(textValue) * multiplier;
  if (!Number.isFinite(number)) return { ok: false, value: 0 };
  return { ok: true, value: number };
}

function clampRange(value, field) {
  let next = value;
  let clamped = false;
  if (typeof field.min === 'number' && next < field.min) {
    next = field.min;
    clamped = true;
  }
  if (typeof field.max === 'number' && next > field.max) {
    next = field.max;
    clamped = true;
  }
  return { value: next, clamped };
}

function formatNumberForMessage(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return str(value);
  return Number.isInteger(value) ? String(value) : String(Math.round(value * 100) / 100);
}

function parseDateValue(raw) {
  let textValue = str(raw).normalize('NFKC').trim();
  if (!textValue) return '';
  // 去掉时间部分（如 2026-12-20 10:00:00 / 2026-12-20T08:00:00Z）
  textValue = textValue.replace(/[T\s]+\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?\s*$/i, '').trim();
  textValue = textValue
    .replace(/年|月/g, '-')
    .replace(/日/g, '')
    .replace(/[./]/g, '-');
  let year;
  let month;
  let day;
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(textValue);
  if (match) {
    year = Number(match[1]);
    month = Number(match[2]);
    day = Number(match[3]);
  } else if ((match = /^(\d{4})(\d{2})(\d{2})$/.exec(textValue))) {
    year = Number(match[1]);
    month = Number(match[2]);
    day = Number(match[3]);
  } else if ((match = /^(\d{1,2})-(\d{1,2})-(\d{4})$/.exec(textValue))) {
    const first = Number(match[1]);
    const second = Number(match[2]);
    year = Number(match[3]);
    if (first > 12 && second <= 12) {
      day = first;
      month = second;
    } else {
      month = first;
      day = second;
    }
  } else {
    return '';
  }
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return '';
  if (year < 1900 || year > 2999 || month < 1 || month > 12 || day < 1) return '';
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day > daysInMonth) return '';
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function parseBoolValue(raw) {
  if (typeof raw === 'boolean') return { ok: true, value: raw };
  if (typeof raw === 'number') {
    if (raw === 1) return { ok: true, value: true };
    if (raw === 0) return { ok: true, value: false };
    return { ok: false, value: false };
  }
  const textValue = str(raw).normalize('NFKC').trim().replace(/[\u200B-\u200D\uFEFF]/g, '').toLowerCase();
  if (BOOL_TRUE.has(textValue)) return { ok: true, value: true };
  if (BOOL_FALSE.has(textValue)) return { ok: true, value: false };
  if (/^[+-]?1(?:\.0+)?$/.test(textValue)) return { ok: true, value: true };
  if (/^[+-]?0(?:\.0+)?$/.test(textValue)) return { ok: true, value: false };
  return { ok: false, value: false };
}

function normEnumValue(raw) {
  return str(raw).normalize('NFKC').trim().replace(/[\s_\-]+/g, '').toLowerCase();
}

function resolveSelectValue(raw, options) {
  const list = Array.isArray(options) ? options : [];
  const input = normEnumValue(raw);
  if (!input) return '';
  for (const option of list) {
    if (normEnumValue(option) === input) return option;
  }
  for (const option of list) {
    const synonyms = SELECT_SYNONYMS[option] || [];
    for (const synonym of synonyms) {
      if (normEnumValue(synonym) === input) return option;
    }
  }
  // 包含匹配：取最长命中（单字选项如 高/中/低 不参与包含匹配，依赖上面的同义词）
  let bestOption = '';
  let bestScore = 0;
  for (const option of list) {
    const candidates = [normEnumValue(option), ...(SELECT_SYNONYMS[option] || []).map(normEnumValue)];
    for (const candidate of candidates) {
      if (!candidate || candidate.length < 2) continue;
      if (input.includes(candidate)) {
        const score = 10 + candidate.length;
        if (score > bestScore) {
          bestScore = score;
          bestOption = option;
        }
      } else if (input.length >= 2 && candidate.includes(input)) {
        const score = 5 + input.length;
        if (score > bestScore) {
          bestScore = score;
          bestOption = option;
        }
      }
    }
  }
  return bestOption;
}

const VEHICLE_DIM_KEYS = ['mechanical', 'electrical', 'algorithm', 'hardware'];

const REF_COLLECTION = {
  'ref-vehicle': 'vehicles',
  'ref-member': 'members',
  'ref-budget': 'budgets',
  'ref-manufacturer': 'manufacturers',
};

const REF_LABEL = {
  'ref-vehicle': '车辆',
  'ref-member': '成员',
  'ref-budget': '预算分类',
  'ref-manufacturer': '加工商',
};

// ---------------------------------------------------------------------------
// 默认值、引用解析
// ---------------------------------------------------------------------------

function fieldDefaultValue(field, target) {
  if (Object.prototype.hasOwnProperty.call(field, 'default') && field.default !== undefined) {
    return cloneValue(field.default);
  }
  if (target && target.defaults && Object.prototype.hasOwnProperty.call(target.defaults, field.key)
    && target.defaults[field.key] !== undefined) {
    return cloneValue(target.defaults[field.key]);
  }
  if (field.type === 'number' || field.type === 'int') return 0;
  if (field.type === 'bool') return false;
  if (field.type === 'select') return Array.isArray(field.options) && field.options.length ? field.options[0] : '';
  return '';
}

function selectDefaultValue(field, target) {
  const options = Array.isArray(field.options) ? field.options : [];
  const fromField = Object.prototype.hasOwnProperty.call(field, 'default') ? field.default : undefined;
  if (fromField !== undefined && options.includes(fromField)) return fromField;
  if (target && target.defaults && Object.prototype.hasOwnProperty.call(target.defaults, field.key)) {
    const fromTarget = target.defaults[field.key];
    if (options.includes(fromTarget)) return fromTarget;
  }
  return options.length ? options[0] : '';
}

function emptyDefaultForField(field, target, targetKey) {
  if (field.type === 'date') {
    if (targetKey === 'transactions' && field.key === 'date') return todayISO();
    if (targetKey === 'reimbursements' && field.key === 'submittedAt') return todayISO();
    const def = fieldDefaultValue(field, target);
    return typeof def === 'string' ? def : '';
  }
  if (field.type === 'select') return selectDefaultValue(field, target);
  if (field.type === 'number' || field.type === 'int') {
    const rawDef = fieldDefaultValue(field, target);
    let number = 0;
    if (typeof rawDef === 'number' && Number.isFinite(rawDef)) number = rawDef;
    else {
      const parsed = parseNumberValue(rawDef);
      number = parsed.ok ? parsed.value : 0;
    }
    if (field.type === 'int') number = Math.round(number);
    return clampRange(number, field).value;
  }
  if (field.type === 'bool') {
    const def = fieldDefaultValue(field, target);
    if (typeof def === 'boolean') return def;
    const parsed = parseBoolValue(def);
    return parsed.ok ? parsed.value : false;
  }
  const def = fieldDefaultValue(field, target);
  return def === null || def === undefined ? '' : str(def);
}

function buildRefIndex(kind, context) {
  const collection = REF_COLLECTION[kind];
  const list = collection && context && Array.isArray(context[collection]) ? context[collection] : [];
  const entries = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const id = str(item.id).trim();
    if (!id) continue;
    const name = str(item.name || item.title || item.label || '').trim();
    const code = kind === 'ref-vehicle' ? str(item.code || item.no || item.number || '').trim() : '';
    entries.push({
      id,
      name,
      code,
      idLower: id.toLowerCase(),
      nameLower: name.toLowerCase(),
      codeLower: code.toLowerCase(),
    });
  }
  return entries;
}

function resolveReference(entries, raw) {
  const input = str(raw).trim();
  if (!input || !Array.isArray(entries) || entries.length === 0) return '';
  const lower = input.toLowerCase();
  let hit = entries.find(entry => entry.id === input);
  if (hit) return hit.id;
  hit = entries.find(entry => (entry.name && entry.name === input) || (entry.code && entry.code === input));
  if (hit) return hit.id;
  hit = entries.find(entry => entry.idLower === lower);
  if (hit) return hit.id;
  hit = entries.find(entry => (entry.nameLower && entry.nameLower === lower) || (entry.codeLower && entry.codeLower === lower));
  if (hit) return hit.id;
  if (lower.length >= 2) {
    let best = null;
    let bestLen = 0;
    for (const entry of entries) {
      for (const token of [entry.nameLower, entry.codeLower]) {
        if (!token || token.length < 2) continue;
        const matched = token === lower || token.includes(lower) || lower.includes(token);
        if (matched && token.length > bestLen) {
          best = entry;
          bestLen = token.length;
        }
      }
    }
    if (best) return best.id;
  }
  return '';
}

// ---------------------------------------------------------------------------
// 规范化数据行
// ---------------------------------------------------------------------------

export function normalizeRows(targetKey, rows, mapping, context = {}) {
  try {
    const target = IMPORT_TARGETS[targetKey];
    const inputRows = Array.isArray(rows) ? rows : [];
    const ctx = context && typeof context === 'object' ? context : {};
    if (!target) {
      return {
        rows: [],
        errors: [],
        warnings: [`未知的导入目标：${str(targetKey)}`],
        stats: { total: 0, valid: 0, invalid: 0 },
      };
    }
    const warnings = [];
    const errors = [];
    const map = Array.isArray(mapping) ? mapping.map(item => str(item).trim()) : [];
    const fieldKeys = new Set(target.fields.map(field => field.key));
    const fieldByKey = new Map(target.fields.map(field => [field.key, field]));
    const fieldColumns = new Map();
    const seenUnknown = new Set();
    map.forEach((key, col) => {
      if (!key) return;
      if (!fieldKeys.has(key)) {
        if (!seenUnknown.has(key)) {
          seenUnknown.add(key);
          warnings.push(`列映射包含未知字段「${key}」，已忽略`);
        }
        return;
      }
      const cols = fieldColumns.get(key) || [];
      if (cols.length > 0) {
        warnings.push(`字段「${fieldByKey.get(key)?.label || key}」被重复映射到第 ${col + 1} 列，仅采用首个非空值`);
      }
      cols.push(col);
      fieldColumns.set(key, cols);
    });
    for (const field of target.fields) {
      if (field.required && !(fieldColumns.get(field.key) || []).length) {
        warnings.push(`必填字段「${field.label}」未映射任何列`);
      }
    }
    const refIndexes = {};
    for (const field of target.fields) {
      if (REF_COLLECTION[field.type] && !refIndexes[field.type]) {
        refIndexes[field.type] = buildRefIndex(field.type, ctx);
      }
    }
    const outRows = [];
    let validCount = 0;
    let invalidCount = 0;

    for (let rowIndex = 0; rowIndex < inputRows.length; rowIndex++) {
      const rawRow = Array.isArray(inputRows[rowIndex]) ? inputRows[rowIndex] : [];
      const normalized = new Map();
      const dimensionValues = {};
      const issues = [];
      let invalid = false;
      let supplierFallbackRaw = '';
      let values = null;
      const pushIssue = (field, message, severity) => {
        issues.push({ field: field ? field.key : '', message, severity });
        if (severity === 'error') invalid = true;
      };
      try {
        for (const field of target.fields) {
          const cols = fieldColumns.get(field.key) || [];
          let raw = '';
          for (const col of cols) {
            const current = cellText(rawRow[col]);
            if (current !== '') {
              raw = current;
              break;
            }
          }
          let value;
          if (raw === '') {
            if (field.required) {
              pushIssue(field, `必填字段「${field.label}」不能为空`, 'error');
            }
            value = emptyDefaultForField(field, target, targetKey);
          } else if (field.type === 'text') {
            value = raw;
          } else if (field.type === 'number' || field.type === 'int') {
            const parsed = parseNumberValue(raw);
            if (!parsed.ok) {
              pushIssue(field, `「${field.label}」的值「${raw}」不是有效数字`, 'error');
              value = emptyDefaultForField(field, target, targetKey);
            } else {
              let number = parsed.value;
              if (field.type === 'int') number = Math.round(number);
              const clamped = clampRange(number, field);
              if (clamped.clamped) {
                const message = `「${field.label}」的值 ${formatNumberForMessage(number)} 超出范围，已调整为 ${clamped.value}`;
                pushIssue(field, message, 'warning');
                warnings.push(`第 ${rowIndex + 1} 行：${message}`);
                number = clamped.value;
              }
              value = number;
            }
          } else if (field.type === 'date') {
            const parsed = parseDateValue(raw);
            if (!parsed) {
              pushIssue(field, `「${field.label}」的值「${raw}」不是有效日期（支持 YYYY-MM-DD、YYYY/M/D、YYYY年M月D日 等）`, 'error');
              value = emptyDefaultForField(field, target, targetKey);
            } else {
              value = parsed;
            }
          } else if (field.type === 'select') {
            const matched = resolveSelectValue(raw, field.options);
            if (!matched) {
              const options = Array.isArray(field.options) ? field.options : [];
              pushIssue(field, `「${field.label}」的值「${raw}」不在可选范围（${options.join('/')}）内`, 'error');
              value = selectDefaultValue(field, target);
            } else {
              value = matched;
            }
          } else if (field.type === 'bool') {
            const parsed = parseBoolValue(raw);
            if (!parsed.ok) {
              pushIssue(field, `「${field.label}」的值「${raw}」无法识别为是/否`, 'error');
              value = emptyDefaultForField(field, target, targetKey);
            } else {
              value = parsed.value;
            }
          } else if (REF_COLLECTION[field.type]) {
            const id = resolveReference(refIndexes[field.type] || [], raw);
            if (id) {
              value = id;
            } else if (target.partKind && field.key === 'supplierId') {
              supplierFallbackRaw = raw;
              const message = `供应商/加工商「${raw}」未匹配到已有记录，已作为自定义供应商名称保留`;
              pushIssue(field, message, 'warning');
              warnings.push(`第 ${rowIndex + 1} 行：${message}`);
              value = '';
            } else {
              const refLabel = REF_LABEL[field.type] || '关联记录';
              pushIssue(field, `未找到匹配的${refLabel}：「${raw}」（请先创建对应记录，或填写已有 ID/名称/编号）`, 'error');
              value = '';
            }
          } else {
            value = raw;
          }
          if (targetKey === 'vehicles' && VEHICLE_DIM_KEYS.includes(field.key)) {
            dimensionValues[field.key] = typeof value === 'number' ? value : 0;
          } else {
            normalized.set(field.key, value);
          }
        }
        // 零件：供应商匹配失败时把原文回填到 supplierName
        if (target.partKind && supplierFallbackRaw) {
          const existingName = normalized.get('supplierName');
          if (!existingName) normalized.set('supplierName', supplierFallbackRaw);
        }
        values = {};
        for (const field of target.fields) {
          if (targetKey === 'vehicles' && VEHICLE_DIM_KEYS.includes(field.key)) {
            // 同时保留顶层四个维度数字（便于 UI 预览列），并聚合为 values.progress
            values[field.key] = dimensionValues[field.key] ?? 0;
            continue;
          }
          if (normalized.has(field.key)) values[field.key] = normalized.get(field.key);
          else values[field.key] = emptyDefaultForField(field, target, targetKey);
        }
        if (targetKey === 'vehicles') {
          values.progress = {};
          for (const dim of VEHICLE_DIM_KEYS) values.progress[dim] = dimensionValues[dim] ?? 0;
        }
      } catch (error) {
        const message = `该行解析异常：${errorMessage(error)}`;
        issues.push({ field: '', message, severity: 'error' });
        const fallbackValues = {};
        for (const field of target.fields) {
          if (targetKey === 'vehicles' && VEHICLE_DIM_KEYS.includes(field.key)) {
            fallbackValues[field.key] = 0;
            continue;
          }
          fallbackValues[field.key] = emptyDefaultForField(field, target, targetKey);
        }
        if (targetKey === 'vehicles') {
          fallbackValues.progress = { mechanical: 0, electrical: 0, algorithm: 0, hardware: 0 };
        }
        values = fallbackValues;
        invalid = true;
      }
      for (const issue of issues) {
        if (issue.severity === 'error') {
          errors.push({ row: rowIndex, field: issue.field, message: issue.message });
        }
      }
      const valid = !invalid;
      if (valid) validCount += 1;
      else invalidCount += 1;
      outRows.push({
        index: rowIndex, values, issues, valid,
      });
    }
    if (invalidCount > 0) warnings.push(`共 ${invalidCount} 行存在问题，请修正后再导入`);
    return {
      rows: outRows,
      errors,
      warnings,
      stats: { total: outRows.length, valid: validCount, invalid: invalidCount },
    };
  } catch (error) {
    return {
      rows: [],
      errors: [],
      warnings: [`规范化失败：${errorMessage(error)}`],
      stats: { total: 0, valid: 0, invalid: 0 },
    };
  }
}

// ---------------------------------------------------------------------------
// 转换为可保存记录
// ---------------------------------------------------------------------------

function coerceValueForRecord(field, value, target, targetKey) {
  if (field.type === 'text' || REF_COLLECTION[field.type]) return str(value).trim();
  if (field.type === 'number' || field.type === 'int') {
    let number;
    if (typeof value === 'number') number = value;
    else {
      const parsed = parseNumberValue(value);
      number = parsed.ok ? parsed.value : NaN;
    }
    if (!Number.isFinite(number)) {
      const def = emptyDefaultForField(field, target, targetKey);
      number = typeof def === 'number' ? def : 0;
    }
    if (field.type === 'int') number = Math.round(number);
    return clampRange(number, field).value;
  }
  if (field.type === 'bool') {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'number') return value !== 0;
    if (str(value).trim() === '') return emptyDefaultForField(field, target, targetKey);
    const parsed = parseBoolValue(value);
    if (parsed.ok) return parsed.value;
    return emptyDefaultForField(field, target, targetKey);
  }
  if (field.type === 'date') {
    const parsed = parseDateValue(value);
    if (parsed) return parsed;
    return emptyDefaultForField(field, target, targetKey);
  }
  if (field.type === 'select') {
    const matched = resolveSelectValue(value, field.options);
    if (matched) return matched;
    return selectDefaultValue(field, target);
  }
  return str(value).trim();
}

function toFiniteNumberLoose(value, fallback = 0) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const parsed = parseNumberValue(value);
  return parsed.ok ? parsed.value : fallback;
}

export function toRecord(targetKey, values) {
  const target = IMPORT_TARGETS[targetKey];
  if (!target) return { collection: '', record: {} };
  try {
    const source = values && typeof values === 'object' ? values : {};
    const record = {};
    const defaults = target.defaults || {};
    for (const [key, value] of Object.entries(defaults)) {
      record[key] = cloneValue(value);
    }
    for (const field of target.fields) {
      if (targetKey === 'vehicles' && VEHICLE_DIM_KEYS.includes(field.key)) continue;
      const hasSource = Object.prototype.hasOwnProperty.call(source, field.key)
        && source[field.key] !== undefined && source[field.key] !== null;
      let value;
      if (hasSource) value = source[field.key];
      else if (Object.prototype.hasOwnProperty.call(record, field.key)) value = record[field.key];
      else value = fieldDefaultValue(field, target);
      if (field.type === 'date' && (str(value).trim() === '')) {
        if (targetKey === 'transactions' && field.key === 'date') value = todayISO();
        else if (targetKey === 'reimbursements' && field.key === 'submittedAt') value = todayISO();
      }
      record[field.key] = coerceValueForRecord(field, value, target, targetKey);
    }
    if (targetKey === 'transactions' && !record.date) record.date = todayISO();
    if (targetKey === 'reimbursements' && !record.submittedAt) record.submittedAt = todayISO();
    if (targetKey === 'vehicles') {
      const sourceProgress = source.progress && typeof source.progress === 'object' && !Array.isArray(source.progress)
        ? source.progress
        : {};
      const currentProgress = record.progress && typeof record.progress === 'object' ? record.progress : {};
      const progress = {};
      for (const dim of VEHICLE_DIM_KEYS) {
        let rawValue;
        if (sourceProgress[dim] !== undefined) rawValue = sourceProgress[dim];
        else if (source[dim] !== undefined) rawValue = source[dim];
        else rawValue = currentProgress[dim];
        const number = Math.round(toFiniteNumberLoose(rawValue, 0));
        progress[dim] = Math.min(100, Math.max(0, number));
      }
      record.progress = progress;
      for (const dim of VEHICLE_DIM_KEYS) delete record[dim];
    }
    if (target.partKind) {
      const partRecord = {
        name: record.name || '',
        spec: record.spec || '',
        qty: record.qty,
        unitPrice: record.unitPrice,
        supplierId: record.supplierId || '',
        supplierName: record.supplierName || '',
        link: record.link || '',
        note: record.note || '',
      };
      return { collection: target.collection, partKind: target.partKind, record: partRecord };
    }
    return { collection: target.collection, record };
  } catch {
    return { collection: target.collection || '', record: {} };
  }
}
