import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { chromium } from 'playwright';
import { CARD_SELECTOR, snapshotCards, expandVisibleGroup } from '../src/group-cards.js';
import { selectRenderedListings } from '../src/dom-parser.js';
import { toCsv } from '../src/csv.js';
import { classifyTenant, classifyListingTenant } from '../src/tenant.js';
import { analyze } from '../src/analysis.js';

const complex = { complexNumber: 634, complexName: '올림픽선수기자촌', region: '송파',
  enabled: true, collectionReady: true };
const at = '2026-12-30T00:00:00Z';
const execFileAsync = promisify(execFile);
const base = { complexName: complex.complexName, complexNumber: 634, supplySpace: 112,
  supplySpaceName: '112㎡', dongName: '110동', floorInfo: '고/24층', realtorCount: 19 };
const grouped = { ...base, articleNumber: '2670815180', dealPrice: 238000,
  articleFeatureDescription: '', groupDetailStatus: 'complete', realtorArticles: [
    { realtorName: '중개사 A', articleNumber: '2670815180', description: '34,전세7.7억 .배관포함올수리.전...' },
    { realtorName: '중개사 B', articleNumber: '2670815181', description: '34 배관포함올수리 지분20.83 무주택자 전세안고' },
  ] };

test('TC01–TC03 and TC09: grouped ad evidence produces tenant, 77,000만원 deposit and 161,000만원 difference without forced bargain', () => {
  const lowest = { ...base, articleNumber: 'low', dealPrice: 237500, realtorCount: 1 };
  const result = analyze({ current: { generatedAt: at, rows: [lowest, grouped], failures: [] },
    candidates: { generatedAt: at, scope: 'full_run', rows: [lowest, grouped], coverage: [
      { complexNumber: 634, groupDetails: { groupCount: 1, expandedCount: 1, failedCount: 0, articleCount: 2 } },
    ] }, complexes: [complex] });
  const tenant = result.tenantCandidates.find((row) => row.articleNumber === '2670815180');
  assert.equal(tenant.classification, '확정 표현');
  assert.equal(tenant.deposit, 77000);
  assert.equal(tenant.requiredCapital, 161000);
  assert.equal(tenant.depositConfidence, 'cross_ad');
  assert.equal(tenant.evidence.length, 2);
  assert.equal(result.tenantBargainCandidates.length, 0);
  assert.equal(result.quality.groupDetails.individualAdsCollected, 2);
});

test('TC02: supported deposit spellings parse to 77,000만원; unrelated sums do not', () => {
  for (const phrase of ['전세7.7억', '전세 7.7억', '전세금 7억 7000',
    '전세보증금 7억 7천만원', '보증금 77000만원', '전세 7억7천', '전세 7억 7000만원']) {
    assert.equal(classifyTenant(phrase)?.deposit, 77000, phrase);
  }
  assert.equal(classifyTenant('대지지분 20.83 대출금 7억 근저당 5억'), null);
  assert.equal(classifyTenant('예상 전세 7.7억').depositType, '예상 전세가');
  assert.equal(classifyTenant('전세7.7억안고').classification, '확정 표현');
  assert.equal(classifyListingTenant({ ...grouped, realtorArticles: [
    { description: '예상 전세 7.7억' }, { description: '전세안고 가능' },
  ] }).deposit, null);
});

test('TC04: grouping retains each ad and independent homes with same visible price, building and floor', () => {
  const cards = [
    { href: '/articles/2670815180', groupId: '2670815180', text: '올림픽선수기자촌 110동 매매 23억 8,000 재건축112㎡ 고/24층 중개사 2곳에서 등록했어요',
      groupDetailStatus: 'complete', realtorArticles: grouped.realtorArticles },
    { href: '/articles/another', text: '올림픽선수기자촌 110동 매매 23억 8,000 재건축112㎡ 고/24층' },
  ];
  const rows = selectRenderedListings(cards, complex, { limit: Infinity });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].realtorArticles.length, 2);
});

test('TC05–TC06: negative, conflicting status and conflicting deposit stay unconfirmed', () => {
  assert.equal(classifyTenant('전세안고 불가').classification, '부정 표현');
  const opposed = classifyListingTenant({ ...grouped, realtorArticles: [
    { realtorName: 'A', description: '전세안고 보증금 7.7억' },
    { realtorName: 'B', description: '전세안고 불가' },
  ] });
  assert.equal(opposed.classification, '상충 정보');
  assert.equal(opposed.deposit, null);
  assert.equal(classifyListingTenant({ ...grouped, realtorArticles: [
    { realtorName: 'A', description: '전세안고 가능' },
    { realtorName: 'B', description: '전세안고 불가' },
  ] }).classification, '상충 정보');
  const amounts = classifyListingTenant({ ...grouped, realtorArticles: [
    { realtorName: 'A', description: '전세안고 보증금 7.7억' },
    { realtorName: 'B', description: '전세안고 보증금 8억' },
  ] });
  assert.equal(amounts.classification, '상충 정보');
  assert.equal(amounts.deposit, null);
});

