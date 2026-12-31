import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { chromium } from 'playwright';
import { areaRange, isTargetSupplyArea, parseRenderedCard, selectRenderedListings } from './dom-parser.js';
import { CARD_SELECTOR, snapshotCards, expandVisibleGroup } from './group-cards.js';
import { toCsv } from './csv.js';
import { parseSnapshot } from './molit/verify-snapshots.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const outDir = process.env.COLLECTOR_OUTPUT_DIR
  ? path.resolve(process.env.COLLECTOR_OUTPUT_DIR) : path.join(ROOT, 'output');
const PYEONG_PER_SQM = 0.3025;
async function openComplex(page, complex) {
  if (!complex.pageUrl) throw new Error('complexes.json에 pageUrl이 없습니다');
  if (page.url() !== complex.pageUrl) {
    await page.goto(complex.pageUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  }

  const heading = page.getByRole('heading', {
    name: complex.naverComplexName ?? complex.complexName,
    exact: true,
  }).first();
  await heading.waitFor({ state: 'visible', timeout: 30_000 });
  await page.getByRole('heading', { name: /매물\s*\d+\s*개/ })
    .waitFor({ state: 'visible', timeout: 30_000 });
}

async function renderedCards(page) {
  return page.locator(CARD_SELECTOR).evaluateAll(snapshotCards);
}

async function collectVisibleCards(page, collected, detailStats, complex) {
  const visible = await renderedCards(page);
  for (const card of visible) {
    const key = card.groupId || card.href || card.text;
    if (!key || collected.has(key)) continue;
    const row = parseRenderedCard(card, { complexNumber: 0, complexName: '' });
    let enriched = card;
    if (card.groupId && isTargetSupplyArea(row.supplySpace, complex)) {
      if (detailStats.cache.has(card.groupId)) enriched = detailStats.cache.get(card.groupId);
      else {
        detailStats.groupCount += 1;
        const result = await expandVisibleGroup(page, card.groupId, row.realtorCount);
        enriched = { ...card, realtorArticles: result.realtorArticles,
          groupDetailStatus: result.groupDetailStatus, groupDetailError: result.groupDetailError };
        if (result.groupDetailStatus === 'complete') detailStats.expandedCount += 1;
        else detailStats.failedCount += 1;
        detailStats.articleCount += result.realtorArticles.length;
        detailStats.cache.set(card.groupId, enriched);
        console.log(`[GROUP] ${card.groupId}: ${result.groupDetailStatus} ${result.realtorArticles.length}/${row.realtorCount}${result.groupDetailError ? ` (${result.groupDetailError})` : ''}`);
      }
    }
    collected.set(key, enriched);
  }
  return visible;
}

async function openCheckboxFilter(page, buttonId, labelPrefix) {
  const button = page.locator(`button#${buttonId}`).first();
  if (!await button.isVisible().catch(() => false)) {
    throw new Error(`${buttonId} 필터 버튼을 찾지 못했습니다`);
  }
  // React mounts the checkbox layer only after the chip is opened.
  let options = page.locator(`label[for^="${labelPrefix}"]`);
  for (let attempt = 1; attempt <= 3
    && !await options.first().isVisible().catch(() => false); attempt += 1) {
    if (attempt > 1) {
      await page.keyboard.press('Escape').catch(() => {});
      await page.waitForTimeout(250);
    }
    await button.click();
    options = page.locator(`label[for^="${labelPrefix}"]`);
    if (await options.first().waitFor({ state: 'visible', timeout: 4_000 })
      .then(() => true).catch(() => false)) break;
  }
  if (!await options.first().isVisible().catch(() => false)) {
    throw new Error(`${buttonId} 필터 항목을 열지 못했습니다`);
  }
  return { button, options };
}

async function selectSaleOnly(page) {
  const currentButton = page.locator('button#거래유형').first();
  if (await currentButton.isVisible().catch(() => false)
    && (await currentButton.innerText()).trim() === '매매') {
    return;
  }
  const { button } = await openCheckboxFilter(page, '거래유형', '거래유형-checkbox-');
  const sale = page.locator('label[for="거래유형-checkbox-A1"]');
  if (!String(await sale.getAttribute('class')).includes('is-checked')) await sale.click();

  for (const code of ['B1', 'B2', 'B3']) {
    const option = page.locator(`label[for="거래유형-checkbox-${code}"]`);
    if (await option.count()
      && String(await option.getAttribute('class')).includes('is-checked')) {
      await option.click();
      await page.waitForTimeout(200);
    }
  }
  await button.click();
  await page.waitForTimeout(800);
}

async function targetAreaGroups(page, { minPyeong = 30, maxPyeong = 39 } = {}) {
  const { button, options } = await openCheckboxFilter(page, '면적', '면적-checkbox-');
  const optionCount = await options.count();
  const groups = new Map();
  for (let index = 0; index < optionCount; index += 1) {
    const option = options.nth(index);
    const text = await option.innerText();
    const sqm = Number(text.match(/^([0-9]+(?:\.[0-9]+)?)[A-Za-z0-9]*㎡/)?.[1]);
    if (!Number.isFinite(sqm)) continue;
    const pyeong = sqm * PYEONG_PER_SQM;
    if (pyeong >= minPyeong && pyeong < maxPyeong + 1) {
      const id = await option.getAttribute('for');
      const numericArea = Math.floor(sqm);
      if (id) {
        if (!groups.has(numericArea)) groups.set(numericArea, []);
        groups.get(numericArea).push(id);
      }
    }
  }
  await button.click();
  return [...groups.entries()].sort(([a], [b]) => a - b);
}

async function setAreaOption(page, id, shouldCheck) {
  const option = page.locator(`label[for="${id}"]`);
  const isChecked = String(await option.getAttribute('class')).includes('is-checked');
  if (isChecked === shouldCheck) return;

  // The map can overlap the filter visually. Trigger the label's normal DOM
  // click so the selection does not depend on its viewport position.
  await option.evaluate((label) => label.click());
  let updated = isChecked;
  for (let attempt = 0; attempt < 10; attempt += 1) {
    await page.waitForTimeout(200);
    updated = String(await option.getAttribute('class')).includes('is-checked');
    if (updated === shouldCheck) break;
  }
  if (updated !== shouldCheck) throw new Error(`Area filter did not update: ${id}`);
}

async function selectAreaGroup(page, targetIds) {
  const wanted = new Set(targetIds);
  const { button, options } = await openCheckboxFilter(page, '면적', '면적-checkbox-');
  const optionCount = await options.count();
  const states = [];
  for (let index = 0; index < optionCount; index += 1) {
    const option = options.nth(index);
    const id = await option.getAttribute('for');
    const text = await option.innerText();
    if (!/^([0-9]+(?:\.[0-9]+)?)[A-Za-z0-9]*㎡/.test(text)) continue;
    const shouldCheck = wanted.has(id);
    const isChecked = String(await option.getAttribute('class')).includes('is-checked');
    states.push({ id, shouldCheck, isChecked });
  }

  const mismatches = states.filter(({ shouldCheck, isChecked }) => shouldCheck !== isChecked);
  if (mismatches.length > wanted.size + 1) {
    // Clearing dozens of options one by one is very slow because every click
    // refreshes the listing. Toggle 전체면적 to select all, then clear all,
    // and enable only the desired area types.
    await setAreaOption(page, '면적-checkbox-0', true);
    await page.waitForTimeout(700);
    await setAreaOption(page, '면적-checkbox-0', false);
    await page.waitForTimeout(700);
    for (const id of wanted) {
      await setAreaOption(page, id, true);
    }
  } else {
    for (const { id, shouldCheck } of mismatches) {
      await setAreaOption(page, id, shouldCheck);
    }
  }
  await page.waitForTimeout(700);
  const verify = async () => options.evaluateAll((labels, desired) => labels
    .filter((label) => /^면적-checkbox-/.test(label.htmlFor) && label.htmlFor !== '면적-checkbox-0')
    .filter((label) => label.control?.checked !== desired.includes(label.htmlFor))
    .map((label) => label.htmlFor), [...wanted]);
  let incorrect = await verify();
  for (let attempt = 0; attempt < 2 && incorrect.length; attempt += 1) {
    for (const id of incorrect) await setAreaOption(page, id, wanted.has(id));
    await page.waitForTimeout(700);
    incorrect = await verify();
  }
  if (incorrect.length) throw new Error(`Area filter did not match requested types: ${incorrect.join(', ')}`);
  await button.click();
  await page.waitForTimeout(800);
}

async function selectLowestPriceSort(page) {
  const priceSort = page.locator('label[for="filterOrder2"]').first();
  if (!await priceSort.isVisible().catch(() => false)) {
    const cards = await renderedCards(page);
    if (!cards.length) throw new Error('가격순 정렬 버튼과 매물 목록을 모두 찾지 못했습니다');
    const first = cards[0]?.href || cards[0]?.text || '';
    return { beforeFirst: first, afterFirst: first, unavailable: true };
  }

  const before = await renderedCards(page);
  const beforeFirst = before[0]?.href || before[0]?.text || '';
  const currentLabel = await priceSort.innerText();
  if (/낮은\s*가격순/.test(currentLabel)) {
    return { beforeFirst, afterFirst: beforeFirst, alreadySelected: true };
  }
  const priceInput = page.locator('#filterOrder2');
  const waitUntil = async (predicate, timeoutMs = 5_000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await predicate()) return true;
      await page.waitForTimeout(250);
    }
    return false;
  };

  // Entering price sort from ranking selects the high-price direction first.
  // Wait for the radio state instead of assuming the UI finishes in one second.
  const isPriceSelected = () => priceInput.evaluate((input) => input.checked).catch(() => false);
  if (!await isPriceSelected()) {
    await priceSort.click();
    if (!await waitUntil(isPriceSelected)) {
      throw new Error('가격순 정렬 선택이 적용되지 않았습니다');
    }
  }
  if (!/낮은\s*가격순/.test(await priceSort.innerText())) {
    await priceSort.click();
    await waitUntil(async () => /낮은\s*가격순/.test(await priceSort.innerText()), 8_000);
  }
  const selectedLabel = await priceSort.innerText();
  if (!/낮은\s*가격순/.test(selectedLabel)) {
    throw new Error(`낮은 가격순 정렬을 확인하지 못했습니다: ${selectedLabel}`);
  }

  // A selected sort can keep the same first listing. Waiting for the article
  // list itself, followed by a short stabilization delay, is more reliable
  // than requiring the first card to change.
  await page.locator(CARD_SELECTOR)
    .first().waitFor({ state: 'visible', timeout: 30_000 });
  await page.waitForTimeout(1_000);
  const after = await renderedCards(page);
  if (!after.length) throw new Error('가격순 정렬 후 매물 목록이 비었습니다');

  return { beforeFirst, afterFirst: after[0]?.href || after[0]?.text || '' };
}

