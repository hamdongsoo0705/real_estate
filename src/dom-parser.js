const PYEONG_PER_SQM = 0.3025;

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
  const articleNumber = String(card.href ?? '').match(/\/articles\/(\d+)/)?.[1] ?? '';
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
    articleFeatureDescription: quoted,
    realtorCount: Number(text.match(/중개사\s*([0-9]+)곳/)?.[1] ?? 1),
  };
}

export function selectRenderedListings(cards, complex, { minPyeong = 30, maxPyeong = 39, limit = 3 } = {}) {
  const unique = new Map();
  for (const card of cards) {
    const row = parseRenderedCard(card, complex);
    if (row.supplySpace == null || row.dealPrice == null) continue;
    const pyeong = row.supplySpace * PYEONG_PER_SQM;
    if (pyeong < minPyeong || pyeong >= maxPyeong + 1) continue;
    // Expanded representative groups contain one link per realtor. Treat
    // listings with the same visible representative attributes as one group.
    const representativeKey = [
      row.supplySpaceName || row.supplySpace,
      row.dealPrice,
      row.dongName,
      row.floorInfo,
    ].join('|');
    if (!unique.has(representativeKey)) unique.set(representativeKey, row);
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
