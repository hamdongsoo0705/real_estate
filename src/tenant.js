const POSITIVE = /세\s*(?:안고|끼고)|전세\s*(?:안고|끼고|승계|낀\s*매물)|전세\s*\d[\d,.천만원억\s]*안고|(?:임차인|세입자)\s*승계|갭\s*투자/i;
const MONEY = '(?:[0-9]+(?:\\.[0-9]+)?\\s*억(?:\\s*[0-9,]+\\s*(?:천|만(?:원)?)?)?|[0-9][0-9,]*\\s*만원?)';
const DEPOSIT = new RegExp(`(?:전세\\s*보증금|전세금|보증금|전세(?!\\s*(?:안고|끼고|승계|낀|만기)))\\s*(?:약|총)?\\s*(${MONEY})`, 'i');

export function koreanMoneyToManwon(value) {
  const text = String(value ?? '').replaceAll(',', '').replace(/\s+/g, '');
  const eok = text.match(/^(\d+(?:\.\d+)?)억(.*)$/);
  if (eok) {
    const rest = eok[2].replace(/만원?$/, '').replace(/만$/, '');
    const restAmount = rest.match(/^(\d+(?:\.\d+)?)(천)?$/);
    if (rest && !restAmount) return null;
    return Math.round(Number(eok[1]) * 10000 + (restAmount ? Number(restAmount[1]) * (restAmount[2] ? 1000 : 1) : 0));
  }
  const man = text.match(/^(\d+)만원?$/);
  return man ? Number(man[1]) : null;
}

function leaseExpiry(text) {
  const date = '(\\d{2}|\\d{4})\\s*(년|[.\\-/])\\s*(\\d{1,2})\\s*(?:월|[.\\-/])?\\s*(?:(\\d{1,2})\\s*(?:일)?)?';
  const after = new RegExp(`${date}\\s*(?:전세\\s*)?만기`);
  const before = new RegExp(`(?:임대차\\s*종료|만기)\\s*${date}`);
  const until = new RegExp(`${date}\\s*까지\\s*(?:전세\\s*(?:안고|끼고)|(?:임차인|세입자))`);
  const found = text.match(after) ?? text.match(before) ?? text.match(until);
  if (!found) return { value: null, precision: null };
  const year = Number(found[1]) < 100 ? 2000 + Number(found[1]) : Number(found[1]);
  const month = Number(found[3]);
  const day = found[4] == null ? null : Number(found[4]);
  if (month < 1 || month > 12 || (day != null && (day < 1 || day > 31))) return { value: null, precision: null };
  return { value: `${year}-${String(month).padStart(2, '0')}${day == null ? '' : `-${String(day).padStart(2, '0')}`}`,
    precision: day == null ? 'month' : 'day' };
}

export function classifyTenant(description) {
  const text = String(description ?? '').replace(/\s+/g, ' ').trim();
  const positive = text.match(POSITIVE);
  const depositText = text.match(DEPOSIT)?.[1] ?? null;
  const deposit = depositText ? koreanMoneyToManwon(depositText) : null;
  const expiry = leaseExpiry(text);
  if (!positive && deposit == null && !expiry.value
    && !/전세\s*(?:보증금|금|만기|시세|예상)/.test(text)) return null;
  const near = positive ? text.slice(Math.max(0, positive.index - 12), positive.index + positive[0].length + 16) : '';
  let classification = positive ? '확정 표현' : '여부 불명확';
  if (/(?:다른|타|별도)\s*매물/.test(near || text)) classification = '다른 매물 광고 가능성';
  else if (/(?:불가|불가능|안\s*됨|아님|없음|불허)/.test(near)) classification = '부정 표현';
  else if (positive && /(?:가능|협의|선택|조정)/.test(near)) classification = '선택 가능 또는 협의';
  else if (positive && /(?:문의|확인\s*필요|미확인)/.test(near)) classification = '여부 불명확';
  const depositType = deposit == null ? null
    : /(?:예상|시세|가능|예정|추정)\s*전세|전세\s*(?:예상|시세|가능|예정|추정)/.test(text) ? '예상 전세가'
      : classification === '확정 표현' ? '현재 임대차' : '미확인';
  return { classification, matchedKeyword: positive?.[0] ?? depositText ?? (expiry.value ? '만기' : '전세'),
    deposit, depositType, leaseExpiry: expiry.value, leaseExpiryPrecision: expiry.precision,
    leaseExpirySource: expiry.value ? '광고' : null, evidence: text };
}

export function classifyListingTenant(row) {
  const ads = Array.isArray(row.realtorArticles) && row.realtorArticles.length
    ? row.realtorArticles.map((ad) => ({ ...ad, description: ad.description ?? '' }))
    : [{ realtorName: '', articleNumber: row.articleNumber || null,
      description: row.articleFeatureDescription || row.sourceText || '' }];
  const evidence = ads.map((ad) => {
    const found = classifyTenant(ad.description);
    return found ? { realtorName: ad.realtorName || '', articleNumber: ad.articleNumber || null,
      description: ad.description, ...found } : null;
  }).filter(Boolean);
  if (row.realtorCount > 1 && row.groupDetailStatus !== 'complete') {
    return { classification: '상세정보 미수집', evidence,
      originalDescription: evidence.map((item) => item.description).join(' | '),
      conflictReasons: [], deposit: null, leaseExpiry: null };
  }
  if (!evidence.length) return null;
  const statuses = new Set(evidence.map((item) => item.classification));
  const confirmed = statuses.has('확정 표현');
  const affirmative = confirmed || statuses.has('선택 가능 또는 협의');
  const negative = statuses.has('부정 표현');
  const conflictReasons = [];
  if (affirmative && negative) conflictReasons.push('중개사별 세안고 가능 여부 상충');
  const currentDeposits = [...new Set(evidence.filter((item) => item.deposit != null && item.depositType !== '예상 전세가')
    .map((item) => item.deposit))];
  if (currentDeposits.length > 1) conflictReasons.push('중개사별 전세보증금 상충');
  const classification = conflictReasons.length ? '상충 정보'
    : negative && !affirmative ? '부정 표현'
      : statuses.has('다른 매물 광고 가능성') && !affirmative ? '다른 매물 광고 가능성'
        : confirmed ? '확정 표현'
          : statuses.has('선택 가능 또는 협의') ? '선택 가능 또는 협의' : '여부 불명확';
  const deposit = currentDeposits.length === 1 && affirmative
    && !conflictReasons.length ? currentDeposits[0] : null;
  const expiries = [...new Set(evidence.map((item) => item.leaseExpiry).filter(Boolean))];
  if (expiries.length > 1) conflictReasons.push('중개사별 임대차 만기 상충');
  return { classification: conflictReasons.length ? '상충 정보' : classification,
    matchedKeyword: evidence.find((item) => item.classification === '확정 표현')?.matchedKeyword ?? evidence[0].matchedKeyword,
    originalDescription: evidence.map((item) => item.description).join(' | '),
    evidence, deposit: conflictReasons.length ? null : deposit,
    depositType: deposit == null ? null : '현재 임대차',
    depositConfidence: deposit == null ? null : evidence.some((item) => item.deposit === deposit && item.classification === '확정 표현') ? 'same_ad' : 'cross_ad',
    leaseExpiry: expiries.length === 1 ? expiries[0] : null,
    leaseExpiryPrecision: expiries.length === 1 ? evidence.find((item) => item.leaseExpiry === expiries[0]).leaseExpiryPrecision : null,
    leaseExpirySource: expiries.length === 1 ? '광고' : null,
    conflictReasons };
}
