import { compareAskToTrades } from './molit/stats.js';
import { areaKey, classifyTenant, kstDate } from './analysis.js';

const key = (row) => `${row.complexNumber}|${row.supplySpaceName}`;
const percent = (numerator, denominator) => denominator > 0
  ? Math.round(numerator / denominator * 10000) / 100 : null;

export function enrichAnalysis(base, { current, candidates, transactions, kb, settings = {} }) {
  const result = structuredClone(base);
  const reportDate = base.reportDateKst;
  const tradeUsable = transactions?.reportDate === reportDate
    && transactions.listingCollectedAt === current.generatedAt
    && ['PARTIAL_MAPPING', 'SUCCESS'].includes(transactions.analysisStatus)
    && kstDate(transactions.generatedAt) === reportDate;
  const kbUsable = kb?.reportDate === reportDate && kstDate(kb.generatedAt) === reportDate;
  const tradeMap = new Map((tradeUsable ? transactions.rows : []).map((row) => [key(row), row]));
  const kbMap = new Map((kbUsable ? kb.rows : []).filter((row) => row.status === 'CURRENT')
    .map((row) => [key(row), row]));
  const candidateMatches = candidates?.generatedAt === current.generatedAt
    && base.scope.startsWith('observed_candidates') && Array.isArray(candidates.rows);
  const observedRows = candidateMatches ? candidates.rows : current.rows;

  function enrich(row) {
    const trade = tradeMap.get(key(row)) ?? null;
    const kbPrice = kbMap.get(key(row)) ?? null;
    const actual = trade?.transactions?.validCount ? trade.transactions : null;
    const tradeComparison = actual ? compareAskToTrades(Number(row.dealPrice), actual) : null;
    return { ...row, exclusiveArea: row.exclusiveArea ?? trade?.exclusiveArea ?? null,
      transaction: actual, transactionComparison: tradeComparison,
      kbPrice: kbPrice ? { generalPrice: kbPrice.generalPrice, lowerPrice: kbPrice.lowerPrice,
        upperPrice: kbPrice.upperPrice, priceDate: kbPrice.priceDate, sourceUrl: kbPrice.sourceUrl } : null,
      kbGeneralDiscountPercent: kbPrice ? percent(row.dealPrice - kbPrice.generalPrice, kbPrice.generalPrice) : null,
      kbLowerDiscountPercent: kbPrice ? percent(row.dealPrice - kbPrice.lowerPrice, kbPrice.lowerPrice) : null,
      recentTransactionDiscountPercent: tradeComparison?.currentAskDiscountToRecentPercent ?? null,
      recent90DayMedianDiscountPercent: tradeComparison?.currentAskDiscountToRecent90MedianPercent ?? null,
      historicalPricePositionPercent: tradeComparison?.historicalPricePositionPercent ?? null };
  }

  result.areaMinimums = result.areaMinimums.map((row) => enrich({ ...row, dealPrice: row.lowestDealPrice }));
  result.tenantCandidates = result.tenantCandidates.map(enrich);
  const tenantByKey = new Map(result.tenantCandidates.map((row) => [
    `${row.complexNumber}|${row.articleNumber || `${row.supplySpaceName}|${row.dongName}|${row.floorInfo}|${row.dealPrice}`}`, row]));
  result.tenantBargainCandidates = result.tenantBargainCandidates.map((row) => tenantByKey.get(
    `${row.complexNumber}|${row.articleNumber || `${row.supplySpaceName}|${row.dongName}|${row.floorInfo}|${row.dealPrice}`}`) ?? enrich(row));

  const areaGroups = new Map();
  for (const row of observedRows) {
    const area = areaKey(row);
    if (!areaGroups.has(area)) areaGroups.set(area, []);
    areaGroups.get(area).push(row);
  }
  const weights = settings.bargainWeights ?? { kbLower: 5, recentTrade: 4, recent90Median: 3,
    secondPrice: 2, previousLowDrop: 1 };
  const threshold = Number(settings.bargainDiscountThresholdPercent ?? 2);
  const totalWeight = Object.values(weights).reduce((sum, value) => sum + Number(value), 0);
  const bargains = [];
  for (const area of result.areaMinimums) {
    const lead = areaGroups.get(areaKey(area))?.sort((a, b) => a.dealPrice - b.dealPrice)[0];
    if (!lead || classifyTenant(lead.articleFeatureDescription || lead.sourceText)) continue;
    const row = enrich({ ...lead, region: area.region });
    const secondPriceDiscountPercent = area.secondLowestDealPrice == null ? null
      : percent(area.secondLowestDealPrice - row.dealPrice, area.secondLowestDealPrice);
    const previousLowestDropPercent = area.lowestChangePercent == null ? null : -area.lowestChangePercent;
    const signals = [
      ['KB 하위평균가', row.kbLowerDiscountPercent == null ? null : -row.kbLowerDiscountPercent, weights.kbLower],
      ['최근 실거래', row.recentTransactionDiscountPercent == null ? null : -row.recentTransactionDiscountPercent, weights.recentTrade],
      ['최근 90일 실거래 중앙값', row.recent90DayMedianDiscountPercent == null ? null : -row.recent90DayMedianDiscountPercent, weights.recent90Median],
      ['차순위 호가', secondPriceDiscountPercent, weights.secondPrice],
      ['직전 최저호가', previousLowestDropPercent, weights.previousLowDrop],
    ].filter(([, value]) => value != null && Number.isFinite(value));
    const positive = signals.filter(([, value]) => value >= threshold);
    if (!positive.length) continue;
    const availableWeight = signals.reduce((sum, [, , weight]) => sum + Number(weight), 0);
    const score = Math.round(signals.reduce((sum, [, value, weight]) => sum
      + Math.max(0, Math.min(value, 20)) * Number(weight), 0) / availableWeight * 5 * 100) / 100;
    const confidence = Math.round(availableWeight / totalWeight * 100);
    bargains.push({ ...row, secondPriceDiscountPercent, previousLowestDropPercent,
      score, confidencePercent: confidence, status: '잠정 후보',
      reasons: positive.map(([name, value]) => `${name} 대비 ${value}% 낮음`),
      cautions: [
        ...(/^(?:저|1\/|1층)/.test(row.floorInfo ?? '') ? ['저층 또는 1층'] : []),
        ...(!candidateMatches ? ['상위 3개 매물 관측 범위'] : []),
        ...(row.transaction?.latest?.directTrade ? ['최근 실거래가 직거래'] : []),
      ] });
  }
  result.bargainCandidates = bargains.sort((a, b) => b.score - a.score
    || b.confidencePercent - a.confidencePercent || a.dealPrice - b.dealPrice).slice(0, 10);
  result.summary.bargainCandidateCount = result.bargainCandidates.length;
  result.regionRows = current.rows.map((row) => enrich({ ...row,
    region: observedRows.find((item) => item.complexNumber === row.complexNumber)?.region
      ?? result.areaMinimums.find((item) => item.complexNumber === row.complexNumber)?.region ?? null }));
  result.external = { transactions: tradeUsable ? transactions.analysisStatus : 'UNAVAILABLE',
    transactionLastSyncedAt: tradeUsable ? transactions.transactionLastSyncedAt : null,
    approvedTransactionTypeCount: tradeUsable ? transactions.approvedSupplyTypeCount : 0,
    kb: kbUsable ? kb.analysisStatus : 'UNAVAILABLE', kbPriceDate: kbUsable ? kb.kbPriceDate : null,
    currentKbTypeCount: kbUsable ? kb.currentTypeCount : 0 };
  result.quality.externalData = result.external;
  if (!tradeUsable) result.quality.issues.push({ code: 'MOLIT_UNAVAILABLE', message: '당일 실거래 분석 파일이 없거나 갱신되지 않았습니다.' });
  else if (transactions.approvedSupplyTypeCount < transactions.observedSupplyTypeCount) {
    result.quality.issues.push({ code: 'MOLIT_PARTIAL_MAPPING',
      message: `${transactions.observedSupplyTypeCount}개 공급타입 중 ${transactions.approvedSupplyTypeCount}개 매핑 검증` });
  }
  if (!kbUsable || kb.currentTypeCount < kb.approvedTypeCount) {
    result.quality.issues.push({ code: 'KB_PARTIAL', message: '확인된 최신 KB 시세가 일부 또는 전부 없습니다.' });
  }
  return result;
}
