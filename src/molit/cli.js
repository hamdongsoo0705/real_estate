import fs from 'node:fs/promises';
import path from 'node:path';
import { fetchMolitPage, fetchMolitPartition } from './api.js';
import { autoMode, monthsForMode, reportCutoff } from './dates.js';
import { hasSuccessfulPartition, openStore, recordFailure, replacePartition } from './store.js';

const root = path.resolve(import.meta.dirname, '../..');
const config = JSON.parse(await fs.readFile(path.join(root, 'molit-config.json'), 'utf8'));
const [action] = process.argv.slice(2);
const option = (name, fallback) => {
  const index = process.argv.indexOf(name);
  return index < 0 ? fallback : process.argv[index + 1];
};

async function probe() {
  const districtCode = '11500';
  const month = '202611';
  const page = await fetchMolitPage({ endpoint: config.endpoint, key: process.env.MOLIT_API_KEY,
    districtCode, month, pageNo: 1, numOfRows: 2, timeoutMs: config.requestTimeoutMs });
  console.log(JSON.stringify({ districtCode, month, totalCount: page.totalCount,
    returned: page.items.length, fieldNames: Object.keys(page.items[0] ?? {}),
    sample: ((item) => ({ aptNm: item.aptNm, aptSeq: item.aptSeq,
      dealYear: item.dealYear, dealMonth: item.dealMonth, dealDay: item.dealDay,
      dealAmount: item.dealAmount, excluUseAr: item.excluUseAr,
      cdealType: item.cdealType, cdealDay: item.cdealDay, dealingGbn: item.dealingGbn,
      jibun: item.jibun, sggCd: item.sggCd, umdCd: item.umdCd }))(page.items[0] ?? {}) }, null, 2));
}

async function sync() {
  const requestedMode = option('--mode', 'initial');
  const mode = requestedMode === 'auto' ? autoMode(config) : requestedMode;
  const maxPartitions = Number(option('--max-partitions', '0'));
  const cutoff = reportCutoff();
  const months = monthsForMode(mode, config, cutoff);
  const db = openStore(path.join(root, 'storage', 'molit.sqlite'));
  const summary = { startedAt: new Date().toISOString(), mode, cutoff, planned: config.districts.length * months.length,
    completed: 0, skipped: 0, failures: [] };
  try {
    let attempted = 0;
    for (const district of config.districts) {
      for (const month of months) {
        if (mode === 'initial' && hasSuccessfulPartition(db, district.code, month)) {
          summary.skipped += 1;
          continue;
        }
        if (maxPartitions > 0 && attempted >= maxPartitions) break;
        attempted += 1;
        try {
          const partition = await fetchMolitPartition({ endpoint: config.endpoint, key: process.env.MOLIT_API_KEY,
            districtCode: district.code, month, pageSize: config.pageSize,
            maxPages: config.maxPagesPerPartition, timeoutMs: config.requestTimeoutMs,
            delayMs: config.delayBetweenRequestsMs });
          const saved = replacePartition(db, partition);
          summary.completed += 1;
          console.log(`[OK] ${district.name}/${month}: ${partition.items.length} trades, ${partition.pages} page(s), replaced ${saved.previousCount}`);
        } catch (error) {
          recordFailure(db, district.code, month, error);
          summary.failures.push({ district: district.name, month, code: error.code ?? 'UNKNOWN', message: error.message });
          console.error(`[FAILED] ${district.name}/${month}: ${error.code ?? 'UNKNOWN'} ${error.message}`);
          if (error.fatal) throw error;
        }
        if (config.delayBetweenRequestsMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, config.delayBetweenRequestsMs));
        }
      }
      if (maxPartitions > 0 && attempted >= maxPartitions) break;
    }
  } finally {
    summary.finishedAt = new Date().toISOString();
    summary.status = summary.failures.length ? 'PARTIAL' : (maxPartitions > 0 ? 'LIMITED_TEST' : 'SUCCESS');
    await fs.mkdir(path.join(root, 'output'), { recursive: true });
    await fs.writeFile(path.join(root, 'output', 'molit-sync-status.json'), `${JSON.stringify(summary, null, 2)}\n`);
    db.close();
  }
  if (summary.failures.length) throw new Error(`${summary.failures.length} district-month partition(s) failed`);
  console.log(`[OK] MoLIT sync ${mode}: completed ${summary.completed}, skipped ${summary.skipped}, cutoff ${cutoff}`);
}

if (!process.env.MOLIT_API_KEY) throw new Error('MOLIT_API_KEY is missing');
if (action === 'probe') await probe();
else if (action === 'sync') await sync();
else throw new Error(`Unknown action: ${action}`);