async function scrollArticleList(page, detailStats, complex) {
  const cardSelector = CARD_SELECTOR;
  const collected = new Map();
  let previousCount = -1;
  let stagnantRounds = 0;
  let reachedBottomRounds = 0;

  // Start at the top because Naver preserves the list scroll position while
  // switching complexes in the same map page.
  await page.locator(cardSelector).first().evaluate((card) => {
    let node = card.parentElement;
    while (node) {
      const style = getComputedStyle(node);
      if (node.scrollHeight > node.clientHeight + 20
        && /(auto|scroll)/.test(style.overflowY)) {
        node.scrollTop = 0;
        return;
      }
      node = node.parentElement;
    }
  });
  await page.waitForTimeout(500);

  for (let round = 0; round < 60; round += 1) {
    await collectVisibleCards(page, collected, detailStats, complex);

    stagnantRounds = collected.size === previousCount ? stagnantRounds + 1 : 0;
    previousCount = collected.size;

    const scroll = await page.locator(cardSelector).first().evaluate((card) => {
      let node = card.parentElement;
      while (node) {
        const style = getComputedStyle(node);
        if (node.scrollHeight > node.clientHeight + 20
          && /(auto|scroll)/.test(style.overflowY)) {
          const before = node.scrollTop;
          const distance = Math.max(Math.floor(node.clientHeight * 0.8), 600);
          node.scrollTop = Math.min(node.scrollTop + distance, node.scrollHeight);
          return {
            before,
            after: node.scrollTop,
            clientHeight: node.clientHeight,
            scrollHeight: node.scrollHeight,
            atBottom: node.scrollTop + node.clientHeight >= node.scrollHeight - 5,
          };
        }
        node = node.parentElement;
      }
      return null;
    });

    if (!scroll) {
      // Some list versions render every loaded card without an inner scrolling
      // element. Price sorting still makes the first cards the cheapest.
      break;
    }
    reachedBottomRounds = scroll.atBottom ? reachedBottomRounds + 1 : 0;
    if ((reachedBottomRounds >= 3 && stagnantRounds >= 3) || stagnantRounds >= 8) break;
    await page.waitForTimeout(scroll.atBottom ? 1_000 : 250);
  }

  return [...collected.values()];
}

