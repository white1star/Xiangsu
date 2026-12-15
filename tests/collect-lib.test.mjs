import assert from 'node:assert/strict';
import test from 'node:test';
import { applyDetailBody, buildWindow, canonicalLine, classifyLine, cleanVendorTitle, extractAmount, extractAnchors, extractBidOpenDate, extractBuyer, extractDateFromUrl, extractVendorItems, extractWinner, fetchText, mapBidStatus, mapVendorSignal, normalizeDate, parseScraplingJsonRows, parseScraplingRenderedItems, runSubscribeAdapter, VENDOR_AUTHORITY } from '../scripts/collect-lib.mjs';
import { mergePendingLeads } from '../scripts/weekly-run.mjs';

test('normalizeDate handles Chinese and dash formats', () => {
  assert.equal(normalizeDate('2026年6月3日'), '2026-06-03');
  assert.equal(normalizeDate('2026-06-16 12:06'), '2026-06-16');
  assert.equal(normalizeDate('发布于2026/1/9'), '2026-01-09');
  assert.equal(normalizeDate('无日期'), null);
});

test('classifyLine keeps only the two product lines and excludes own company', () => {
  assert.equal(classifyLine('保德选煤厂智能干选机采购'), '煤炭智能干选设备');
  assert.equal(classifyLine('某钨矿XRT智能分选设备采购'), 'XRT矿石分选设备');
  assert.equal(classifyLine('磷矿山智能分选系统招标'), 'XRT矿石分选设备');
  assert.equal(classifyLine('唐山像素智能干选机中标'), null, '必须排除唐山像素智能自身');
  assert.equal(classifyLine('垃圾智能分选生产线采购'), null);
  assert.equal(classifyLine('办公楼保洁服务招标'), null);
});

test('mapBidStatus prioritises result notices and rejects failed tenders', () => {
  assert.equal(mapBidStatus('智能干选机采购项目中标候选人公示'), '中标候选人');
  assert.equal(mapBidStatus('智能干选机采购项目中标结果公告'), '已中标');
  assert.equal(mapBidStatus('TDS智能干选机配件直接采购公示'), '已中标');
  assert.equal(mapBidStatus('智能干选机维保技术服务询比采购公告'), '招标公告');
  assert.equal(mapBidStatus('智能干选机采购项目流标公告'), null);
  assert.equal(mapBidStatus('智能干选机第一标段招标文件[20260511]'), null, '招标文件附件不入台账');
  assert.equal(mapBidStatus('TDS智能干选机设备采购项目开标记录'), null);
});

test('extractBidOpenDate parses multiple announcement formats', () => {
  assert.equal(extractBidOpenDate('开标时间：2026-07-28 09:00:00 开标地点：济南'), '2026-07-28');
  assert.equal(extractBidOpenDate('1.开标时间： 2026年06月12日 10时30分 2.开标地点'), '2026-06-12');
  assert.equal(extractBidOpenDate('开标时间：2026年6月11日8时50分开标方式'), '2026-06-11');
  assert.equal(extractBidOpenDate('投标文件递交截止时间: 2026年06月12日 10时30分'), '2026-06-12', '兜底投标截止时间');
  assert.equal(extractBidOpenDate('报价截止时间：2026-08-03 10:00:00 报价截止'), '2026-08-03', '询比采购的截止时间即开标时点');
  assert.equal(extractBidOpenDate('公告全文无任何时间信息'), null);
  assert.equal(extractBidOpenDate(''), null);
});

test('classifyLine ignores XRT inside project codes and magnetic separators', () => {
  assert.equal(classifyLine('中国电信NXRTKJGFYXGS全自动送餐采购项目'), null);
  assert.equal(classifyLine('项目编号YXRT2026ZC-01国土变更调查技术服务'), null);
  assert.equal(classifyLine('田兴铁矿旋转磁场干选机设备采购'), null, '磁选设备不属于XRT/智能干选范围');
  assert.equal(classifyLine('泊里煤矿井下智能分选系统带式输送机招标'), null, '输送机不是分选设备本体');
});

