// 一次性回填 + 清理（2026-12-15）：
// 1) 按 AGENTS 业务口径剔除 10 月后混入的配套设备/服务/监理/配件/PR 等非台账条目；
// 2) 对保留记录用标题、证据原文、官方详情回填采购人/矿种/候选人/金额（金额只取官方披露，不推算）。
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fetchText, htmlToText, applyDetailBody, extractAmount, extractWinner } from './collect-lib.mjs';
import { enrichRecordFields, isUnknown, isOutOfScopeTitle, cleanBuyer, buyerFromText, deriveMineral } from './record-quality.mjs';

const FLAT = 'src/data/intelligence.flat.json';
const REPORT = 'reports/backfill-2026-12-15.json';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const VENDOR_RE = /美腾|神州|霍里思特|海王|泰禾|好朋友|东方测控|奥博特|澳兰|海纳|升华|同方威视|吉瑞|莱芜煤机|科矿|六一|金石|中科光电/;
const RESULT_STAGES = new Set(['已中标', '中标候选人', '已签约', '已交付', '已投运']);

function isResult(r) { return RESULT_STAGES.has(r.bidStatus || r.bid); }
function evidenceSnippet(text) {
  const anchors = ['合同总金额由人民币', '调整为', '成交供应商', '投标报价', '中标价格', '中标结果', '中标人：', '中标人名称', '第一中标候选人', '中标候选人', '评标结果'];
  for (const anchor of anchors) {
    const idx = text.indexOf(anchor);
    if (idx >= 0) return text.slice(Math.max(0, idx - 60), idx + 240).trim();
  }
  return text.slice(0, 280).trim();
}

async function fetchDetailText(url, pdfParse) {
  if (/\.pdf(\?|$)/i.test(url)) {
    const resp = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(30000) });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const buf = Buffer.from(await resp.arrayBuffer());
    return String((await pdfParse(buf)).text || '').replace(/\s+/g, ' ').trim();
  }
  const resp = await fetchText(url, { timeout: 25000 });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return htmlToText(resp.text);
}

