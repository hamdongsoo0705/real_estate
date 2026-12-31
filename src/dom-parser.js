const PYEONG_PER_SQM = 0.3025;

export function areaRange(complex = {}) {
  return { minPyeong: Number(complex?.minPyeong ?? 30), maxPyeong: Number(complex?.maxPyeong ?? 39) };
}

export function isTargetSupplyArea(supplySpace, complex = {}) {
  const { minPyeong, maxPyeong } = areaRange(complex);
  const pyeong = Number(supplySpace) * PYEONG_PER_SQM;
  return Number.isFinite(pyeong) && pyeong >= minPyeong && pyeong < maxPyeong + 1;
}

export function koreanPriceToManwon(value) {
  const text = String(value ?? '').replaceAll(',', '').trim();
  const eok = Number(text.match(/([0-9.]+)억/)?.[1] ?? 0);
  const remainderText = text.replace(/[0-9.]+억/, '').match(/[0-9.]+/)?.[0];
  const remainder = Number(remainderText ?? 0);
  if (!eok && !remainder) return null;
  return Math.round(eok * 10_000 + remainder);
}

export function parseRenderedCard(card, complex) {
  const text = String(card.text ?? '').replace(/\u00a0/g, ' ').trim();
  const articleNumber = String(card.groupId || card.href || '').match(/(?:\/articles\/)?(\d+)$/)?.[1] ?? '';
  const priceText = text.match(/매매\s*([0-9.,]+억(?:\s*[0-9,]+)?|[0-9,]+만?)/)?.[1] ?? '';
  const supplyMatch = text.match(/([0-9]+(?:\.[0-9]+)?[A-Za-z0-9]*)㎡/);
  const supplySpaceName = supplyMatch?.[1] ?? '';
  const supplySpace = Number(supplySpaceName.match(/[0-9]+(?:\.[0-9]+)?/)?.[0]);
  const quoted = text.match(/["“]([^"”]+)["”]/)?.[1]?.trim() ?? '';

  return {
    complexName: complex.complexName,
    complexNumber: Number(complex.complexNumber),
    supplySpace: Number.isFinite(supplySpace) ? supplySpace : null,
    supplySpaceName: supplySpaceName ? `${supplySpaceName}㎡` : '',
    articleNumber,
    dealPrice: koreanPriceToManwon(priceText),
    dongName: text.match(/(?:단지\s+)?([0-9]+동)/)?.[1] ?? '',
    floorInfo: text.match(/((?:저|중|고|[0-9]+)\/[0-9]+층)/)?.[1]
      ?? text.match(/([0-9]+층)/)?.[1] ?? '',
    articleConfirmDate: text.match(/확인매물\s*([0-9]{4}\.[0-9]{2}\.[0-9]{2})/)?.[1] ?? '',
    exposureStartDate: '',
    articleFeatureDescription: quoted || card.realtorArticles?.find((item) => item.description)?.description || '',
    realtorCount: Number(text.match(/중개사\s*([0-9]+)곳/)?.[1] ?? 1),
    realtorArticles: card.realtorArticles ?? [],
    groupDetailStatus: card.groupId ? card.groupDetailStatus ?? 'uncollected' : 'not_grouped',
    groupDetailError: card.groupDetailError ?? null,
  };
}

export function selectRenderedListings(cards, complex, { limit = 3 } = {}) {
  const unique = new Map();
  for (const [index, card] of cards.entries()) {
    const row = parseRenderedCard(card, complex);
    if (row.supplySpace == null || row.dealPrice == null) continue;
    if (!isTargetSupplyArea(row.supplySpace, complex)) continue;
    // Only Naver's explicit representative ID proves that ads belong to the
    // same group. Price, building and floor range are not a home identity.
    const key = row.articleNumber ? `article:${row.articleNumber}` : `unidentified:${index}`;
    if (!unique.has(key)) unique.set(key, row);
  }

  const byArea = new Map();
  for (const row of unique.values()) {
    const key = row.supplySpaceName || String(row.supplySpace);
    if (!byArea.has(key)) byArea.set(key, []);
    byArea.get(key).push(row);
  }
  return [...byArea.entries()]
    .sort(([a], [b]) => Number.parseFloat(a) - Number.parseFloat(b) || a.localeCompare(b))
    .flatMap(([, rows]) => rows.sort((a, b) => a.dealPrice - b.dealPrice).slice(0, limit));
}