test('extractAmount only reads amounts explicitly disclosed in the notice text', () => {
  assert.equal(extractAmount('中标价格 2791300.0000元 工期90天').display, '279.13万元');
  assert.equal(extractAmount('成交金额：305万元').display, '305.00万元');
  assert.equal(extractAmount('本项目预算尚未披露'), null);
  assert.equal(extractAmount('投标报价 大写 贰佰柒拾玖万壹仟叁佰元整 小写 2791300.0000（元) 交货工期 90').display, '279.13万元');
  assert.equal(extractAmount('投标人名称 某建设公司 投标报价 392745562元 质量 合格').display, '39274.56万元');
  assert.equal(extractAmount('交货工期 90 日历天'), null, '不得把工期当金额');
});

test('extractWinner reads winner only from explicit disclosure', () => {
  assert.equal(extractWinner('中标单位 天津美腾科技股份有限公司 项目经理吕某'), '天津美腾科技股份有限公司');
  assert.equal(extractWinner('第一中标候选人：威海市海王科技有限公司，报价305万元'), '威海市海王科技有限公司');
  assert.equal(extractWinner('公告未披露供应商信息'), null);
  assert.equal(extractWinner('中标候选人公示 第一名 单位名称 天津美腾科技股份有限公司 投标报价'), '天津美腾科技股份有限公司');
  assert.equal(extractWinner('中标候选人名称 资质 排序 001 1 甘肃煤炭第一工程有限责任公司 建筑工程施工总承包'), '甘肃煤炭第一工程有限责任公司');
  assert.equal(extractWinner('中标候选人名称*河北澳兰机械设备进出口有限公司 报价 868000元'), '河北澳兰机械设备进出口有限公司', '须剥离表格标签前缀');
  assert.equal(
    extractWinner('四、评审结果：序号 成交供应商 标段名称 成交金额 1 霍里思特科技（浙江）有限公司 内蒙古某智能分选系统项目 355万元'),
    '霍里思特科技（浙江）有限公司',
    '结果公告表格里的“成交供应商”行也要能识别',
  );
});

test('extractAmount handles candidate quotes, adjusted contract totals and parenthesized yuan', () => {
  assert.equal(extractAmount('1、第一中标候选人：唐山神州机械集团有限公司投标报价（万元）：196.0质量标准').display, '196.00万元');
  assert.equal(extractAmount('是否拟中标人：是 评标排名：1 价格类型：(万元) 报价：1360.35 得分：89.16').display, '1360.35万元');
  assert.equal(extractAmount('中标价格：￥ 2233800.00(元) 二、其他公示内容').display, '223.38万元');
  assert.equal(extractAmount('近日签署补充协议，合同总金额由人民币28,861,760元（含税）调整为30,399,600元（含税）').display, '3039.96万元');
  assert.equal(extractAmount('成交供应商 标段名称 成交金额 1 霍里思特科技（浙江）有限公司 某项目 355万元').display, '355.00万元');
});

test('extractBuyer only trusts explicit buyer labels and keeps full legal names', () => {
  assert.equal(extractBuyer('采购人信息： 名称：内蒙古山金昶泰矿业有限责任公司 地址：内蒙古'), '内蒙古山金昶泰矿业有限责任公司');
  assert.equal(extractBuyer('四、联系方式 招标人：中煤科工集团沈阳设计研究院有限公司 办公地址：沈阳市'), '中煤科工集团沈阳设计研究院有限公司');
  assert.equal(extractBuyer('招标人：包头钢铁（集团）有限责任公司 地址：内蒙古包头市'), '包头钢铁（集团）有限责任公司');
  assert.equal(extractBuyer('投标人或其他利害关系人对招标人提出书面异议的，应首先向招标人提出'), null, '正文里泛指的“招标人”不能当成采购人');
  assert.equal(extractBuyer('与天津中矿新材料科技有限公司（以下简称“天津中矿”）签订了《智能干选机买卖合同》'), '天津中矿新材料科技有限公司');
});

test('buildWindow enforces the 2026 scope floor', () => {
  const backfill = buildWindow('backfill', new Date('2026-07-30T00:00:00Z'));
  assert.equal(backfill.from, '2026-01-01');
  const weekly = buildWindow('weekly', new Date('2026-01-05T00:00:00Z'));
  assert.equal(weekly.from, '2026-01-01', '每周窗口不得早于2026-01-01');
});

