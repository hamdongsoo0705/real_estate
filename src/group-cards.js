// Read only the cards currently rendered by Naver. A grouped card has one
// representative header and a direct child list of broker advertisements.
export const CARD_SELECTOR = 'li:has([data-testid="article-card-name"])';

export function snapshotCards(input) {
  return (Array.isArray(input) ? input : [input]).map((item) => {
  const button = item.querySelector(':scope > div > button[aria-expanded]');
  let groupId = '';
  try { groupId = String(JSON.parse(button?.getAttribute('data-nlog-params') ?? '{}').content_id ?? ''); }
  catch { /* A missing tracking attribute must not abort collection. */ }
  const header = item.querySelector(':scope > div');
  const inner = [...item.querySelectorAll(':scope > ul > li')]
    .filter((node) => node.querySelector('a[href*="/articles/"]'));
  const realtorArticles = inner.map((node) => {
    const href = node.querySelector('a[href*="/articles/"]')?.getAttribute('href') ?? '';
    const badges = [...node.querySelectorAll('li')].map((badge) => badge.textContent?.trim() ?? '');
    const priceText = node.querySelector('[class*="price"]')?.textContent?.trim() ?? '';
    const eok = priceText.match(/매매\s*([\d.]+)억(?:\s*([\d,]+))?/);
    const man = priceText.match(/매매\s*([\d,]+)만/);
    const dealPrice = eok ? Math.round(Number(eok[1]) * 10000 + Number((eok[2] ?? '0').replaceAll(',', '')))
      : man ? Number(man[1].replaceAll(',', '')) : null;
    return {
      articleNumber: href.match(/\/articles\/(\d+)/)?.[1] ?? null,
      articleUrl: href ? new URL(href, 'https://fin.land.naver.com').href : null,
      dealPriceText: priceText,
      dealPrice,
      description: node.querySelector('[class*="text-comment"]')?.textContent?.trim() ?? '',
      realtorName: node.querySelector('ul[class*="list-source"] > li:first-child')?.textContent?.trim() ?? '',
      articleConfirmDate: badges.join(' ').match(/확인매물\s*(\d{4}\.\d{2}\.\d{2})/)?.[1] ?? '',
      ownerConfirmed: Boolean(node.querySelector('li[class*="type-owner"]')),
    };
  });
  const href = groupId ? `/articles/${groupId}` : item.querySelector('a[href*="/articles/"]')?.getAttribute('href') ?? '';
  return { href, groupId, text: header?.innerText?.trim() ?? item.innerText?.trim() ?? '', realtorArticles };
  });
}

export async function expandVisibleGroup(page, groupId, expectedCount, { attempts = 2, timeoutMs = 4_000 } = {}) {
  const card = page.locator(`${CARD_SELECTOR}:has(button[data-nlog-params*="${groupId}"])`).first();
  const button = card.locator('button[aria-expanded]').first();
  let lastError = '';
  let best = null;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
    if (await button.getAttribute('aria-expanded').catch(() => '') !== 'true') {
      await button.click({ timeout: timeoutMs });
    }
    await page.waitForFunction((id) => {
      const target = [...document.querySelectorAll('button[aria-expanded]')]
        .find((node) => node.getAttribute('data-nlog-params')?.includes(`"content_id":"${id}"`));
      return target?.getAttribute('aria-expanded') === 'true'
        && target.closest('li')?.querySelector(':scope > ul > li a[href*="/articles/"]');
    }, groupId, { timeout: timeoutMs });
    const [snapshot] = await card.evaluate(snapshotCards);
    const complete = snapshot.realtorArticles.length >= expectedCount;
    const result = { ...snapshot, groupDetailStatus: complete ? 'complete' : 'partial',
      groupDetailError: complete ? null : `expected ${expectedCount}, rendered ${snapshot.realtorArticles.length}` };
    if (complete) return result;
    if (!best || result.realtorArticles.length > best.realtorArticles.length) best = result;
  } catch (error) {
    lastError = String(error.message ?? error).split('\n')[0];
  } finally {
    if (await button.getAttribute('aria-expanded').catch(() => '') === 'true') {
      await button.click({ timeout: 2_000 }).catch(() => {});
    }
  }
  }
  return best ?? { groupDetailStatus: 'failed', groupDetailError: lastError, realtorArticles: [] };
}
