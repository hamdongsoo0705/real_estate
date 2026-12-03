import fs from 'node:fs';
import path from 'node:path';
import { openStore } from './molit/store.js';
import { latestKbPrices } from './kb.js';
import { kstDate } from './analysis.js';

const root = path.resolve(import.meta.dirname, '..');

export function buildKbReport({ mappings, prices, reportDate, maxAgeDays, generatedAt }) {
  const byType = new Map(prices.map((row) => [`${row.complexNumber}|${row.supplySpaceName}`, row]));
  const rows = mappings.map((mapping) => {
    const value = byType.get(`${mapping.complexNumber}|${mapping.supplySpaceName}`) ?? null;
    const ageDays = value ? Math.round((Date.parse(`${reportDate}T00:00:00Z`)
      - Date.parse(`${value.priceDate}T00:00:00Z`)) / 86400000) : null;
    return { complexNumber: mapping.complexNumber, supplySpaceName: mapping.supplySpaceName,
      exclusiveArea: mapping.exclusiveArea, priceDate: value?.priceDate ?? null,
      generalPrice: value?.generalPrice ?? null, lowerPrice: value?.lowerPrice ?? null,
      upperPrice: value?.upperPrice ?? null, sourceUrl: value?.sourceUrl ?? null,
      ageDays, status: !value ? 'MISSING' : ageDays > maxAgeDays ? 'STALE' : 'CURRENT' };
  });
  const currentCount = rows.filter((row) => row.status === 'CURRENT').length;
  return { schemaVersion: 1, generatedAt, reportDate, timezone: 'Asia/Seoul',
    source: 'KB부동산 수동 확인 CSV', updateMethod: 'manual_csv', maxAgeDays,
    analysisStatus: currentCount === 0 ? 'MISSING_OR_STALE'
      : currentCount === rows.length ? 'SUCCESS' : 'PARTIAL',
    approvedTypeCount: rows.length, currentTypeCount: currentCount,
    kbPriceDate: prices.length ? [...prices].map((row) => row.priceDate).sort().at(-1) : null,
    warnings: currentCount < rows.length ? [`${rows.length}개 검증 타입 중 유효한 KB 시세는 ${currentCount}개입니다.`] : [],
    rows };
}

function main() {
  const config = JSON.parse(fs.readFileSync(path.join(root, 'kb-config.json'), 'utf8'));
  const mappings = JSON.parse(fs.readFileSync(path.join(root, 'molit-mappings.json'), 'utf8')).mappings;
  const reportDate = kstDate(new Date().toISOString());
  const db = openStore(path.join(root, 'storage', 'molit.sqlite'));
  try {
    const prices = latestKbPrices(db, reportDate);
    const report = buildKbReport({ mappings, prices, reportDate, maxAgeDays: config.maxAgeDays,
      generatedAt: new Date().toISOString() });
    fs.mkdirSync(path.join(root, 'output'), { recursive: true });
    fs.writeFileSync(path.join(root, 'output', 'kb_prices.json'), `${JSON.stringify(report, null, 2)}\n`);
    console.log(`[OK] KB prices: ${report.currentTypeCount}/${report.approvedTypeCount} current`);
  } finally { db.close(); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) main();
