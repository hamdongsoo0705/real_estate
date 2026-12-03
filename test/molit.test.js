import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchMolitPartition, parseMolitPage } from '../src/molit/api.js';
import { autoMode, monthsForMode, reportCutoff } from '../src/molit/dates.js';
import { hasSuccessfulPartition, openStore, replacePartition } from '../src/molit/store.js';
import { compareAskToTrades, mappedTradeStats, summarizeTrades } from '../src/molit/stats.js';
import { validateMapping } from '../src/molit/import-mappings.js';
import { suggestComplexes } from '../src/molit/review.js';
import { parseSnapshot, verifiedMappings } from '../src/molit/verify-snapshots.js';

const trade = (amount, extra = {}) => ({ aptNm: '테스트아파트', aptSeq: '11500-1',
  sggCd: '11500', umdCd: '10100', umdNm: '테스트동', jibun: '1',
  dealYear: '2020', dealMonth: '1', dealDay: '2', dealAmount: String(amount),
  excluUseAr: '84.99', floor: '10', cdealType: '', cdealDay: '', dealingGbn: '중개거래', ...extra });

function xml(items, pageNo, totalCount) {
  const one = (item) => `<item>${Object.entries(item).map(([key, value]) => `<${key}>${value}</${key}>`).join('')}</item>`;
  return `<response><header><resultCode>000</resultCode><resultMsg>OK</resultMsg></header><body>`
    + `<items>${items.map(one).join('')}</items><numOfRows>2</numOfRows><pageNo>${pageNo}</pageNo>`
    + `<totalCount>${totalCount}</totalCount></body></response>`;
}

test('official XML result code 000 and full pagination preserve identical real trades', async () => {
  const pages = [xml([trade(100000), trade(100000)], 1, 3), xml([trade(120000)], 2, 3)];
  const fetched = await fetchMolitPartition({ endpoint: 'https://example.test/api', key: 'secret',
    districtCode: '11500', month: '202001', pageSize: 2, delayMs: 0,
    fetchImpl: async (url) => new Response(pages[Number(url.searchParams.get('pageNo')) - 1]) });
  assert.equal(fetched.items.length, 3);
  assert.equal(fetched.pages, 2);
  const db = openStore();
  try {
    replacePartition(db, fetched);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM transactions').get().n, 3);
    assert.equal(hasSuccessfulPartition(db, '11500', '202001'), true);
    replacePartition(db, fetched);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM transactions').get().n, 3);
  } finally { db.close(); }
});

test('partial API failure and invalid replacement leave the last complete partition untouched', async () => {
  const db = openStore();
  const original = { districtCode: '11500', month: '202001', items: [trade(100000)], expected: 1, pages: 1 };
  try {
    replacePartition(db, original);
    await assert.rejects(fetchMolitPartition({ endpoint: 'https://example.test/api', key: 'secret',
      districtCode: '11500', month: '202001', pageSize: 2, delayMs: 0,
      fetchImpl: async (url) => {
        if (url.searchParams.get('pageNo') === '2') throw new Error('network failed');
        return new Response(xml([trade(110000), trade(120000)], 1, 3));
      } }), /Network error/);
    assert.throws(() => replacePartition(db, { ...original, items: [trade(0)] }), /dealAmount/);
    assert.equal(db.prepare('SELECT deal_amount AS amount FROM transactions').get().amount, 100000);
  } finally { db.close(); }
});

test('cancellation, correction and direct-trade filtering recompute low and high', () => {
  const db = openStore();
  const mapping = { status: 'APPROVED', districtCode: '11500', aptSeq: '11500-1', exclusiveArea: 84.99 };
  try {
    replacePartition(db, { districtCode: '11500', month: '202001', items: [
      trade(100000, { cdealType: 'O', cdealDay: '20.02.01' }),
      trade(120000, { dealDay: '3', dealingGbn: '직거래' }),
      trade(140000, { dealDay: '4' }),
    ], expected: 3, pages: 1 });
    let stats = mappedTradeStats(db, mapping, '2020-01-31');
    assert.equal(stats.lowest.dealAmount, 120000);
    assert.equal(stats.highest.dealAmount, 140000);
    assert.equal(stats.excludingDirect.validCount, 1);
    assert.equal(stats.excludingDirect.lowest.dealAmount, 140000);
    assert.equal(stats.dataStartDate, '2020-01-03');
    assert.equal(compareAskToTrades(110000, stats).historicalPricePositionPercent, -50);
    replacePartition(db, { districtCode: '11500', month: '202001', items: [
      trade(100000, { cdealType: 'O', cdealDay: '20.02.01' }),
      trade(130000, { dealDay: '3', dealingGbn: '직거래' }),
      trade(140000, { dealDay: '4' }),
    ], expected: 3, pages: 1 });
    stats = mappedTradeStats(db, mapping, '2020-01-31');
    assert.equal(stats.lowest.dealAmount, 130000);
    assert.equal(stats.validCount, 2);
    assert.equal(mappedTradeStats(db, { ...mapping, status: 'UNVERIFIED' }, '2020-01-31'), null);
  } finally { db.close(); }
});