test('TC07–TC08: failed group is marked for review while single listings retain normal behavior', () => {
  const failed = { ...grouped, groupDetailStatus: 'failed', realtorArticles: [] };
  assert.equal(classifyListingTenant(failed).classification, '상세정보 미수집');
  assert.equal(classifyListingTenant({ ...grouped, groupDetailStatus: 'partial', realtorArticles: [
    { realtorName: 'A', description: '전세안고' },
  ] }).classification, '상세정보 미수집');
  assert.equal(classifyListingTenant({ ...base, realtorCount: 1, articleFeatureDescription: '일반 매매' }), null);
  const result = analyze({ current: { generatedAt: at, rows: [failed], failures: [] },
    candidates: { generatedAt: at, scope: 'full_run', rows: [failed], coverage: [
      { complexNumber: 634, groupDetails: { groupCount: 1, expandedCount: 0, failedCount: 1, articleCount: 0 } },
    ] }, complexes: [complex] });
  assert.equal(result.quality.groupDetails.expandedFailure, 1);
  assert.equal(result.tenantReviewCandidates.length, 1);
  assert.equal(result.tenantCandidates.length, 0);
});

test('lease expiry keeps month precision and advert provenance', () => {
  for (const phrase of ['2027년 12월 만기', '27년 12월 만기', '2027.12 만기']) {
    assert.equal(classifyTenant(`전세안고 ${phrase}`).leaseExpiry, '2027-12');
    assert.equal(classifyTenant(`전세안고 ${phrase}`).leaseExpiryPrecision, 'month');
  }
  assert.equal(classifyTenant('전세안고 2028년 3월 전세만기').leaseExpiry, '2028-03');
  assert.equal(classifyTenant('전세안고 임대차 종료 2028-03-15').leaseExpiry, '2028-03-15');
  assert.equal(classifyTenant('28년4월까지 전세안고').leaseExpiry, '2028-04');
});

test('TC10: screen-shaped fixture expands and captures individual broker ads', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(await fs.readFile(new URL('./fixtures/olympic-group.html', import.meta.url), 'utf8'));
    const before = await page.locator(CARD_SELECTOR).evaluateAll(snapshotCards);
    assert.equal(before[0].groupId, '2670815180');
    assert.equal(before[0].realtorArticles.length, 0);
    const expanded = await expandVisibleGroup(page, '2670815180', 2, { attempts: 1, timeoutMs: 1_000 });
    assert.equal(expanded.groupDetailStatus, 'complete');
    assert.equal(expanded.realtorArticles.length, 2);
    assert.equal(expanded.realtorArticles[0].description.includes('전세7.7억'), true);
    assert.equal(expanded.realtorArticles[0].dealPrice, 238000);
    assert.equal(expanded.realtorArticles[1].articleNumber, '2670815181');
    assert.equal(classifyListingTenant({ ...grouped, realtorArticles: expanded.realtorArticles }).deposit, 77000);
    await page.setContent('<li data-sentry-component="ArticleCard"><div><span data-testid="article-card-name">단지</span><button aria-expanded="false" data-nlog-params=\'{"content_id":"123"}\'>매물목록 펼치기</button></div></li>');
    const failed = await expandVisibleGroup(page, '123', 2, { attempts: 1, timeoutMs: 150 });
    assert.equal(failed.groupDetailStatus, 'failed');
  } finally { await browser.close(); }
});

test('TC10: fixture-derived collection produces Excel, tenant output and verified manifest hashes', async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'naver-tenant-e2e-'));
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(await fs.readFile(new URL('./fixtures/olympic-group.html', import.meta.url), 'utf8'));
    const [card] = await page.locator(CARD_SELECTOR).evaluateAll(snapshotCards);
    const expanded = await expandVisibleGroup(page, card.groupId, 2, { attempts: 1, timeoutMs: 1_000 });
    const [parsed] = selectRenderedListings([{ ...card, ...expanded }], complex);
    const row = { ...parsed, articleUrl: `https://fin.land.naver.com/articles/${parsed.articleNumber}`,
      region: '송파', exclusiveArea: 83.06, sourceText: card.text };
    const latest = { generatedAt: at, failures: [], rows: [row] };
    const candidates = { generatedAt: at, scope: 'full_run', rows: [row], coverage: [
      { complexNumber: 634, groupDetails: { groupCount: 1, expandedCount: 1, failedCount: 0, articleCount: 2 } },
    ] };
    await fs.writeFile(path.join(temp, 'latest.json'), `${JSON.stringify(latest)}\n`);
    await fs.writeFile(path.join(temp, 'latest.csv'), toCsv(latest.rows));
    await fs.writeFile(path.join(temp, 'candidates.json'), `${JSON.stringify(candidates)}\n`);
    await execFileAsync(process.execPath, [new URL('../src/analyze.js', import.meta.url).pathname.replace(/^\//, '')], {
      env: { ...process.env, COLLECTOR_OUTPUT_DIR: temp, ALLOW_STALE_ANALYSIS: '1' },
    });
    const tenant = JSON.parse(await fs.readFile(path.join(temp, 'tenant_candidates.json')));
    assert.equal(tenant.rows[0].deposit, 77000);
    assert.equal(tenant.rows[0].requiredCapital, 161000);
    const manifest = JSON.parse(await fs.readFile(path.join(temp, 'report_manifest.json')));
    for (const [name, digest] of Object.entries(manifest.files)) {
      const actual = crypto.createHash('sha256').update(await fs.readFile(path.join(temp, name))).digest('hex');
      assert.equal(actual, digest, name);
    }
    assert.ok((await fs.stat(path.join(temp, 'daily_report.xlsx'))).size > 2_000);
  } finally {
    await browser.close();
    await fs.rm(temp, { recursive: true, force: true });
  }
});
