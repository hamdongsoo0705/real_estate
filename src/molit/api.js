import { XMLParser, XMLValidator } from 'fast-xml-parser';

const parser = new XMLParser({ parseTagValue: false, parseAttributeValue: false,
  trimValues: true, ignoreAttributes: true, removeNSPrefix: true });

export class MolitApiError extends Error {
  constructor(message, { code = 'API_ERROR', fatal = false } = {}) {
    super(message);
    this.name = 'MolitApiError';
    this.code = code;
    this.fatal = fatal;
  }
}

export function parseMolitPage(xml, requestedPage) {
  const validation = XMLValidator.validate(xml);
  if (validation !== true) throw new MolitApiError(`Invalid API XML: ${validation.err?.msg ?? 'unknown error'}`, { code: 'INVALID_XML' });
  const parsed = parser.parse(xml);
  const response = parsed.response;
  if (!response) {
    const serviceError = parsed.OpenAPI_ServiceResponse?.cmmMsgHeader;
    const code = String(serviceError?.returnReasonCode ?? serviceError?.errMsg ?? 'UNKNOWN');
    throw new MolitApiError(`API returned an error envelope: ${code}`, { code, fatal: true });
  }
  const resultCode = String(response.header?.resultCode ?? '');
  if (!['000', '00', '0'].includes(resultCode)) {
    const message = String(response.header?.resultMsg ?? 'unknown API error');
    throw new MolitApiError(`API result ${resultCode}: ${message}`, { code: resultCode,
      fatal: /key|auth|인증|활용신청|승인/i.test(message) });
  }
  const body = response.body;
  if (!body || body.totalCount == null) throw new MolitApiError('API body or totalCount is missing', { code: 'INCOMPLETE_PAGE' });
  const totalCount = Number(body.totalCount);
  const pageNo = body.pageNo == null ? requestedPage : Number(body.pageNo);
  const numOfRows = body.numOfRows == null ? null : Number(body.numOfRows);
  if (!Number.isSafeInteger(totalCount) || totalCount < 0 || pageNo !== requestedPage) {
    throw new MolitApiError(`Invalid pagination metadata for page ${requestedPage}`, { code: 'INVALID_PAGINATION' });
  }
  const raw = body.items?.item;
  const items = raw == null || raw === '' ? [] : Array.isArray(raw) ? raw : [raw];
  if (totalCount > 0 && items.length === 0) throw new MolitApiError(`No items on nonempty page ${requestedPage}`, { code: 'INCOMPLETE_PAGE' });
  return { totalCount, pageNo, numOfRows, items };
}

export function buildMolitUrl({ endpoint, key, districtCode, month, pageNo, numOfRows }) {
  const url = new URL(endpoint);
  url.searchParams.set('serviceKey', key);
  url.searchParams.set('LAWD_CD', districtCode);
  url.searchParams.set('DEAL_YMD', month);
  url.searchParams.set('pageNo', String(pageNo));
  url.searchParams.set('numOfRows', String(numOfRows));
  return url;
}

export async function fetchMolitPage({ endpoint, key, districtCode, month, pageNo, numOfRows, timeoutMs = 30000, fetchImpl = fetch }) {
  const url = buildMolitUrl({ endpoint, key, districtCode, month, pageNo, numOfRows });
  let response;
  try {
    response = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    throw new MolitApiError(`Network error for ${districtCode}/${month}/page ${pageNo}: ${error.message}`, { code: 'NETWORK' });
  }
  if (!response.ok) throw new MolitApiError(`HTTP ${response.status} for ${districtCode}/${month}/page ${pageNo}`,
    { code: `HTTP_${response.status}`, fatal: response.status === 401 || response.status === 403 });
  return parseMolitPage(await response.text(), pageNo);
}

export async function fetchMolitPartition({ endpoint, key, districtCode, month, pageSize = 1000,
  maxPages = 100, timeoutMs = 30000, delayMs = 250, fetchImpl = fetch }) {
  const items = [];
  let expected = null;
  let pages = 0;
  for (let pageNo = 1; pageNo <= maxPages; pageNo += 1) {
    const page = await fetchMolitPage({ endpoint, key, districtCode, month, pageNo,
      numOfRows: pageSize, timeoutMs, fetchImpl });
    if (expected == null) expected = page.totalCount;
    else if (expected !== page.totalCount) throw new MolitApiError(`totalCount changed during ${districtCode}/${month}`,
      { code: 'CHANGING_TOTAL' });
    items.push(...page.items);
    pages += 1;
    if (items.length > expected) throw new MolitApiError(`More rows than totalCount for ${districtCode}/${month}`,
      { code: 'INVALID_PAGINATION' });
    if (items.length === expected) return { districtCode, month, items, expected, pages };
    if (page.items.length === 0) throw new MolitApiError(`Empty page before totalCount for ${districtCode}/${month}`,
      { code: 'INCOMPLETE_PAGE' });
    if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  throw new MolitApiError(`Exceeded ${maxPages} pages for ${districtCode}/${month}; received ${items.length}/${expected}`,
    { code: 'MAX_PAGES' });
}
