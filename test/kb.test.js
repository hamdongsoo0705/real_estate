import test from 'node:test';
import assert from 'node:assert/strict';
import { extendKbTemplate, importKbCsv, latestKbPrices, parseCsv } from '../src/kb.js';
import { openStore } from '../src/molit/store.js';
import { buildKbReport } from '../src/kb-report.js';

const header = 'complexNumber,supplySpaceName,exclusiveArea,priceDate,generalPrice,lowerPrice,upperPrice,sourceUrl';
const mappings = [{ complexNumber: 100, supplySpaceName: '119A㎡', exclusiveArea: 84.99, status: 'APPROVED' }];

test('KB template adds verified types without replacing manually entered prices', () => {
  const manual = `${header}\n100,119A㎡,84.99,2026-12-01,200000,180000,,https://kbland.kr/\n`;
  const expanded = extendKbTemplate(manual, [...mappings,
    { complexNumber: 101, supplySpaceName: '120㎡', exclusiveArea: 85.1, status: 'APPROVED' }]);
  assert.equal(expanded.added, 1);
  assert.ok(expanded.csv.startsWith(manual));
  assert.match(expanded.csv, /101,120㎡,85\.1,,,,,\n/);
  assert.equal(extendKbTemplate(expanded.csv, [...mappings,
    { complexNumber: 101, supplySpaceName: '120㎡', exclusiveArea: 85.1 }]).added, 0);
});

test('KB CSV accepts quoted fields and imports validated prices idempotently', () => {
  assert.deepEqual(parseCsv('a,"b,c"\r\n1,2\r\n'), [['a', 'b,c'], ['1', '2']]);
  const db = openStore();
  try {
    const csv = `${header}\n100,119A㎡,84.99,2026-12-01,200000,180000,220000,https://kbland.kr/\n`;
    assert.equal(importKbCsv(db, csv, mappings, '2026-12-03'), 1);
    assert.equal(importKbCsv(db, csv, mappings, '2026-12-03'), 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM kb_prices').get().n, 1);
    assert.equal(latestKbPrices(db, '2026-12-03')[0].generalPrice, 200000);
  } finally { db.close(); }
});

test('KB import rejects mismatched area, malformed date and prices without changing stored data', () => {
  const db = openStore();
  try {
    const valid = `${header}\n100,119A㎡,84.99,2026-12-01,200000,180000,,\n`;
    importKbCsv(db, valid, mappings, '2026-12-03');
    for (const row of [
      '100,119A㎡,119,2026-12-02,200000,180000,,',
      '100,119A㎡,84.99,2026-02-30,200000,180000,,',
      '100,119A㎡,84.99,2026-12-02,180000,200000,,',
    ]) assert.throws(() => importKbCsv(db, `${header}\n${row}\n`, mappings, '2026-12-03'));
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM kb_prices').get().n, 1);
  } finally { db.close(); }
});

test('KB report separates missing, current, and stale prices', () => {
  const report = buildKbReport({ mappings: [
    mappings[0], { complexNumber: 101, supplySpaceName: '120㎡', exclusiveArea: 85 },
  ], prices: [{ complexNumber: 100, supplySpaceName: '119A㎡', priceDate: '2026-12-01',
    generalPrice: 200000, lowerPrice: 180000 }], reportDate: '2026-12-03', maxAgeDays: 10,
  generatedAt: '2026-12-03T00:00:00Z' });
  assert.equal(report.analysisStatus, 'PARTIAL');
  assert.equal(report.rows[0].status, 'CURRENT');
  assert.equal(report.rows[1].status, 'MISSING');
  assert.equal(buildKbReport({ mappings, prices: [{ complexNumber: 100, supplySpaceName: '119A㎡',
    priceDate: '2026-11-01' }], reportDate: '2026-12-03', maxAgeDays: 10,
  generatedAt: '2026-12-03T00:00:00Z' }).rows[0].status, 'STALE');
});