async function main() {
  const data = JSON.parse(readFileSync(FLAT, 'utf8'));
  const report = { generatedAt: new Date().toISOString(), removed: [], updated: [], fetched: [] };
  let pdfParse = null;
  try { pdfParse = (await import('pdf-parse/lib/pdf-parse.js')).default; } catch { /* 无 PDF 依赖时只跳过 PDF */ }

  // 1) 范围清理
  const kept = [];
  for (const r of data) {
    if (isOutOfScopeTitle(r.title)) {
      report.removed.push({ date: r.publishDate, title: r.title, url: r.url, reason: '业务口径排除（非整机/系统：配套、破碎筛分、监理、安装、装修、配件或非交易动态）' });
      continue;
    }
    kept.push({ ...r });
  }

  // 2) 先用已有标题/证据/正文回填
  for (const r of kept) {
    const before = JSON.stringify({ buyer: r.buyer, mineral: r.mineral, competitor: r.competitor, amount: r.amount });
    const enriched = enrichRecordFields(r);
    r.buyer = enriched.buyer;
    r.mineral = enriched.mineral;

    if (isResult(r) && isUnknown(r.competitor)) {
      const winner = extractWinner(r.evidence || '');
      if (winner && VENDOR_RE.test(winner)) {
        r.competitor = winner;
        if (r.bidStatus === '已中标') r.winner = winner;
      }
    }
    if (isUnknown(r.amount)) {
      const amt = extractAmount([r.evidence, r.procurement].filter(Boolean).join(' '));
      if (amt) r.amount = amt.display;
    }
    const after = JSON.stringify({ buyer: r.buyer, mineral: r.mineral, competitor: r.competitor, amount: r.amount });
    if (after !== before) report.updated.push({ date: r.publishDate, title: r.title, before: JSON.parse(before), after: JSON.parse(after) });
  }

  // 3) 仍缺失且为 10 月后新增的记录，回官方详情页补全（仅取官方明示字段）
  const cutoff = '2026-10-01';
  const fetchedUrls = new Map();
  for (const r of kept) {
    if (!r.url || !/^https?:/i.test(r.url) || (r.publishDate || '') < cutoff) continue;
    const isPdf = /\.pdf(\?|$)/i.test(r.url);
    const needs = (!r.buyer && r.sourceAuthority !== '官方自宣')
      || isUnknown(r.mineral)
      || (isResult(r) && isUnknown(r.competitor))
      || (isUnknown(r.amount) && r.sourceAuthority !== '官方自宣')
      || (isPdf && (isUnknown(r.amount) || !r.buyer));
    if (!needs) continue;
    // 厂商自宣交付类推文（微信公众号）不抓正文；仅上市公司公告 PDF 抓取解析；保留其余原文未披露金额说明
    if (r.sourceAuthority === '官方自宣' && !isPdf) continue;
    const before = { buyer: r.buyer, mineral: r.mineral, competitor: r.competitor, amount: r.amount, evidence: r.evidence };
    try {
      let text = fetchedUrls.get(r.url);
      if (text === undefined) {
        text = await fetchDetailText(r.url, pdfParse);
        fetchedUrls.set(r.url, text);
        await sleep(500);
      }
      if (!text || text.length < 80) { report.fetched.push({ date: r.publishDate, title: r.title, status: 'empty' }); continue; }
      // PDF 抽出的文本常在中文词中间夹空格（“合同总金 额”），解析前去掉中文之间的空白
      const parseText = isPdf ? text.replace(/(?<=[\u4e00-\u9fa5])\s+(?=[\u4e00-\u9fa5])/g, '').replace(/\s+/g, ' ') : text;
      const cand = applyDetailBody({ ...r }, parseText);
      let changed = false;
      const cleanCandidateBuyer = cleanBuyer(cand.buyer || buyerFromText(parseText), { title: r.title, text: parseText });
      if (cleanCandidateBuyer && (!r.buyer || cleanCandidateBuyer.length > String(r.buyer).length)) { r.buyer = cleanCandidateBuyer; changed = true; }
      if (isUnknown(r.mineral)) {
        const mineral = deriveMineral(cand.mineral, { ...r, evidence: cand.evidence });
        if (!isUnknown(mineral)) { r.mineral = mineral; changed = true; }
      }
      if (isResult(r) && isUnknown(r.competitor) && cand.competitor && !isUnknown(cand.competitor) && VENDOR_RE.test(cand.competitor)) {
        r.competitor = cand.competitor; changed = true;
        if (r.bidStatus === '已中标') r.winner = cand.competitor;
      }
      if (isUnknown(r.amount) && cand.amount && !isUnknown(cand.amount)) { r.amount = cand.amount; changed = true; }
      if (!r.bidOpenDate && cand.bidOpenDate) { r.bidOpenDate = cand.bidOpenDate; changed = true; }
      if (!r.procurement && cand.procurement) { r.procurement = cand.procurement; changed = true; }
      if (changed) {
        r.evidence = evidenceSnippet(parseText);
        r.evidenceCapturedAt = new Date().toISOString();
        report.updated.push({ date: r.publishDate, title: r.title, before, after: { buyer: r.buyer, mineral: r.mineral, competitor: r.competitor, amount: r.amount, evidence: r.evidence.slice(0, 160) } });
      }
      report.fetched.push({ date: r.publishDate, title: r.title, status: changed ? 'updated' : 'no-change' });
    } catch (error) {
      report.fetched.push({ date: r.publishDate, title: r.title, status: 'error', error: error.message });
    }
  }

  // 4) 再跑一次规则归一兜底（例如 PDF 提取出的合同对手方与矿种）
  for (const r of kept) {
    const enriched = enrichRecordFields(r);
    r.buyer = enriched.buyer;
    r.mineral = enriched.mineral;
    if (isUnknown(r.amount)) {
      const amt = extractAmount([r.evidence, r.procurement].filter(Boolean).join(' '));
      if (amt) r.amount = amt.display;
    }
  }

  writeFileSync(FLAT, JSON.stringify(kept, null, 2) + '\n', 'utf8');
  mkdirSync('reports', { recursive: true });
  writeFileSync(REPORT, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(`清理 ${report.removed.length} 条非口径记录，保留 ${kept.length}/${data.length} 条平铺记录；字段更新 ${report.updated.length} 次；抓取 ${report.fetched.length} 页`);
  console.log('--- removed:');
  for (const r of report.removed) console.log(`  ${r.date} | ${r.title.slice(0, 64)}`);
  console.log('--- updated:');
  for (const u of report.updated) console.log(`  ${u.date} | ${u.title.slice(0, 40)} | ${JSON.stringify(u.before)} -> ${JSON.stringify(u.after)}`);
  console.log('--- fetched:');
  for (const f of report.fetched) console.log(`  ${f.date} | ${f.status}${f.error ? ' ' + f.error : ''} | ${String(f.title).slice(0, 44)}`);

  execFileSync(process.execPath, ['scripts/group_projects.mjs'], { stdio: 'inherit' });
}

main().catch(error => { console.error(error); process.exit(1); });