async function collectComplex(page, complex) {
  await openComplex(page, complex);
  await page.locator(CARD_SELECTOR)
    .first().waitFor({ state: 'visible', timeout: 30_000 });
  await page.waitForTimeout(1_000);
  await selectSaleOnly(page);
  const snapshot = parseSnapshot(await page.content().catch(() => ''));
  const naverAddress = snapshot ? { name: snapshot.name, legalDongCode: snapshot.legalDongCode,
    jibun: snapshot.jibun } : null;
  const range = areaRange(complex);
  const areaGroups = await targetAreaGroups(page, range);
  if (!areaGroups.length) {
    console.log(`[OK] ${complex.complexNumber}: no ${range.minPyeong}-${range.maxPyeong} pyeong supply area, selected 0 listings`);
    return { rows: [], candidates: [], coverage: { complexNumber: Number(complex.complexNumber), observedCards: 0, capped: false, naverAddress } };
  }
  const cardMap = new Map();
  const detailStats = { groupCount: 0, expandedCount: 0, failedCount: 0, articleCount: 0, cache: new Map() };
  const capturePage = async () => {
    const map = new Map();
    await collectVisibleCards(page, map, detailStats, complex);
    return [...map.values()];
  };
  let sortChanged = false;
  const addCards = (cards) => {
    for (const card of cards) {
      const key = card.groupId || card.href || card.text;
      if (key) cardMap.set(key, card);
    }
  };

  // The current list renders only 30 cards at a time. Scroll that list before
  // deciding whether the combined result is complete.
  await selectAreaGroup(page, areaGroups.flatMap(([, ids]) => ids));
  const hasCombinedCards = await page.locator(CARD_SELECTOR)
    .first().waitFor({ state: 'visible', timeout: 5_000 })
    .then(() => true)
    .catch(() => false);
  if (!hasCombinedCards) {
    console.log(`[OK] ${complex.complexNumber}: target areas have no sale listings, selected 0 listings`);
    return { rows: [], candidates: [], coverage: { complexNumber: Number(complex.complexNumber), observedCards: 0, capped: false, naverAddress } };
  }
  const combinedSort = await selectLowestPriceSort(page);
  sortChanged ||= combinedSort.beforeFirst !== combinedSort.afterFirst;
  const combinedFirstPageCards = await renderedCards(page);
  const combinedCards = combinedFirstPageCards.length >= 30
    ? await scrollArticleList(page, detailStats, complex)
    : await capturePage();
  addCards(combinedCards);
  const combinedRows = selectRenderedListings(combinedCards, complex);
  const combinedCounts = new Map();
  for (const row of combinedRows) {
    const area = Math.floor(row.supplySpace);
    combinedCounts.set(area, (combinedCounts.get(area) ?? 0) + 1);
  }
  const mayBeCapped = combinedCards.length >= 145
    || (combinedFirstPageCards.length >= 30 && combinedCards.length <= 30);
  console.log(`[INFO] ${complex.complexNumber}: combined first-page ${combinedCards.length}, ${mayBeCapped ? 'capped' : 'complete'}`);

  if (mayBeCapped) {
    for (const [numericArea, areaIds] of areaGroups) {
      const existing = combinedCounts.get(numericArea) ?? 0;
      if (existing >= 3) continue;
      await selectAreaGroup(page, areaIds);
      const hasCards = await page.locator(CARD_SELECTOR)
        .first().waitFor({ state: 'visible', timeout: 5_000 })
        .then(() => true)
        .catch(() => false);
      if (!hasCards) {
        console.log(`[INFO] ${complex.complexNumber} ${numericArea}㎡: no sale listings`);
        continue;
      }
      const sortState = await selectLowestPriceSort(page);
      sortChanged ||= sortState.beforeFirst !== sortState.afterFirst;
      const firstPageCards = await renderedCards(page);
      const firstPageSelected = selectRenderedListings(firstPageCards, complex)
        .filter((row) => Math.floor(row.supplySpace) === numericArea).length;
      const areaCards = firstPageCards.length >= 30 && firstPageSelected < 3
        ? await scrollArticleList(page, detailStats, complex)
        : await capturePage();
      addCards(areaCards);
      console.log(`[INFO] ${complex.complexNumber} ${numericArea}㎡: supplemental ${firstPageCards.length}, candidates ${firstPageSelected}`);
    }
  }
  const cards = [...cardMap.values()];
  if (!cards.length) throw new Error('화면에서 매물 카드를 찾지 못했습니다');
  const rows = selectRenderedListings(cards, complex);
  const cardByArticle = new Map();
  for (const card of cards) {
    const row = parseRenderedCard(card, complex);
    if (row.articleNumber) cardByArticle.set(row.articleNumber, card);
  }
  const collectedAt = new Date().toISOString();
  const candidates = selectRenderedListings(cards, complex, { limit: Infinity }).map((row) => {
    const card = cardByArticle.get(row.articleNumber);
    const exclusiveArea = Number(card?.text?.match(/전용\s*([0-9]+(?:\.[0-9]+)?)/)?.[1]);
    return {
      ...row,
      region: complex.region ?? null,
      exclusiveArea: Number.isFinite(exclusiveArea) ? exclusiveArea : null,
      articleUrl: card?.href ? new URL(card.href, 'https://fin.land.naver.com').href : null,
      collectedAt,
      sourceText: card?.text ?? '',
    };
  });
  console.log(`[OK] ${complex.complexNumber}: areas ${areaGroups.length}, accumulated ${cards.length}, price-sort ${sortChanged ? 'changed' : 'stable'}, selected ${rows.length} listings`);
  return { rows, candidates, coverage: { complexNumber: Number(complex.complexNumber), observedCards: cards.length,
    candidateCount: candidates.length, capped: mayBeCapped, naverAddress,
    groupDetails: { groupCount: detailStats.groupCount, expandedCount: detailStats.expandedCount,
      failedCount: detailStats.failedCount, articleCount: detailStats.articleCount } } };
}

