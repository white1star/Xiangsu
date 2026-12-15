// 记录字段归一与范围过滤（纯函数，供采集/入库/一次性回填共用）。
// 原则：只从标题/证据原文/官方详情中已经明示的信息抽取，不推测金额、不编造主体。

export const UNKNOWN = '未披露';

// 规则级范围过滤词：按 AGENTS 业务口径，排除配套设备/破碎筛分/监理/安装/装修/配件/非交易 PR。
// 写入 config/scan-rules.json 的 titleBlocklist 与 config/subscribe-rules.json 的 exclude。
export const SCOPE_TITLE_BLOCKLIST = [
  '回收与利用服务',
  '安装服务',
  '破碎系统',
  '圆锥破碎',
  '颚式破碎',
  '锤式破碎',
  '香蕉筛',
  '振动筛',
  '筛分机',
  '分级筛',
  '监理',
  '巷道掘进',
  '装修项目',
  '加固工程',
  '除尘系统',
  '检修配件',
  '配件采购',
  '备件采购',
  '电缆采购',
  '关键技术开发',
  '即将问世',
  '六年实践',
  '这十年',
];

export function isUnknown(value) {
  return value === null || value === undefined || String(value).trim() === '' || String(value).includes(UNKNOWN);
}

export function isOutOfScopeTitle(title) {
  const text = String(title || '');
  if (!text) return false;
  return SCOPE_TITLE_BLOCKLIST.some(pattern => new RegExp(pattern).test(text));
}

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const NOISE_BUYER = /(?:或招标代理|招标代理机构或|本公告|详见|^名称[：:]|^无$|^未披露$)/;
const BUYER_ORG = '([^\\s，。；、<>：:]{2,48}(?:有限责任公司|股份有限公司|有限公司|集团有限公司|集团|煤矿|选煤厂|矿|研究院|研究所|设计院|中心|局|大学|学院))';

// 从官方正文/证据中抽取明示的招标人/采购人/建设单位（带冒号、为、名称等锚点）。
export function buyerFromText(text) {
  if (!text) return null;
  const body = String(text).replace(/\s+/g, ' ');
  const label = '(?:招标人|采购人|建设单位|采购单位|招标单位|买方|甲方|客户)';
  const patterns = [
    new RegExp(`${label}(?:信息|[^。；\\n]{0,4})?[^。；\\n]{0,16}?名称[：:]\\s*${BUYER_ORG}`),
    new RegExp(`${label}[^。；\\n]{0,10}?[：:为]\\s*"?${BUYER_ORG}`),
    new RegExp(`${label}\\s+${BUYER_ORG}`),
    // 合同/补充协议正文：“与XX公司签订《…合同》”中的交易对手方
    new RegExp(`与${BUYER_ORG}(?:[（(]|签订|签署)`),
  ];
  const results = [];
  for (const pattern of patterns) {
    for (const match of body.matchAll(new RegExp(pattern.source, 'g'))) {
      let name = (match[2] || match[1] || '').trim();
      name = cleanBuyer(name);
      if (name) results.push(name);
    }
  }
  if (!results.length) return null;
  return results.sort((a, b) => b.length - a.length)[0];
}