test('mergePendingLeads keeps aggregator leads out of the high-confidence ledger', () => {
  const ledger = [{ url: 'https://official.example/1' }];
  const { leads, added } = mergePendingLeads([], ledger, [
    { title: '某矿智能干选设备中标线索', line: '煤炭智能干选设备', bidStatus: '已中标', source: '聚合站', publishDate: '2026-06-01', url: 'https://agg.example/a' },
    { title: '重复线索', line: '煤炭智能干选设备', bidStatus: '已中标', source: '聚合站', publishDate: '2026-06-01', url: 'https://official.example/1' },
    { title: '超范围旧线索', line: '煤炭智能干选设备', bidStatus: '已中标', source: '聚合站', publishDate: '2025-12-01', url: 'https://agg.example/old' },
  ]);
  assert.equal(added.length, 1);
  assert.equal(leads[0].confidence, '中');
  assert.equal(leads[0].status, '待复核');
});

test('classifyLine recognises dry-coal-beneficiation wording and canonicalises the ore line', () => {
  assert.equal(classifyLine('蒙古国煤炭干法提质项目设备顺利发运'), '煤炭智能干选设备', '干法选煤/干法提质属煤炭干选范围');
  assert.equal(canonicalLine('XRT矿石分选设备'), '矿石XRT光电分选设备');
  assert.equal(canonicalLine('煤炭智能干选设备'), '煤炭智能干选设备');
});

test('mapVendorSignal only accepts hard trade/deal signals and drops product-page noise', () => {
  assert.equal(mapVendorSignal('“极寒条件下露天煤矿坑下移动式智能干选”项目通过验收'), '已交付');
  assert.equal(mapVendorSignal('唐山神州机械集团-蒙古国煤炭干法提质项目设备顺利发运'), '已交付');
  assert.equal(mapVendorSignal('十台套智能干选机 | 霍里思特助力帽帽山煤业实现多产品分选'), '已签约', '订单数量词视为成交');
  assert.equal(mapVendorSignal('神州集团助力哈密大南湖七号煤矿末煤干选系统成功投运'), '已投运');
  assert.equal(mapVendorSignal('智能煤矸干选机的优点 ART智能煤矸干选机产品优势：能耗低，运营维护成本低'), null, '产品介绍页不得因“运营”误判');
  assert.equal(mapVendorSignal('美腾科技诚邀您莅临第28届中国国际矿业大会'), null, '展会邀约不是交易信号');
  assert.equal(mapVendorSignal('霍里思特携手金徽新科打造国内首条碳酸钙XRT光电智能分选生产线'), null, '“携手/打造”等软措辞暂不收录，保持高精度（如需放宽需显式确认）');
});

test('cleanVendorTitle strips dates glued onto list-page anchor text', () => {
  assert.equal(cleanVendorTitle('2026 08-12 恭喜 | 枣庄海纳科技有限公司官网上线啦'), '恭喜 | 枣庄海纳科技有限公司官网上线啦');
  assert.equal(cleanVendorTitle('9.10天津等您！美腾科技诚邀您莅临第28届中国国际矿业大会 2026-08-17'), '9.10天津等您！美腾科技诚邀您莅临第28届中国国际矿业大会');
  assert.equal(cleanVendorTitle('  唐山神州机械集团-蒙古国煤炭干法提质项目设备顺利发运  '), '唐山神州机械集团-蒙古国煤炭干法提质项目设备顺利发运');
});

test('extractDateFromUrl recovers publish dates from detail links', () => {
  assert.equal(extractDateFromUrl('https://www.tsshenzhou.com/xinwen/20260805.html'), '2026-08-05');
  assert.equal(extractDateFromUrl('https://c.m.163.com/news/a/L60HJ41J0556KPRG.html?from=subscribe'), null);
});

test('VENDOR_AUTHORITY is a stable constant used as the medium-confidence source marker', () => {
  assert.equal(VENDOR_AUTHORITY, '官方自宣');
});

test('classifyLine recognises photoelectric/generic ore-sorting wording', () => {
  assert.equal(classifyLine('好朋友科技省级有色金属智能光电分选技术创新中试平台正式揭牌'), 'XRT矿石分选设备');
  assert.equal(classifyLine('交付荆门胡集，金石智能磷矿分选业绩再突破'), 'XRT矿石分选设备', '智能+限定词+分选也算矿石线');
  assert.equal(classifyLine('金石光电分选给矿石做CT'), 'XRT矿石分选设备');
  assert.equal(classifyLine('垃圾智能分选生产线采购'), null, '泛行业黑名单仍生效');
});