test('date windows use the prior KST contract date', () => {
  assert.equal(reportCutoff(new Date('2026-12-02T20:00:00Z')), '2026-12-02');
  const config = { startMonth: '202001', dailyMonths: 3, monthlyMonths: 12, fullSyncMonths: [1, 4, 7, 10] };
  assert.deepEqual(monthsForMode('daily', config, '2026-12-02'), ['202610', '202611', '202612']);
  assert.equal(monthsForMode('initial', config, '2026-12-02').length, 84);
  assert.equal(autoMode(config, new Date('2026-12-31T15:00:00Z')), 'full');
  const stats = summarizeTrades([], '2026-12-02');
  assert.equal(stats.lowest, null);
  assert.equal(compareAskToTrades(200000, stats).historicalPricePositionPercent, null);
});

test('API page mismatch is rejected', () => {
  assert.throws(() => parseMolitPage(xml([trade(100000)], 2, 1), 1), /pagination/);
});

test('name candidates stay unverified and approved area mappings require location and both exclusive areas', () => {
  const candidates = suggestComplexes([{ complexNumber: 100, complexName: '테스트아파트', region: '마곡' }], [
    { districtCode: '11500', aptSeq: '11500-1', aptName: '테스트아파트', tradeCount: 3 },
  ]);
  assert.equal(candidates[0].status, 'UNVERIFIED');
  assert.equal(candidates[0].candidates[0].nameMatch, 'EXACT');
  const db = openStore();
  try {
    replacePartition(db, { districtCode: '11500', month: '202001', items: [trade(100000)], expected: 1, pages: 1 });
    const mapping = { complexNumber: 100, supplySpaceName: '119A㎡', districtCode: '11500',
      aptSeq: '11500-1', legalDongCode: '1150010100', jibun: '1',
      exclusiveArea: 84.99, naverExclusiveArea: 84.99, status: 'APPROVED', evidence: '주소와 전용면적 확인' };
    const complexes = [{ complexNumber: 100 }];
    const latest = [{ complexNumber: 100, supplySpaceName: '119A㎡' }];
    assert.equal(validateMapping(db, mapping, complexes, latest), true);
    assert.throws(() => validateMapping(db, { ...mapping, naverExclusiveArea: 119 }, complexes, latest), /areas differ/);
    assert.throws(() => validateMapping(db, { ...mapping, jibun: '2' }, complexes, latest), /not found/);
    assert.throws(() => validateMapping(db, { ...mapping, status: 'UNVERIFIED' }, complexes, latest), /approval/);
  } finally { db.close(); }
});

test('snapshot verification requires apartment name, address, and one exact exclusive area', () => {
  const html = '<script>\\"result\\":{\\"name\\":\\"테스트아파트\\",'
    + '\\"address\\":{\\"legalDivisionNumber\\":\\"1150010100\\",\\"jibun\\":\\"1\\"}'
    + '</script><li data-testid="article-card-summary">119A㎡ (전용84.99A)</li>';
  const snapshot = parseSnapshot(html);
  assert.equal(snapshot.legalDongCode, '1150010100');
  assert.deepEqual([...snapshot.areas.get('119A㎡')], [84.99]);
  const db = openStore();
  try {
    replacePartition(db, { districtCode: '11500', month: '202001', items: [trade(100000)], expected: 1, pages: 1 });
    const complexes = [{ complexNumber: 100, complexName: '테스트아파트' }];
    const latest = [{ complexNumber: 100, supplySpaceName: '119A㎡' }];
    const matched = verifiedMappings(db, complexes, latest, new Map([[100, snapshot]]), 0.05);
    assert.equal(matched.mappings.length, 1);
    const wrongAddress = { ...snapshot, jibun: '2' };
    assert.equal(verifiedMappings(db, complexes, latest, new Map([[100, wrongAddress]]), 0.05).mappings.length, 0);
  } finally { db.close(); }
});
