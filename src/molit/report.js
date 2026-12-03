import fs from 'node:fs';
import path from 'node:path';
import { openStore } from './store.js';
import { compareAskToTrades, mappedTradeStats } from './stats.js';
import { reportCutoff } from './dates.js';
import { kstDate } from '../analysis.js';

const root = path.resolve(import.meta.dirname, '../..');
const config = JSON.parse(fs.readFileSync(path.join(root, 'molit-config.json'), 'utf8'));

function main() {
  const db = openStore(path.join(root, 'storage', 'molit.sqlite'));
  try {
    const cutoff = reportCutoff();
    const reportDate = new Date(Date.parse(`${cutoff}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
    const mappings = db.prepare(`SELECT complex_number AS complexNumber,
      supply_space_name AS supplySpaceName, district_code AS districtCode,
      apt_seq AS aptSeq, exclusive_area AS exclusiveArea, status, evidence
      FROM area_mappings`).all();
    const listings = JSON.parse(fs.readFileSync(path.join(root, 'output', 'latest.json'), 'utf8'));
    const syncStatus = JSON.parse(fs.readFileSync(path.join(root, 'output', 'molit-sync-status.json'), 'utf8'));
    const listingFresh = kstDate(listings.generatedAt) === reportDate;
    const transactionFresh = syncStatus.status === 'SUCCESS' && syncStatus.cutoff === cutoff
      && kstDate(syncStatus.finishedAt) === reportDate;
    const observedTypeCount = new Set(listings.rows.map((item) => `${item.complexNumber}|${item.supplySpaceName}`)).size;
    const rows = mappings.map((mapping) => {
      const transactions = mappedTradeStats(db, mapping, cutoff, config.areaToleranceSqm);
      const asking = listings.rows.filter((item) => item.complexNumber === mapping.complexNumber
        && item.supplySpaceName === mapping.supplySpaceName && Number(item.dealPrice) > 0)
        .sort((a, b) => a.dealPrice - b.dealPrice)[0] ?? null;
      return { ...mapping, currentAskMinimum: asking ? {
        dealPrice: asking.dealPrice, articleNumber: asking.articleNumber,
        articleConfirmDate: asking.articleConfirmDate } : null,
      transactions,
      comparison: transactions && asking && listingFresh && transactionFresh
        ? compareAskToTrades(asking.dealPrice, transactions) : null };
    });
    const sync = db.prepare(`SELECT COUNT(DISTINCT district_code || '-' || contract_month) AS partitionCount,
      MAX(attempted_at) AS lastSyncedAt FROM transaction_sync_history WHERE status='SUCCESS'`).get();
    const mappedObservedCount = rows.filter((row) => row.currentAskMinimum).length;
    const result = { schemaVersion: 1, generatedAt: new Date().toISOString(),
      reportDate,
      timezone: 'Asia/Seoul', transactionPeriodStart: '2020-01-01', transactionPeriodEnd: cutoff,
      transactionLastSyncedAt: sync.lastSyncedAt, successfulPartitionCount: sync.partitionCount,
      listingCollectedAt: listings.generatedAt,
      observedSupplyTypeCount: observedTypeCount, approvedSupplyTypeCount: mappedObservedCount,
      analysisStatus: !listingFresh || !transactionFresh ? 'STALE_INPUT'
        : mappedObservedCount === observedTypeCount ? 'SUCCESS'
          : mappedObservedCount ? 'PARTIAL_MAPPING' : 'MAPPING_REQUIRED',
      warnings: [
        ...(!listingFresh ? ['네이버 수집본이 KST 리포트 당일 생성되지 않아 현재 호가 비교를 중단했습니다.'] : []),
        ...(!transactionFresh ? ['국토부 증분 갱신이 KST 리포트 당일 완수되지 않아 현재 호가 비교를 중단했습니다.'] : []),
        ...(mappedObservedCount < observedTypeCount ? [`관측된 ${observedTypeCount}개 공급타입 중 ${mappedObservedCount}개만 실거래 단지·면적 매핑이 검증됐습니다.`] : []),
        ...(mappedObservedCount ? [] : ['승인된 단지·전용면적 매핑이 없어 가격 비교를 생성하지 않았습니다.']),
      ],
      rows };
    fs.mkdirSync(path.join(root, 'output'), { recursive: true });
    fs.writeFileSync(path.join(root, 'output', 'transaction_summary.json'), `${JSON.stringify(result, null, 2)}\n`);
    console.log(`[OK] ${sync.partitionCount} partitions; ${rows.filter((row) => row.transactions).length} approved area mappings`);
  } finally { db.close(); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) main();