async function main() {
  await fs.mkdir(outDir, { recursive: true });
  const allConfigured = JSON.parse(await fs.readFile(path.join(ROOT, 'complexes.json'), 'utf8'))
    .filter((item) => item.enabled !== false);
  const onlyComplexName = process.env.ONLY_COMPLEX_NAME?.trim();
  const configured = onlyComplexName
    ? allConfigured.filter((item) => item.complexName === onlyComplexName)
    : allConfigured;
  const complexes = configured.filter((item) => item.collectionReady === true && item.pageUrl);
  console.log(`[INFO] configured ${configured.length}, collection-ready ${complexes.length}, pending ${configured.length - complexes.length}`);
  if (!complexes.length) throw new Error('수집 준비가 완료된 단지가 없습니다');
  let browser;
  try {
    browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
  } catch (error) {
    throw new Error('수집용 Chrome에 연결할 수 없습니다. 먼저 npm.cmd run browser를 실행하세요.', { cause: error });
  }
  const context = browser.contexts()[0];
  const pages = context.pages();
  const page = pages.find((candidate) => candidate.url().startsWith('https://fin.land.naver.com/map'));
  if (!page) throw new Error('수집용 Chrome에서 네이버 부동산 지도 탭을 찾지 못했습니다');
  const failures = [];
  const rows = [];
  const candidates = [];
  const coverage = [];

  // Retain the last valid collection before latest.json is replaced. Each
  // timestamp is unique, so a same-day rerun remains reproducible.
  try {
    const prior = JSON.parse(await fs.readFile(path.join(outDir, 'latest.json'), 'utf8'));
    if (prior.generatedAt && Array.isArray(prior.rows) && !prior.failures?.length) {
      const historyDir = path.join(outDir, 'history');
      await fs.mkdir(historyDir, { recursive: true });
      const stem = prior.generatedAt.replace(/[:.]/g, '-');
      await fs.writeFile(path.join(historyDir, `${stem}.json`), `${JSON.stringify(prior)}\n`, { flag: 'wx' }).catch((error) => {
        if (error.code !== 'EEXIST') throw error;
      });
      const priorCandidates = await fs.readFile(path.join(outDir, 'candidates.json'), 'utf8').catch(() => null);
      if (priorCandidates) {
        await fs.writeFile(path.join(historyDir, `${stem}.candidates.json`), priorCandidates, { flag: 'wx' }).catch((error) => {
          if (error.code !== 'EEXIST') throw error;
        });
      }
    }
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn(`[WARN] prior snapshot could not be archived: ${error.message}`);
  }

  for (const complex of complexes) {
    try {
      const result = await collectComplex(page, complex);
      rows.push(...result.rows);
      candidates.push(...result.candidates);
      coverage.push(result.coverage);
    } catch (error) {
      const failure = { complexNumber: complex.complexNumber, error: String(error.message ?? error) };
      failures.push(failure);
      console.error(`[FAILED] ${complex.complexNumber}: ${failure.error}`);
      await page.screenshot({ path: path.join(outDir, `failure-${complex.complexNumber}.png`), fullPage: true })
        .catch(() => {});
      await fs.writeFile(path.join(outDir, `failure-${complex.complexNumber}.html`), await page.content())
        .catch(() => {});
    }
    await page.waitForTimeout(1_500);
  }
  let outputRows = rows;
  let outputFailures = failures;
  let outputCandidates = candidates;
  let outputCoverage = coverage;
  if (onlyComplexName) {
    try {
      const previous = JSON.parse(await fs.readFile(path.join(outDir, 'latest.json'), 'utf8'));
      const targetNumbers = new Set(complexes.map((item) => Number(item.complexNumber)));
      const validNumbers = new Set(allConfigured.map((item) => Number(item.complexNumber)));
      outputRows = [
        ...(previous.rows ?? []).filter((row) => validNumbers.has(Number(row.complexNumber))
          && !targetNumbers.has(Number(row.complexNumber))),
        ...rows,
      ];
      outputFailures = [
        ...(previous.failures ?? []).filter((failure) => validNumbers.has(Number(failure.complexNumber))
          && !targetNumbers.has(Number(failure.complexNumber))),
        ...failures,
      ];
      const oldCandidates = JSON.parse(await fs.readFile(path.join(outDir, 'candidates.json'), 'utf8'));
      outputCandidates = [
        ...(oldCandidates.rows ?? []).filter((row) => validNumbers.has(Number(row.complexNumber))
          && !targetNumbers.has(Number(row.complexNumber))),
        ...candidates,
      ];
      outputCoverage = [
        ...(oldCandidates.coverage ?? []).filter((item) => validNumbers.has(Number(item.complexNumber))
          && !targetNumbers.has(Number(item.complexNumber))),
        ...coverage,
      ];
    } catch {
      // A missing prior report simply makes this run the new baseline.
    }
  }

  const generatedAt = new Date().toISOString();
  await fs.writeFile(path.join(outDir, 'latest.json'), `${JSON.stringify({ collectionSchemaVersion: 2,
    generatedAt, rows: outputRows, failures: outputFailures }, null, 2)}\n`);
  await fs.writeFile(path.join(outDir, 'latest.csv'), toCsv(outputRows));
  await fs.writeFile(path.join(outDir, 'candidates.json'), `${JSON.stringify({ collectionSchemaVersion: 2,
    generatedAt, scope: onlyComplexName ? 'partial_merge' : 'full_run', coverage: outputCoverage,
    rows: outputCandidates }, null, 2)}\n`);

  // This is a dedicated collector Chrome. Closing the CDP browser after the
  // files are written lets the scheduled PowerShell job continue to publish.
  await Promise.race([
    browser.close(),
    new Promise((resolve) => setTimeout(() => {
      console.warn('[WARN] collector Chrome close timed out after 10 seconds; continuing to publish');
      resolve();
    }, 10_000)),
  ]).catch((error) => {
    console.warn(`[WARN] collector Chrome did not close cleanly: ${error.message ?? error}`);
  });

  await fs.writeFile(path.join(outDir, 'failures.json'), `${JSON.stringify({ generatedAt, failures }, null, 2)}\n`);
  if (failures.length) {
    throw new Error(`${failures.length} complex(es) failed; see output/failures.json`);
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error.stack ?? error);
    process.exit(1);
  });
