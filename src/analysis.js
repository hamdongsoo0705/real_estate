import { classifyListingTenant } from './tenant.js';
export { classifyTenant } from './tenant.js';
const KST = 'Asia/Seoul';

export function kstDate(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) throw new Error(`Invalid timestamp: ${iso}`);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: KST, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date);
  const value = Object.fromEntries(parts.map(({ type, value: part }) => [type, part]));
  return `${value.year}-${value.month}-${value.day}`;
}

export function areaKey(row) {
  return `${row.complexNumber}|${row.supplySpaceName || row.supplySpace}`;
}

export function listingKey(row) {
  if (String(row.articleNumber ?? '').trim()) return `article:${row.complexNumber}:${row.articleNumber}`;
  return `fallback:${row.complexNumber}:${row.supplySpaceName || row.supplySpace}:${row.dongName}:${row.floorInfo}:${row.dealPrice}`;
}

function priced(rows) {
  return rows.filter((row) => Number.isFinite(Number(row.dealPrice)) && Number(row.dealPrice) > 0);
}

function areaMinimums(rows) {
  const groups = new Map();
  for (const row of priced(rows)) {
    const key = areaKey(row);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return new Map([...groups].map(([key, group]) => [key, group.sort((a, b) => a.dealPrice - b.dealPrice)]));
}

function safeRate(numerator, denominator) {
  return Number.isFinite(numerator) && denominator > 0 ? Math.round(numerator / denominator * 10000) / 100 : null;
}

export function compareListings(currentRows, previousRows) {
  const current = new Map(currentRows.map((row) => [listingKey(row), row]));
  const previous = new Map(previousRows.map((row) => [listingKey(row), row]));
  const appeared = [], missing = [], priceDown = [], priceUp = [];
  for (const [key, row] of current) {
    if (!previous.has(key)) appeared.push(row);
    else {
      const old = previous.get(key);
      if (Number(row.dealPrice) < Number(old.dealPrice)) priceDown.push({ ...row, previousDealPrice: old.dealPrice, change: row.dealPrice - old.dealPrice });
      if (Number(row.dealPrice) > Number(old.dealPrice)) priceUp.push({ ...row, previousDealPrice: old.dealPrice, change: row.dealPrice - old.dealPrice });
    }
  }
  for (const [key, row] of previous) if (!current.has(key)) missing.push(row);
  return { appeared, missing, priceDown, priceUp };
}

export function analyze({ current, previous = null, candidates = null, previousCandidates = null, complexes = [], settings = {} }) {
  if (!current?.generatedAt || !Array.isArray(current.rows)) throw new Error('latest.json is missing generatedAt or rows');
  const expected = new Map(complexes.filter((item) => item.enabled !== false && item.collectionReady === true)
    .map((item) => [Number(item.complexNumber), item]));
  const completeCoverage = (candidateFile) => candidateFile?.scope === 'partial_merge'
    && expected.size > 0 && expected.size === new Set((candidateFile.coverage ?? [])
      .map((item) => Number(item.complexNumber))
      .filter((id) => expected.has(id))).size;
  const usableCandidates = (candidateFile, snapshot) => candidateFile && snapshot
    && candidateFile.generatedAt === snapshot.generatedAt
    && Array.isArray(candidateFile.rows)
    && (candidateFile.scope === 'full_run' || completeCoverage(candidateFile));
  const candidateMatches = usableCandidates(candidates, current);
  const currentRows = candidateMatches ? candidates.rows : current.rows;
  const previousMatches = Boolean(usableCandidates(previousCandidates, previous));
  const previousRows = previous ? (previousMatches ? previousCandidates.rows : previous.rows) : [];
  const previousAt = previous?.generatedAt ?? null;
  const comparison = previous ? compareListings(currentRows, previousRows) : { appeared: [], missing: [], priceDown: [], priceUp: [] };
  const comparisonScopeMatches = !previous || (candidateMatches === previousMatches
    && Number(current.collectionSchemaVersion ?? 1) === Number(previous.collectionSchemaVersion ?? 1));
  if (!comparisonScopeMatches) {
    comparison.appeared = [];
    comparison.missing = [];
  }
  const areaGroups = areaMinimums(currentRows);
  const priorAreas = areaMinimums(previousRows);
  const areas = [...areaGroups].map(([key, group]) => {
    const old = priorAreas.get(key)?.[0];
    const first = group[0];
    return {
      complexName: first.complexName, complexNumber: first.complexNumber,
      region: first.region ?? expected.get(Number(first.complexNumber))?.region ?? null,
      supplySpace: first.supplySpace, supplySpaceName: first.supplySpaceName,
      observedListingCount: group.length, lowestDealPrice: first.dealPrice,
      lowestArticleNumber: first.articleNumber || null,
      secondLowestDealPrice: group[1]?.dealPrice ?? null,
      previousLowestDealPrice: old?.dealPrice ?? null,
      lowestChange: old ? first.dealPrice - old.dealPrice : null,
      lowestChangePercent: old ? safeRate(first.dealPrice - old.dealPrice, old.dealPrice) : null,
    };
  });
  const tenant = [];
  const tenantReview = [];
  for (const row of currentRows) {
    const found = classifyListingTenant(row);
    if (!found) continue;
    if (found.classification === '상세정보 미수집') { tenantReview.push({ ...row, ...found }); continue; }
    if (['상충 정보', '여부 불명확'].includes(found.classification)) tenantReview.push({ ...row, ...found });
    const sameArea = areaGroups.get(areaKey(row)) ?? [];
    const comparisonRow = sameArea.find((item) => listingKey(item) !== listingKey(row)) ?? null;
    const prior = previousRows.find((item) => listingKey(item) === listingKey(row));
    tenant.push({
      ...row, ...found,
      requiredCapital: found.deposit == null ? null : row.dealPrice - found.deposit,
      comparisonDealPrice: comparisonRow?.dealPrice ?? null,
      comparisonDongName: comparisonRow?.dongName ?? null, comparisonFloorInfo: comparisonRow?.floorInfo ?? null,
      comparisonTenantStatus: '미확인',
      discountToComparisonPercent: comparisonRow ? safeRate(row.dealPrice - comparisonRow.dealPrice, comparisonRow.dealPrice) : null,
      previousDealPrice: prior?.dealPrice ?? null,
      priceChange: prior ? row.dealPrice - prior.dealPrice : null,
      recentTransactionDiscountPercent: null,
      landTransactionPermission: '별도 확인 필요', ownerOccupancyDeferral: '별도 확인 필요',
    });
  }
  const minSecondDiscount = Number(settings.minSecondPriceDiscountPercent ?? 2);
  const minDailyDrop = Number(settings.minDailyLowDropPercent ?? 1);
  const tentative = areas.flatMap((area) => {
    const group = areaGroups.get(areaKey(area));
    const lead = group?.[0];
    if (!lead || classifyListingTenant(lead)) return [];
    const secondDiscount = area.secondLowestDealPrice == null ? null
      : safeRate(area.secondLowestDealPrice - lead.dealPrice, area.secondLowestDealPrice);
    const dayDrop = area.lowestChangePercent == null ? null : -area.lowestChangePercent;
    if (!((secondDiscount != null && secondDiscount >= minSecondDiscount)
      || (dayDrop != null && dayDrop >= minDailyDrop))) return [];
    const reasons = [];
    if (secondDiscount != null && secondDiscount >= minSecondDiscount) reasons.push(`관측된 차순위 호가 대비 ${secondDiscount}% 낮음`);
    if (dayDrop != null && dayDrop >= minDailyDrop) reasons.push(`직전 수집 최저호가 대비 ${dayDrop}% 하락`);
    const cautions = [];
    if (/^(?:저|1\/|1층)/.test(lead.floorInfo)) cautions.push('저층 또는 1층');
    if (classifyListingTenant(lead)) cautions.push('임차인 승계 조건 확인 필요');
    return [{ ...lead, region: area.region, secondLowestDealPrice: area.secondLowestDealPrice,
      secondPriceDiscountPercent: secondDiscount, previousLowestDealPrice: area.previousLowestDealPrice,
      previousLowestDropPercent: dayDrop,
      recentTransactionDiscountPercent: null, recent90DayMedianDiscountPercent: null,
      historicalPricePositionPercent: null, reasons, cautions, status: '잠정 후보' }];
  }).sort((a, b) => (b.secondPriceDiscountPercent ?? -Infinity) - (a.secondPriceDiscountPercent ?? -Infinity)).slice(0, 10);
  const tenantBargains = tenant.filter((row) => ['확정 표현', '선택 가능 또는 협의'].includes(row.classification))
    .map((row) => ({
      ...row,
      status: '잠정 세안고 후보',
      reasons: [
        ...(row.discountToComparisonPercent != null && row.discountToComparisonPercent <= -minSecondDiscount
          ? [`관측된 동일 타입 비교 호가 대비 ${-row.discountToComparisonPercent}% 낮음`] : []),
        ...(row.priceChange != null && safeRate(-row.priceChange, row.previousDealPrice) >= minDailyDrop
          ? [`동일 매물 직전 가격 대비 ${safeRate(-row.priceChange, row.previousDealPrice)}% 하락`] : []),
      ],
    })).filter((row) => row.reasons.length)
    .sort((a, b) => (a.discountToComparisonPercent ?? 0) - (b.discountToComparisonPercent ?? 0))
    .slice(0, 10);
  const sourceComplexes = new Set(current.rows.map((row) => Number(row.complexNumber)));
  const missingComplexes = [...expected].filter(([id]) => !sourceComplexes.has(id)).map(([id, item]) => ({ complexNumber: id, complexName: item.complexName }));
  const qualityIssues = [];
  if (current.failures?.length) qualityIssues.push({ code: 'COLLECTION_FAILURES', count: current.failures.length });
  if (missingComplexes.length) qualityIssues.push({ code: 'NO_LISTING_ROWS', complexes: missingComplexes });
  if (!candidateMatches) qualityIssues.push({ code: 'TOP3_ONLY', message: '후보군 파일이 없거나 수집 시각이 달라 상위 3개만 분석함' });
  if (!previous) qualityIssues.push({ code: 'NO_BASELINE', message: '비교할 직전 정상 수집본이 없음' });
  if (previous && !previousMatches) qualityIssues.push({ code: 'PREVIOUS_TOP3_ONLY', message: '직전 후보군이 없어 과거 비교 범위가 상위 3개임' });
  if (!comparisonScopeMatches) qualityIssues.push({ code: 'INCOMPARABLE_LISTING_SCOPE',
    message: '현재·직전 수집 범위 또는 수집 방식이 달라 신규·미관측 매물 수를 계산하지 않음' });
  if (currentRows.some((row) => !String(row.articleNumber ?? '').trim())) qualityIssues.push({ code: 'MISSING_ARTICLE_NUMBER' });
  if (candidates?.scope === 'partial_merge') qualityIssues.push({ code: 'PARTIAL_MERGE' });
  const cappedComplexes = candidates?.coverage?.filter((item) => item.capped).map((item) => item.complexNumber) ?? [];
  if (cappedComplexes.length) qualityIssues.push({ code: 'POSSIBLE_CARD_CAP', complexes: cappedComplexes });
  const groupStats = (candidates?.coverage ?? []).reduce((total, item) => {
    for (const key of ['groupCount', 'expandedCount', 'failedCount', 'articleCount'])
      total[key] += item.groupDetails?.[key] ?? 0;
    return total;
  }, { groupCount: 0, expandedCount: 0, failedCount: 0, articleCount: 0 });
  const groupedRows = currentRows.filter((row) => row.realtorCount > 1);
  // Older snapshots have no groupDetailStatus; they remain explicitly unknown.
  const missingDescriptions = currentRows.filter((row) => !row.articleFeatureDescription
    && !(row.realtorArticles ?? []).some((ad) => ad.description)).length;
  const unverifiedTenants = tenantReview.length;
  const depositCount = tenant.filter((row) => row.deposit != null).length;
  const expiryCount = tenant.filter((row) => row.leaseExpiry != null).length;
  const conflictingCount = tenant.filter((row) => row.conflictReasons?.length).length;
  if (groupStats.failedCount) qualityIssues.push({ code: 'GROUP_DETAIL_INCOMPLETE', count: groupStats.failedCount,
    message: `${groupStats.failedCount}개 그룹의 개별 광고를 전부 확인하지 못함` });
  qualityIssues.push({ code: 'FULL_INVENTORY_UNVERIFIED', message: '화면 표시 카드와 실제 전체 매물의 일치 여부는 검증되지 않음' });
  const obtained = currentRows.filter((row) => String(row.articleNumber ?? '').trim()).length;
  return {
    generatedAt: current.generatedAt, reportDateKst: kstDate(current.generatedAt), previousAt,
    scope: candidateMatches ? (candidates.scope === 'partial_merge'
      ? 'observed_candidates_partial_merge' : 'observed_candidates') : 'top3_only',
    summary: {
      configuredComplexCount: expected.size, currentTop3Count: current.rows.length,
      currentObservedCount: currentRows.length, previousObservedCount: previous ? previousRows.length : null,
      supplyTypeCount: areas.length, articleNumberRatePercent: safeRate(obtained, currentRows.length),
      appearedCount: previous && comparisonScopeMatches ? comparison.appeared.length : null,
      missingCount: previous && comparisonScopeMatches ? comparison.missing.length : null,
      priceDownCount: previous ? comparison.priceDown.length : null, priceUpCount: previous ? comparison.priceUp.length : null,
      tenantCandidateCount: tenant.length, tenantReviewCount: tenantReview.length,
      bargainCandidateCount: tentative.length,
      tenantBargainCandidateCount: tenantBargains.length,
    },
    disclaimer: '신규/미관측은 수집 화면에서의 변화이며 실제 등록/삭제 또는 거래 성사를 뜻하지 않음. 최저가도 수집 화면 내 관측 최저가임.',
    areaMinimums: areas,
    changes: { ...comparison, appearedLabel: '새로 관측', missingLabel: '이번 수집에서 미관측',
      comparisonScopeMatches, previousAt },
    tenantCandidates: tenant,
    tenantReviewCandidates: tenantReview,
    bargainCandidates: tentative,
    tenantBargainCandidates: tenantBargains,
    quality: { generatedAt: current.generatedAt, status: current.failures?.length ? 'FAILED' : 'LIMITED', issues: qualityIssues,
      missingComplexes, candidateCoverage: candidates?.coverage ?? [], fullInventoryVerified: false,
      groupDetails: { totalGroups: Math.max(groupStats.groupCount, groupedRows.length),
        expandedSuccess: groupStats.expandedCount, expandedFailure: groupStats.failedCount,
        individualAdsCollected: groupStats.articleCount,
        successRatePercent: safeRate(groupStats.expandedCount, Math.max(groupStats.groupCount, groupedRows.length)),
        missingDescriptionListings: missingDescriptions, tenantUnverifiedListings: unverifiedTenants,
        depositObtainedListings: depositCount, leaseExpiryObtainedListings: expiryCount,
        conflictingListings: conflictingCount },
      externalData: { molit: '미연동', kb: '미연동' } },
  };
}