// 从公告标题开头的采购人/业主主体抽取（招标/结果公告的标题通常以采购人开头）。
// 标题以【代理机构】等方括号开头时不做标题推断，避免把项目业主当成采购人。
export function buyerFromTitle(title) {
  let text = String(title || '').trim();
  if (!text || /^[【\[]/.test(text)) return null;
  const withBranch = text.match(/^([\u4e00-\u9fa5A-Za-z0-9（）()·]{2,40}(?:有限责任公司|股份有限公司|有限公司|集团))(?:([\u4e00-\u9fa5]{1,10}?(?:煤矿|选煤厂)))/);
  if (withBranch) {
    const merged = withBranch[1] + withBranch[2];
    if (merged.length <= 48) return merged;
  }
  const plain = text.match(/^([\u4e00-\u9fa5A-Za-z0-9（）()·]{2,40}(?:有限责任公司|股份有限公司|有限公司|集团))/);
  if (plain) return plain[1];
  return null;
}

// 清理采购人字段：剥离标签、修复括号截断、过滤解析噪声；无法修复返回 null。
export function cleanBuyer(raw, { title = '', text = '' } = {}) {
  if (raw === null || raw === undefined) return null;
  let name = String(raw).replace(/\s+/g, ' ').trim();
  if (!name || name === UNKNOWN) return null;
  name = name.replace(/^(?:[（(]招标[）)]\s*)/, '')
             .replace(/^(?:采购人|招标人|建设单位|采购单位|招标单位)?(?:信息[：:]?)?\s*/, '')
             .replace(/^名称[：:]\s*/, '')
             .replace(/^[：:\s]+/, '')
             .replace(/[，,。；;]+$/, '')
             .trim();
  if (name.length < 4 || NOISE_BUYER.test(name)) return null;

  const context = `${text || ''} ${title || ''}`;
  // 括号/公司后缀截断：用原文中的完整名称续接（如“包头钢铁（集团”→“包头钢铁（集团）有限责任公司”）
  const continuation = context.match(new RegExp(escapeRegExp(name) + '\\s*(?:）|\\))?\\s*(?:有限责任公司|股份有限公司|集团有限公司|有限公司)'));
  if (continuation && continuation[0].length > name.length) {
    name = continuation[0].replace(/\s+/g, '');
  }
  // 明显截断的简称：若标题开头主体以当前值开头，用完整标题主体替换（如“贵州达旺矿”→“贵州达旺矿业有限公司汪家寨煤矿”）
  if (title) {
    const fromTitle = buyerFromTitle(title);
    if (fromTitle && fromTitle.startsWith(name) && fromTitle.length > name.length) name = fromTitle;
  }
  if (name.length > 50 || NOISE_BUYER.test(name)) return null;
  return name;
}

// 矿种：只从已明示的矿名/项目名/标题词中归一；煤炭智能干选产品线在无其他矿种线索时归为“煤”。
export function deriveMineral(value, record = {}) {
  if (!isUnknown(value)) return String(value).trim();
  const text = [record.title, record.procurement, record.evidence].filter(Boolean).join(' ');
  if (/钼[^。；]{0,8}多金属|多金属[^。；]{0,8}钼|钼矿|钼（铅/.test(text)) return '钼（铅，多金属）';
  if (/磷矿|胶磷矿|磷块岩|磷精矿|磷石膏|磷矿区/.test(text)) return '磷';
  if (/萤石/.test(text)) return '萤石';
  if (/石灰石/.test(text)) return '石灰石';
  if (/钨矿|钨业/.test(text)) return '钨';
  if (/锡矿|锡业/.test(text)) return '锡';
  if (/铜矿|铜业|铜钼/.test(text)) return '铜';
  if (/山金昶泰|金矿|黄金/.test(text)) return '金';
  if (/铁矿|白云铁矿/.test(text)) return '铁';
  if (/煤矿|煤业|煤质|选煤|洗煤|选矸|矸石|煤泥|煤炭|煤化工|TDS|阜矿集团|阜新矿业/.test(text)) return '煤';
  if (/煤炭智能干选设备/.test(String(record.line || ''))) return '煤';
  return UNKNOWN;
}

// 解析采购人与矿种，返回带归一值的浅拷贝记录。
export function enrichRecordFields(record = {}) {
  const contextText = [record.evidence, record.procurement].filter(Boolean).join(' ');
  const isVendor = /官方自宣|官方媒体/.test(String(record.sourceAuthority || ''));
  const candidates = [];
  const existing = cleanBuyer(record.buyer, { title: record.title, text: contextText });
  if (existing) candidates.push(existing);
  const fromEvidence = buyerFromText(contextText);
  if (fromEvidence) candidates.push(fromEvidence);
  if (!isVendor) {
    const fromTitle = buyerFromTitle(record.title);
    if (fromTitle) candidates.push(fromTitle);
  }
  const buyer = candidates.length ? candidates.sort((a, b) => b.length - a.length)[0] : null;
  return {
    ...record,
    buyer: buyer || record.buyer || null,
    mineral: deriveMineral(record.mineral, record),
  };
}
