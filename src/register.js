import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { chromium } from 'playwright';

const ROOT = path.resolve(import.meta.dirname, '..');
const configPath = path.join(ROOT, 'complexes.json');
const limit = Number(process.env.REGISTER_LIMIT ?? 0);
const reRegisterReady = process.env.REREGISTER_READY === '1';

async function clickByExactText(page, text) {
  return page.evaluate((expected) => {
    const visible = (element) => {
      const style = getComputedStyle(element);
      const box = element.getBoundingClientRect();
      return style.visibility !== 'hidden' && style.display !== 'none' && box.width > 0 && box.height > 0;
    };
    const matches = [...document.querySelectorAll('button, a, li, div, span')]
      .filter((element) => element.textContent?.trim() === expected && visible(element));
    const target = matches.find((element) => element.matches('button, a'))
      ?? matches.map((element) => element.closest('button, a')).find(Boolean);
    if (!target) return false;
    target.click();
    return true;
  }, text);
}

async function registerComplex(page, complex) {
  const naverName = complex.naverComplexName ?? complex.complexName;
  const searchQuery = complex.searchQuery ?? complex.complexName;
  const input = page.getByPlaceholder(/단지, 주소, 지하철, 초등학교/).first();
  if (!(await input.isVisible())) {
    const searchButton = page.getByRole('button', { name: /단지, 주소, 지하철, 초등학교 검색/ }).first();
    await searchButton.waitFor({ state: 'visible', timeout: 10_000 });
    await searchButton.click();
  }
  await input.waitFor({ state: 'visible', timeout: 10_000 });
  await input.fill(searchQuery);
  await page.waitForTimeout(1_200);

  const result = page.locator('button').filter({ hasText: naverName }).first();
  await result.waitFor({ state: 'visible', timeout: 10_000 });
  await result.click();
  await page.getByRole('heading', { name: naverName, exact: true }).first()
    .waitFor({ state: 'visible', timeout: 20_000 });

  const articleTab = page.locator('a[role="tab"][href*="tab=article"]').first();
  const articleHref = await articleTab.getAttribute('href');
  const complexNumber = Number(articleHref?.match(/\/complexes\/(\d+)/)?.[1]);
  if (!Number.isFinite(complexNumber)) throw new Error('단지 번호를 찾지 못했습니다');

  const clickedArticleTab = await page.evaluate(() => {
    const tab = document.querySelector('a[role="tab"][href*="tab=article"]');
    if (!tab) return false;
    tab.click();
    return true;
  });
  if (!clickedArticleTab) throw new Error('매물 탭을 찾지 못했습니다');
  await page.getByRole('heading', { name: /매물\s*\d+\s*개/ })
    .waitFor({ state: 'visible', timeout: 20_000 });
  await page.waitForTimeout(700);

  return { complexNumber, pageUrl: page.url() };
}

async function main() {
  const config = JSON.parse(await fs.readFile(configPath, 'utf8'));
  const pending = config.filter((item) => item.enabled !== false
    && (item.collectionReady !== true || (reRegisterReady && item.complexName !== '마곡엠밸리1단지')));
  const targets = limit > 0 ? pending.slice(0, limit) : pending;
  if (!targets.length) {
    console.log('[OK] 등록 대기 단지가 없습니다');
    return;
  }

  let browser;
  try {
    browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
  } catch (error) {
    throw new Error('먼저 npm.cmd run browser로 수집용 Chrome을 실행하세요.', { cause: error });
  }
  const context = browser.contexts()[0];
  const page = context.pages().find((candidate) => candidate.url().startsWith('https://fin.land.naver.com/map'));
  if (!page) throw new Error('수집용 Chrome에서 네이버 부동산 지도 탭을 찾지 못했습니다');

  if (reRegisterReady) {
    for (const target of targets) target.collectionReady = false;
    await fs.writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`);
  }

  for (const target of targets) {
    try {
      const registered = await registerComplex(page, target);
      Object.assign(target, registered, { collectionReady: true });
      await fs.writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`);
      console.log(`[OK] ${target.complexName}: ${registered.complexNumber}`);
    } catch (error) {
      console.error(`[FAILED] ${target.complexName}: ${error.message}`);
    }
    await page.waitForTimeout(1_500);
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error.stack ?? error);
    process.exit(1);
  });
