import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../src/analysis.js';
import { enrichAnalysis } from '../src/enrich.js';

const collectedAt = '2026-12-02T20:00:00Z';
const basic = { complexName: '테스트아파트', complexNumber: 1, supplySpace: 115,
  supplySpaceName: '115A㎡', dongName: '101동', floorInfo: '10/20층', articleConfirmDate: '2026.12.03' };
const current = { generatedAt: collectedAt, failures: [], rows: [
  { ...basic, articleNumber: '1', dealPrice: 150000 },
  { ...basic, articleNumber: '2', dealPrice: 170000 },
] };
const complexes = [{ complexNumber: 1, complexName: '테스트아파트', region: '강남', collectionReady: true }];
const stats = { validCount: 2, lowest: { dealAmount: 120000 }, highest: { dealAmount: 200000 },
  latest: { dealAmount: 180000, directTrade: false }, recent90Median: 175000 };
const transactions = { generatedAt: collectedAt, reportDate: '2026-12-03', listingCollectedAt: collectedAt,
  analysisStatus: 'PARTIAL_MAPPING', rows: [{ complexNumber: 1, supplySpaceName: '115A㎡',
    exclusiveArea: 84.99, transactions: stats }], approvedSupplyTypeCount: 1,
  observedSupplyTypeCount: 1, transactionLastSyncedAt: collectedAt };
test('enrichment uses verified trades and ranks a tentative candidate without KB input', () => {
  const baseline = analyze({ current, complexes });
  const enriched = enrichAnalysis(baseline, { current, transactions,
    settings: { bargainDiscountThresholdPercent: 2 } });
  assert.equal(enriched.areaMinimums[0].recentTransactionDiscountPercent, -16.67);
  assert.equal(enriched.areaMinimums[0].historicalPricePositionPercent, 37.5);
  assert.equal(enriched.bargainCandidates.length, 1);
  assert.ok(enriched.bargainCandidates[0].score > 0);
  assert.ok(enriched.bargainCandidates[0].confidencePercent <= 100);
  assert.equal(enriched.regionRows.length, 2);
  assert.ok(!enriched.quality.issues.some((issue) => issue.code === 'KB_PARTIAL'));
  assert.ok(!('kb' in enriched.external));
});

test('stale external reports cannot produce a price comparison', () => {
  const baseline = analyze({ current, complexes });
  const stale = enrichAnalysis(baseline, { current, transactions: {
    ...transactions, generatedAt: '2026-12-01T20:00:00Z' } });
  assert.equal(stale.areaMinimums[0].transaction, null);
  assert.equal(stale.external.transactions, 'UNAVAILABLE');
});
