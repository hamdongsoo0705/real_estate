import { deflateRawSync } from 'node:zlib';

function xml(value) {
  return String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;');
}

function column(index) {
  let result = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) result = String.fromCharCode(65 + (n - 1) % 26) + result;
  return result;
}

function sheetXml({ title, headers, rows }) {
  const cols = headers.map((_, index) => `<col min="${index + 1}" max="${index + 1}" width="${index === 0 ? 24 : 18}" customWidth="1"/>`).join('');
  const renderRow = (values, index) => `<row r="${index}">${values.map((value, col) => {
    const ref = `${column(col)}${index}`;
    if (typeof value === 'number' && Number.isFinite(value)) return `<c r="${ref}" s="${index === 1 ? 1 : 2}"><v>${value}</v></c>`;
    return `<c r="${ref}" s="${index === 1 ? 1 : 0}" t="inlineStr"><is><t xml:space="preserve">${xml(value)}</t></is></c>`;
  }).join('')}</row>`;
  const allRows = [renderRow(headers, 1), ...rows.map((row, index) => renderRow(row, index + 2))].join('');
  const end = Math.max(rows.length + 1, 1);
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<dimension ref="A1:${column(headers.length - 1)}${end}"/>` +
    `<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` +
    `<sheetFormatPr defaultRowHeight="18"/><cols>${cols}</cols><sheetData>${allRows}</sheetData>` +
    `<autoFilter ref="A1:${column(headers.length - 1)}${end}"/>` +
    `<pageMargins left="0.3" right="0.3" top="0.4" bottom="0.4" header="0.2" footer="0.2"/>` +
    `</worksheet>`;
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function zip(files) {
  const local = [], central = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const filename = Buffer.from(name);
    const raw = Buffer.from(text);
    const compressed = deflateRawSync(raw);
    const crc = crc32(raw);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(8, 6);
    header.writeUInt16LE(8, 8);
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(compressed.length, 18);
    header.writeUInt32LE(raw.length, 22);
    header.writeUInt16LE(filename.length, 26);
    local.push(header, filename, compressed);

    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50, 0);
    record.writeUInt16LE(20, 4);
    record.writeUInt16LE(20, 6);
    record.writeUInt16LE(8, 8);
    record.writeUInt16LE(8, 10);
    record.writeUInt32LE(crc, 16);
    record.writeUInt32LE(compressed.length, 20);
    record.writeUInt32LE(raw.length, 24);
    record.writeUInt16LE(filename.length, 28);
    record.writeUInt32LE(offset, 42);
    central.push(record, filename);
    offset += header.length + filename.length + compressed.length;
  }
  const centralBytes = Buffer.concat(central);
  const ending = Buffer.alloc(22);
  ending.writeUInt32LE(0x06054b50, 0);
  ending.writeUInt16LE(Object.keys(files).length, 8);
  ending.writeUInt16LE(Object.keys(files).length, 10);
  ending.writeUInt32LE(centralBytes.length, 12);
  ending.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, centralBytes, ending]);
}

function asCell(value) {
  if (value == null) return '';
  if (Array.isArray(value)) return value.join('; ');
  return value;
}

export function buildWorkbook(analysis) {
  const tabs = [
    { title: '요약', headers: ['항목', '값'], rows: [
      ['수집일 (한국시간)', analysis.reportDateKst], ['수집시각 (UTC)', analysis.generatedAt],
      ['비교 수집시각 (UTC)', analysis.previousAt ?? '없음'], ['분석 범위', analysis.scope],
      ['기존 상세 매물 수', analysis.summary.currentTop3Count], ['관측 후보 수', analysis.summary.currentObservedCount],
      ['공급타입 수', analysis.summary.supplyTypeCount], ['새로 관측', analysis.summary.appearedCount],
      ['이번 수집에서 미관측', analysis.summary.missingCount], ['동일 매물 가격 인하', analysis.summary.priceDownCount],
      ['동일 매물 가격 인상', analysis.summary.priceUpCount], ['세안고 후보', analysis.summary.tenantCandidateCount],
      ['잠정 급매 후보', analysis.summary.bargainCandidateCount], ['범위 주의', analysis.disclaimer],
      ['잠정 세안고 급매 후보', analysis.summary.tenantBargainCandidateCount],
    ] },
    { title: '공급타입 최저가', headers: ['지역', '단지', '단지번호', '공급타입', '관측 매물 수', '최저호가 (만원)', '차순위 (만원)', '직전 최저가 (만원)', '최저가 변화 (만원)', '변화율 (%)'],
      rows: analysis.areaMinimums.map((row) => [row.region, row.complexName, row.complexNumber, row.supplySpaceName,
        row.observedListingCount, row.lowestDealPrice, row.secondLowestDealPrice, row.previousLowestDealPrice, row.lowestChange, row.lowestChangePercent].map(asCell)) },
    { title: '가격 변화', headers: ['구분', '단지', '공급타입', '매물번호', '동', '층', '이전 가격 (만원)', '현재 가격 (만원)', '변화 (만원)'],
      rows: [
        ...analysis.changes.priceDown.map((row) => ['인하', row.complexName, row.supplySpaceName, row.articleNumber, row.dongName, row.floorInfo, row.previousDealPrice, row.dealPrice, row.change]),
        ...analysis.changes.priceUp.map((row) => ['인상', row.complexName, row.supplySpaceName, row.articleNumber, row.dongName, row.floorInfo, row.previousDealPrice, row.dealPrice, row.change]),
        ...analysis.changes.appeared.map((row) => ['새로 관측', row.complexName, row.supplySpaceName, row.articleNumber, row.dongName, row.floorInfo, '', row.dealPrice, '']),
        ...analysis.changes.missing.map((row) => ['이번 수집에서 미관측', row.complexName, row.supplySpaceName, row.articleNumber, row.dongName, row.floorInfo, row.dealPrice, '', '']),
      ].map((row) => row.map(asCell)) },
    { title: '세안고 후보', headers: ['단지', '공급타입', '전용면적 (㎡)', '매물번호', '매매가 (만원)', '보증금 (만원)', '필요 자기자금 (만원)', '분류', '동', '층', '확인일', '중개사 수', '만기', '매물 링크', '원문'],
      rows: analysis.tenantCandidates.map((row) => [row.complexName, row.supplySpaceName, row.exclusiveArea, row.articleNumber,
        row.dealPrice, row.deposit, row.requiredCapital, row.classification, row.dongName, row.floorInfo,
        row.articleConfirmDate, row.realtorCount, row.leaseExpiry, row.articleUrl, row.originalDescription].map(asCell)) },
    { title: '잠정 급매', headers: ['지역', '단지', '공급타입', '매물번호', '호가 (만원)', '차순위 대비 (%)', '직전 최저가 대비 하락 (%)', '동', '층', '근거', '주의사항'],
      rows: analysis.bargainCandidates.map((row) => [row.region, row.complexName, row.supplySpaceName, row.articleNumber,
        row.dealPrice, row.secondPriceDiscountPercent, row.previousLowestDropPercent, row.dongName, row.floorInfo,
        row.reasons, row.cautions].map(asCell)) },
    { title: '세안고 급매', headers: ['단지', '공급타입', '매물번호', '호가 (만원)', '비교 호가 (만원)', '비교 호가 대비 (%)', '보증금 (만원)', '필요 자기자금 (만원)', '동', '층', '근거'],
      rows: analysis.tenantBargainCandidates.map((row) => [row.complexName, row.supplySpaceName, row.articleNumber,
        row.dealPrice, row.comparisonDealPrice, row.discountToComparisonPercent, row.deposit, row.requiredCapital,
        row.dongName, row.floorInfo, row.reasons].map(asCell)) },
    { title: '데이터 품질', headers: ['코드', '내용'], rows: analysis.quality.issues.map((item) => [item.code,
      item.message ?? JSON.stringify(item.complexes ?? item.count ?? '')]) },
  ];
  const file = {
    '[Content_Types].xml': `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${tabs.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`,
    '_rels/.rels': `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${tabs.map((tab, i) => `<sheet name="${xml(tab.title)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets><calcPr calcMode="autoNoTable" iterate="1" iterateCount="100" iterateDelta="0.001"/></workbook>`,
    'xl/_rels/workbook.xml.rels': `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${tabs.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${tabs.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml': `<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="10"/><name val="Malgun Gothic"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="10"/><name val="Malgun Gothic"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF17365D"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFill="1" applyFont="1"/><xf numFmtId="3" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
  };
  tabs.forEach((tab, i) => { file[`xl/worksheets/sheet${i + 1}.xml`] = sheetXml(tab); });
  return zip(file);
}
