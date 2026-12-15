import assert from 'node:assert/strict';
import test from 'node:test';
import { buyerFromTitle, cleanBuyer, deriveMineral, enrichRecordFields, isOutOfScopeTitle } from '../scripts/record-quality.mjs';
import { mergeCandidates } from '../scripts/weekly-run.mjs';

test('cleanBuyer repairs truncated names and rejects parsing noise', () => {
  assert.equal(cleanBuyer('包头钢铁（集团', { text: '招标人：包头钢铁（集团）有限责任公司 地址：包头' }), '包头钢铁（集团）有限责任公司');
  assert.equal(cleanBuyer('贵州达旺矿', { title: '贵州达旺矿业有限公司汪家寨煤矿新建智能干选系统项目EPC总承包中标候选人公示' }), '贵州达旺矿业有限公司汪家寨煤矿');
  assert.equal(cleanBuyer('名称：内蒙古山金昶泰矿', { title: '内蒙古山金昶泰矿业有限责任公司智能分选系统项目结果公告' }), '内蒙古山金昶泰矿业有限责任公司');
  assert.equal(cleanBuyer('（招标）云南云天化凯石科技有限公司'), '云南云天化凯石科技有限公司');
  assert.equal(cleanBuyer('或招标代理机构或在华能集团'), null);
  assert.equal(cleanBuyer('未披露'), null);
});

test('buyerFromTitle extracts the leading owner only when the title starts with an entity', () => {
  assert.equal(buyerFromTitle('贵州达旺矿业有限公司汪家寨煤矿新建智能干选系统项目EPC总承包中标候选人公示'), '贵州达旺矿业有限公司汪家寨煤矿');
  assert.equal(buyerFromTitle('内蒙古山金昶泰矿业有限责任公司智能分选系统项目结果公告'), '内蒙古山金昶泰矿业有限责任公司');
  assert.equal(buyerFromTitle('阜矿集团2026年度第115批集中招标（X射线智能干选机采购）中标候选人公示'), '阜矿集团');
  assert.equal(buyerFromTitle('【沈阳设计院】贵州天润矿业有限公司白布煤矿选煤厂项目EPC总承包-干选机采购中标公告'), null, '代理机构开头的标题不能把项目业主当采购人');
  assert.equal(buyerFromTitle('安沟钼多金属矿选矿工程智能抛废项目招标公告'), null);
});

test('deriveMineral normalizes only explicitly indicated minerals', () => {
  assert.equal(deriveMineral('未披露', { title: '安沟钼多金属矿选矿工程智能抛废（X射线智能分选）工艺运营合作项目' }), '钼（铅，多金属）');
  assert.equal(deriveMineral('未披露', { title: '二标段：光电分选系统配套设备采购项目', evidence: '云南云天化凯石科技有限公司胶磷矿预抛分选产业化示范项目' }), '磷');
  assert.equal(deriveMineral('未披露', { title: '金石AI光电分选机再度交付四川，赋能凉山磷矿提质增效' }), '磷');
  assert.equal(deriveMineral('未披露', { title: '内蒙古山金昶泰矿业有限责任公司智能分选系统项目结果公告' }), '金');
  assert.equal(deriveMineral('未披露', { title: '阜矿集团2026年度第115批集中招标（X射线智能干选机采购）' }), '煤');
  assert.equal(deriveMineral('未披露', { title: '某智能干选机采购', line: '煤炭智能干选设备' }), '煤');
  assert.equal(deriveMineral('未披露', { title: '民丰县某矿山分选站固定资产采购项目成交结果公示' }), '未披露', '无线索时不猜测矿种');
});

test('enrichRecordFields resolves buyer and mineral from title/evidence without touching vendor seller', () => {
  const white = enrichRecordFields({
    title: '【沈阳设计院】贵州天润矿业有限公司白布煤矿选煤厂项目EPC总承包-干选机采购中标公告',
    buyer: '中煤科工集团', mineral: '未披露', sourceAuthority: '官方公开',
    evidence: '中标人：天津美腾科技股份有限公司 中标价格：￥ 2233800.00(元) 招标人：中煤科工集团沈阳设计研究院有限公司',
  });
  assert.equal(white.buyer, '中煤科工集团沈阳设计研究院有限公司');
  assert.equal(white.mineral, '煤');

  const vendor = enrichRecordFields({
    title: '二度携手，信任续航！金石AI光电分选机再度交付四川，赋能凉山磷矿提质增效',
    buyer: null, mineral: '未披露', sourceAuthority: '官方自宣',
    evidence: '湖北金石智能装备有限公司研发的AI智能光电分选设备顺利交付，奔赴四川凉山磷矿项目一线。',
  });
  assert.equal(vendor.buyer, null, '厂商自宣不能把卖方公司名当采购人');
  assert.equal(vendor.mineral, '磷');
});

test('out-of-scope rule blocklist filters accessories/services/PR but keeps whole-machine projects', () => {
  for (const title of [
    '东庞矿北井9224工作面智能选矸系统安装服务项目招标公告',
    '白云铁矿干选系统新增固定式破碎系统项目单缸液压圆锥破碎机招标',
    '白云铁矿干选系统新增固定式破碎系统项目双层香蕉筛招标',
    '白云铁矿干选系统新增固定式破碎系统项目监理招标招标公告',
    '井下TDS智能干选硐室、上仓口联巷及其它装修项目项目成交公告',
    '【唐山研究院】某干选项目除尘系统采购【重新招标】项目公告',
    '[华能煤业公司扎赉诺尔煤业有限责任公司智能选矸及设备检修配件招标项目] 候选人公示',
    '千万吨级选煤厂的干选样本：转龙湾4台TDS的六年实践！',
  ]) assert.equal(isOutOfScopeTitle(title), true, title);

  for (const title of [
    '安沟钼多金属矿选矿工程智能抛废（X射线智能分选）工艺运营合作项目招标中标结果公告',
    '二标段：光电分选系统配套设备采购项目',
    '【沈阳设计院】贵州天润矿业有限公司白布煤矿选煤厂项目EPC总承包-干选机采购中标公告',
    '内蒙古山金昶泰矿业有限责任公司智能分选系统项目结果公告',
    '贵州达旺矿业有限公司汪家寨煤矿新建智能干选系统项目EPC总承包中标候选人公示',
  ]) assert.equal(isOutOfScopeTitle(title), false, title);
});

test('mergeCandidates derives missing mineral/buyer before ledger insert', () => {
  const { added, rejected } = mergeCandidates([], [{
    url: 'https://official.example/fukuang', title: '阜矿集团2026年度第115批集中招标（X射线智能干选机采购）招标中标候选人公示',
    source: '全国公共资源交易平台', publishDate: '2026-11-27', bidStatus: '中标候选人', sourceAuthority: 'official',
    line: 'XRT矿石分选设备', competitor: '唐山神州机械集团有限公司（第一候选人）',
    evidence: '第一中标候选人：唐山神州机械集团有限公司 投标报价（万元）：196.0 受招标人委托公示。', evidenceCapturedAt: '2026-11-28T00:00:00Z',
  }]);
  assert.equal(rejected.length, 0);
  assert.equal(added.length, 1);
  assert.equal(added[0].buyer, '阜矿集团');
  assert.equal(added[0].mineral, '煤');
  assert.equal(added[0].amount, '未披露', '候选报价缺失时仍按未披露，不编造');
});