test('extractVendorItems parses embedded JS arrays and blog blocks via itemRegex', () => {
  const js = "var news = [ { url:'https://mp.weixin.qq.com/s/AAA', img:'x.jpg', tag:'项目交付', title:'保康磷矿分选机圆满交付', date:'2026-06-04', display:'2026年6月4日' } ];";
  const items = extractVendorItems(js, 'https://www.jinshisort.com/news.html', {
    itemRegex: "url:\\s*'(?<url>https?://[^']+)'[\\s\\S]{0,300}?title:\\s*'(?<title>[^']*)'[\\s\\S]{0,200}?date:\\s*'(?<date>\\d{4}-\\d{2}-\\d{2})'",
  });
  assert.equal(items.length, 1);
  assert.equal(items[0].url, 'https://mp.weixin.qq.com/s/AAA');
  assert.equal(items[0].title, '保康磷矿分选机圆满交付');
  assert.equal(items[0].date, '2026-06-04');

  const blog = '<a href="news-pages/20260826.html" title="查看全文"><img src="x.webp" alt="好朋友科技光电分选平台揭牌" /></a>';
  const b = extractVendorItems(blog, 'https://www.gzhpy.com/news.html', {
    itemRegex: 'href="(?<url>news-pages/(?<file>\\d{8})\\.html)"[\\s\\S]{0,400}?alt="(?<title>[^"]*)"',
    urlBase: 'https://www.gzhpy.com/',
    dateFromFile: true,
  });
  assert.equal(b.length, 1);
  assert.equal(b[0].url, 'https://www.gzhpy.com/news-pages/20260826.html');
  assert.equal(b[0].title, '好朋友科技光电分选平台揭牌');
  assert.equal(b[0].date, '2026-08-26', '文件名补日期');
});

test('extractVendorItems anchors mode honours hrefPattern', () => {
  const html = '<a href="/news/display/1920">2026-04-23 泰禾智能红外AI亮相橡塑展</a><a href="/products/display/x">某产品</a>';
  const items = extractVendorItems(html, 'https://www.chinataiho.com/info.php?class_id=105', { hrefPattern: '/news/display/\\d+' });
  assert.equal(items.length, 1);
  assert.equal(items[0].url, 'https://www.chinataiho.com/news/display/1920');
});

test('parseScraplingJsonRows maps WAF-platform XHR JSON into dated rows', () => {
  const payload = {
    xhr: [{
      body: JSON.stringify({
        totalCount: 2,
        root: [
          {
            announcementId: 12900803,
            announcementType: '104',
            announcementTitle: '[华能煤业公司华亭煤业公司山寨煤矿末煤干选设备租赁委外运营（框架协议3年）] 中标结果公示',
            createtime: 1781539200000,
          },
          { announcementId: 12933078, announcementType: '107', announcementTitle: '某厂物资询比采购公告', createtime: 1789621562000 },
        ],
      }),
    }],
  };
  const rows = parseScraplingJsonRows(payload, {
    jsonListPath: 'root', titleField: 'announcementTitle', dateField: 'createtime', epochMs: true,
    timezoneOffset: 8,
    idField: 'announcementId', urlTemplate: 'https://ec.chng.com.cn/channel/home/#/detail?id={id}',
    typeField: 'announcementType', typeMap: { '104': '中标结果公示', '107': '询比公告' },
  });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].publishDate, '2026-06-16', 'epoch 毫秒转 ISO 日期');
  assert.equal(rows[0].typeText, '中标结果公示');
  assert.equal(rows[0].url, 'https://ec.chng.com.cn/channel/home/#/detail?id=12900803');
  assert.equal(rows[1].publishDate, '2026-09-17');
});

test('applyDetailBody fills evidence/amount/winner from the official notice text', () => {
  const candidate = { bidStatus: '已中标', title: '山寨煤矿末煤干选设备租赁委外运营中标结果公示' };
  applyDetailBody(candidate, '华能煤业公司华亭煤业公司山寨煤矿末煤干选设备租赁委外运营（框架协议3年）中标结果公示（招标编号：HNZB2026-04-2-179）一、中标人信息：中标人：唐山神州机械集团有限公司 中标金额：28369290元 二、其他');
  assert.equal(candidate.amount, '2836.93万元');
  assert.equal(candidate.competitor, '唐山神州机械集团有限公司');
  assert.match(candidate.evidence, /中标人/);
  assert.ok(candidate.evidenceCapturedAt, '必须记录证据采集时间');
});

