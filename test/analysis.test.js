import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze, classifyTenant, compareListings, kstDate, listingKey } from '../src/analysis.js';
import { buildWorkbook } from '../src/xlsx.js';

const base = { complexName: '테스트아파트', complexNumber: 1, supplySpace: 115,
  supplySpaceName: '115A㎡', dongName: '101동', floorInfo: '10/20층', articleConfirmDate: '2026.12.03', realtorCount: 1 };
const row = (articleNumber, dealPrice, extra = {}) => ({ ...base, articleNumber, dealPrice, ...extra });

test('KST date handles the UTC day boundary', () => {
  assert.equal(kstDate('2026-12-02T20:03:07Z'), '2026-12-03');
  assert.equal(kstDate('2026-12-03T14:59:59Z'), '2026-12-03');
  assert.equal(kstDate('2026-12-03T15:00:00Z'), '2026-12-04');
});

test('same article price changes and missing article fallback are explicit', () => {
  const previous = [row('10', 350000), row('20', 320000), row('', 330000)];
  const current = [row('10', 300000), row('20', 340000), row('', 330000), row('30', 310000)];
  const result = compareListings(current, previous);
  assert.equal(result.priceDown[0].change, -50000);
  assert.equal(result.priceUp[0].change, 20000);
  assert.deepEqual(result.appeared.map((item) => item.articleNumber), ['30']);
  assert.equal(result.missing.length, 0);
  assert.match(listingKey(row('', 330000)), /^fallback:/);
});

test('tenant wording distinguishes negation and extracts stated deposit only', () => {
  const yes = classifyTenant('전세안고 매매. 보증금 10억 5,000 만기 2027.10.31');
  assert.equal(yes.classification, '확정 표현');
  assert.equal(yes.deposit, 105000);
  assert.equal(yes.leaseExpiry, '2027-10-31');
  assert.equal(classifyTenant('전세안고 불가').classification, '부정 표현');
  assert.equal(classifyTenant('다른 매물 전세끼고 가능').classification, '다른 매물 광고 가능성');
  assert.equal(classifyTenant('일반 매매'), null);
});

test('observed type lows and tentative bargains preserve external missing values', () => {
  const current = { generatedAt: '2026-12-02T20:00:00Z', failures: [], rows: [row('10', 300000), row('20', 310000)] };
  const previous = { generatedAt: '2026-12-01T20:00:00Z', failures: [], rows: [row('10', 320000), row('20', 340000)] };
  const candidate = { generatedAt: current.generatedAt, scope: 'full_run', rows: [
    row('10', 300000, { articleFeatureDescription: '전세안고 보증금 10억', exclusiveArea: 84.9 }),
    row('20', 310000), row('30', 340000),
  ] };
  const result = analyze({ current, previous, candidates: candidate, complexes: [
    { complexNumber: 1, complexName: '테스트아파트', region: '강남', enabled: true, collectionReady: true },
  ], settings: { minSecondPriceDiscountPercent: 2 } });
  assert.equal(result.areaMinimums[0].lowestDealPrice, 300000);
  assert.equal(result.areaMinimums[0].observedListingCount, 3);
  assert.equal(result.areaMinimums[0].lowestChange, -20000);
  assert.equal(result.tenantCandidates[0].requiredCapital, 200000);
  assert.equal(result.bargainCandidates.length, 0);
  assert.equal(result.tenantBargainCandidates.length, 1);
  assert.ok(!('kbLowerDiscountPercent' in result.tenantBargainCandidates[0]));
  assert.equal(result.quality.fullInventoryVerified, false);
  const workbook = buildWorkbook(result);
  assert.equal(workbook.readUInt32LE(0), 0x04034b50);
  assert.ok(workbook.length > 2000);
});

test('a wider current candidate scope does not label prior top-three omissions as new listings', () => {
  const current = { generatedAt: '2026-12-02T20:00:00Z', failures: [], rows: [row('10', 300000)] };
  const previous = { generatedAt: '2026-12-01T20:00:00Z', failures: [], rows: [row('10', 310000)] };
  const candidates = { generatedAt: current.generatedAt, scope: 'full_run', rows: [
    row('10', 300000), row('20', 320000),
  ] };
  const result = analyze({ current, previous, candidates, complexes: [] });
  assert.equal(result.summary.appearedCount, null);
  assert.equal(result.changes.appeared.length, 0);
  assert.equal(result.changes.comparisonScopeMatches, false);
  assert.equal(result.changes.priceDown.length, 1);
});

test('a new collection schema suppresses misleading appeared and missing counts', () => {
  const previous = { generatedAt: '2026-12-01T20:00:00Z', rows: [row('10', 310000)] };
  const current = { collectionSchemaVersion: 2, generatedAt: '2026-12-02T20:00:00Z',
    rows: [row('10', 300000), row('20', 320000)] };
  const oldCandidates = { generatedAt: previous.generatedAt, scope: 'full_run', rows: previous.rows };
  const candidates = { generatedAt: current.generatedAt, scope: 'full_run', rows: current.rows };
  const result = analyze({ current, previous, candidates, previousCandidates: oldCandidates });
  assert.equal(result.summary.appearedCount, null);
  assert.equal(result.summary.priceDownCount, 1);
  assert.ok(result.quality.issues.some((issue) => issue.code === 'INCOMPARABLE_LISTING_SCOPE'));
});

test('complete partial merge retains wider candidates and labels its scope', () => {
  const current = { generatedAt: '2026-12-03T03:00:00Z', failures: [], rows: [row('10', 300000)] };
  const candidates = { generatedAt: current.generatedAt, scope: 'partial_merge',
    coverage: [{ complexNumber: 1 }], rows: [row('10', 300000), row('20', 320000)] };
  const complexes = [{ complexNumber: 1, complexName: '테스트아파트', region: '강남',
    enabled: true, collectionReady: true }];
  const result = analyze({ current, candidates, complexes });
  assert.equal(result.scope, 'observed_candidates_partial_merge');
  assert.equal(result.summary.currentObservedCount, 2);
  assert.ok(result.quality.issues.some((issue) => issue.code === 'PARTIAL_MERGE'));
  assert.equal(analyze({ current, candidates: { ...candidates, coverage: [] }, complexes }).scope, 'top3_only');
});
