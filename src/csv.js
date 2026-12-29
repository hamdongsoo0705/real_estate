const COLUMNS = [
  'complexName', 'complexNumber', 'supplySpace', 'supplySpaceName', 'articleNumber',
  'dealPrice', 'dongName', 'floorInfo', 'articleConfirmDate', 'exposureStartDate',
  'articleFeatureDescription', 'realtorCount', 'groupDetailStatus', 'realtorArticles',
];

function escapeCsv(value) {
  const text = value == null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function toCsv(rows) {
  return `\uFEFF${[COLUMNS, ...rows.map((row) => COLUMNS.map((column) => row[column]))]
    .map((line) => line.map(escapeCsv).join(','))
    .join('\r\n')}\r\n`;
}