test('extractAnchors strips icon-font entities and decodes common entities', () => {
  const html = '<a href="/cms/channel/ywgg1hw/87606.htm"><i class="icon">&#xe638;</i>【沈阳设计院】某矿干选机采购&nbsp;项目公告</a>';
  const items = extractAnchors(html, 'https://cg.ccteg.cn/');
  assert.equal(items.length, 1);
  assert.equal(items[0].title, '【沈阳设计院】某矿干选机采购 项目公告');
  assert.equal(items[0].url, 'https://cg.ccteg.cn/cms/channel/ywgg1hw/87606.htm');
});

// 真实回归：ccteg 公告把标题放在 title 属性里，文本节点被 <span><i><em> 包着并混入日期，
// 纯取文本会得到一堆碎片，导致关键词全不命中、整源 0 产出（2026-09-30 实测）。
test('extractAnchors prefers the title attribute when text is polluted', () => {
  const html = '<li name="li_name">'
    + '<a id="0" href="/cms/channel/ywgg4hw/88826.htm" title="【天地王坡】煤矿用钢骨架纤维增强树脂管(含接头)及配套卡箍闸阀采购项目【重新招标】中标候选人公示" target="_blank" style="">'
    + '<span><i class="iconfont">&#xe638;</i><em style="width:6.5em"></em>【天地王坡】煤矿用钢骨架纤维增强树脂管(含接头)</span>'
    + '<em>2026-09-30</em></a></li>';
  const items = extractAnchors(html, 'https://cg.ccteg.cn/cms/channel/ywgg4hw/index.htm');
  assert.equal(items.length, 1);
  assert.match(items[0].title, /中标候选人公示$/, '标题应来自 title 属性，带完整公告类型');
  assert.equal(items[0].url, 'https://cg.ccteg.cn/cms/channel/ywgg4hw/88826.htm');
  assert.equal(items[0].date, '2026-09-30');
});

test('extractAnchors keeps text-derived titles when no title attribute exists', () => {
  const html = '<a href="/a/1.htm"><i class="icon">&#xe638;</i>某矿智能干选系统采购公告</a>';
  const items = extractAnchors(html, 'https://cg.ccteg.cn/');
  assert.equal(items.length, 1);
  assert.match(items[0].title, /智能干选系统采购公告/);
});

test('extractAnchors does not let a polluted text override a clean title attribute', () => {
  // 文本只剩图标和日期碎片时，必须回退到 title 属性
  const html = '<a href="/a/2.htm" title="某矿干法分选系统采购中标公告"><span><i>&#xe638;</i><em></em></span><em>2026-09-30</em></a>';
  const items = extractAnchors(html, 'https://cg.ccteg.cn/');
  assert.equal(items.length, 1);
  assert.equal(items[0].title, '某矿干法分选系统采购中标公告');
});

// —— 网络抖动重试：服务器偶发 fetch failed 曾让 ggzy（唯一全国兜底源）单轮失败、整天不发布 ——
test('fetchText retries once on a transient network failure and then succeeds', async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    if (calls === 1) throw new TypeError('fetch failed');
    return new Response('<html>ok</html>', { status: 200, headers: { 'content-type': 'text/html' } });
  };
  try {
    const result = await fetchText('https://www.ggzy.gov.cn/x', { retryDelayMs: 1 });
    assert.equal(result.status, 200);
    assert.equal(calls, 2, '第一次失败后应重试一次');
  } finally {
    globalThis.fetch = original;
  }
});

test('fetchText gives up after the retry budget and rethrows', async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; throw new TypeError('fetch failed'); };
  await assert.rejects(
    () => fetchText('https://www.ggzy.gov.cn/x', { retryDelayMs: 1 }),
    /fetch failed/,
  );
  assert.equal(calls, 2, '默认只重试 1 次，总共 2 次尝试');
  globalThis.fetch = original;
});

test('fetchText does not retry non-network errors', async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; throw new Error('boom: 非网络类错误'); };
  await assert.rejects(() => fetchText('https://x.test/', { retryDelayMs: 1 }));
  assert.equal(calls, 1, '非网络类错误不重试');
  globalThis.fetch = original;
});

test('fetchText does not retry an HTTP error response', async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; return new Response('nope', { status: 500 }); };
  const result = await fetchText('https://x.test/', { retryDelayMs: 1 });
  assert.equal(result.status, 500);
  assert.equal(calls, 1, 'HTTP 5xx 重试也没用，不重试');
  globalThis.fetch = original;
});

test('parseScraplingRenderedItems parses rendered SPA list HTML via itemRegex', () => {
  const html = '<h2><a href="https://bid.10huan.com/2026/gz/0206/gz17822.html" target="_blank">2026年2月6日某矿智能干选系统公开招标公告</a></h2>'
    + '<span class="a">https://bid.10huan.com/2026/gz/0206/gz17822.html - 2026-02-06</span>';
  const rows = parseScraplingRenderedItems(html, 'https://bid.10huan.com/', {
    itemRegex: 'href="(?<url>https://bid\\.10huan\\.com/\\d{4}/[^"]+\\.html)"[^>]*target="_blank">(?<title>[^<]{8,140})</a>[\\s\\S]{0,900}?<span class="a">[^<]*? - (?<date>20\\d{2}-\\d{2}-\\d{2})</span>',
    normalizeHttps: true,
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].publishDate, '2026-02-06');
  assert.equal(rows[0].url, 'https://bid.10huan.com/2026/gz/0206/gz17822.html');
  assert.match(rows[0].title, /智能干选/);
});



// —— 订阅适配器：竞品官网须走交易信号词表（曾经误用招投标词表，25 条官网新闻全被拒） ——
test('订阅适配器对竞品官网只收交易信号，产品页/展会新闻被过滤', async () => {
  const original = globalThis.fetch;
  const listHtml = [
    '<a href="http://www.example-vendor.com/xinwen/20260723.html">蒙古国煤炭干法提质项目设备顺利发运</a>',
    '<a href="http://www.example-vendor.com/fhs">复合式干法选煤系列产品</a>',
    '<a href="http://www.example-vendor.com/xinwen/20260801.html">亮相上海世界煤博会 获各界高度认可</a>',
  ].join('\n');
  globalThis.fetch = async () => new Response(listHtml, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
  try {
    const rule = {
      id: 'sub-vendor-x', name: '测试竞品官网（订阅）', adapter: 'subscribe-list',
      sourceAuthority: '官方自宣', vendorName: '测试竞品有限公司', defaultRegion: '河北',
      maxPages: 1, columns: [{ url: 'http://www.example-vendor.com/xinwen/', stage: '公司新闻' }],
      include: ['干选', '干法选煤', '干法提质', '分选'],
      exclude: ['博览会', '展会'],
    };
    const r = await runSubscribeAdapter(rule, { from: '2026-04-01', to: '2026-10-08' }, { maxPages: 1, maxDetails: 0 });
    assert.equal(r.candidates.length, 1, '产品页与展会新闻不该进入候选');
    const c = r.candidates[0];
    assert.equal(c.bidStatus, '已交付', '官网新闻须走交易信号词表（发运→已交付）');
    assert.equal(c.sourceAuthority, VENDOR_AUTHORITY);
    assert.equal(c.competitor, '测试竞品有限公司', '竞品名来自 vendorName');
    assert.equal(c.publishDate, '2026-07-23', '日期从 URL 回退解析');
  } finally {
    globalThis.fetch = original;
  }
});

test('订阅适配器对招采平台仍走招投标词表（中标结果→已中标）', async () => {
  const original = globalThis.fetch;
  const listHtml = '<a href="https://bid.example.com/1.html">某矿智能干选系统采购中标结果公告</a>';
  globalThis.fetch = async () => new Response(listHtml, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
  try {
    const rule = {
      id: 'sub-coal-x', name: '测试煤企平台（订阅）', adapter: 'subscribe-list',
      sourceAuthority: 'official', maxPages: 1,
      columns: [{ url: 'https://bid.example.com/list/', stage: '中标结果' }],
      include: ['干选', '分选'], exclude: ['废标'],
    };
    const r = await runSubscribeAdapter(rule, { from: '2026-04-01', to: '2026-10-08' }, { maxPages: 1, maxDetails: 0 });
    assert.equal(r.candidates.length, 1);
    assert.equal(r.candidates[0].bidStatus, '已中标');
  } finally {
    globalThis.fetch = original;
  }
});
