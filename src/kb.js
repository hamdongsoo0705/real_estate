import fs from 'node:fs';
import path from 'node:path';
import { openStore } from './molit/store.js';
import { kstDate } from './analysis.js';

const root = path.resolve(import.meta.dirname, '..');
const columns = ['complexNumber', 'supplySpaceName', 'exclusiveArea', 'priceDate',
  'generalPrice', 'lowerPrice', 'upperPrice', 'sourceUrl'];

export function parseCsv(source) {
  const result = [];
  let row = [], cell = '', quoted = false;
  const text = String(source).replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (char === '"') {
      if (quoted && text[i + 1] === '"') { cell += '"'; i += 1; }
      else if (quoted || cell === '') quoted = !quoted;
      else throw new Error(`Invalid CSV quote at character ${i}`);
    } else if (char === ',' && !quoted) { row.push(cell); cell = ''; }
    else if ((char === '\n' || char === '\r') && !quoted) {
      if (char === '\r' && text[i + 1] === '\n') i += 1;
      row.push(cell); if (row.some((value) => value !== '')) result.push(row);
      row = []; cell = '';
    } else cell += char;
  }
  if (quoted) throw new Error('Unclosed CSV quote');
  if (cell !== '' || row.length) { row.push(cell); result.push(row); }
  return result;
}

export function extendKbTemplate(source, mappings) {
  const existing = source ? parseCsv(source) : [columns];
  if (!existing[0] || existing[0].join(',') !== columns.join(',')) {
    throw new Error(`KB CSV header must be: ${columns.join(',')}`);
  }
  const present = new Set(existing.slice(1).map((row) => `${row[0]}|${row[1]}`));
  const added = mappings.filter((item) => !present.has(`${item.complexNumber}|${item.supplySpaceName}`));
  const prefix = source ? source + (source.endsWith('\n') ? '' : '\n') : `${columns.join(',')}\n`;
  const csv = prefix + added.map((item) => [item.complexNumber, item.supplySpaceName,
    item.exclusiveArea, '', '', '', '', ''].join(',')).join('\n') + (added.length ? '\n' : '');
  return { csv, added: added.length };
}

export function validateKbRow(row, mappings, today) {
  const id = Number(row.complexNumber);
  const mapping = mappings.find((item) => Number(item.complexNumber) === id
    && item.supplySpaceName === row.supplySpaceName && item.status === 'APPROVED');
  if (!mapping) throw new Error(`Unverified complex and supply type: ${id}/${row.supplySpaceName}`);
  const area = Number(row.exclusiveArea);
  if (!Number.isFinite(area) || Math.abs(area - mapping.exclusiveArea) > 0.05) {
    throw new Error(`KB exclusive area differs from verified Naver type: ${id}/${row.supplySpaceName}`);
  }
  const date = new Date(`${row.priceDate}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(row.priceDate)
    || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== row.priceDate
    || row.priceDate > today) {
    throw new Error(`Invalid or future KB price date: ${row.priceDate}`);
  }
  const general = Number(row.generalPrice);
  const lower = Number(row.lowerPrice);
  const upper = row.upperPrice === '' ? null : Number(row.upperPrice);
  if (![general, lower].every((value) => Number.isSafeInteger(value) && value > 0)
    || lower > general || (upper !== null && (!Number.isSafeInteger(upper) || upper < general))) {
    throw new Error(`Invalid KB prices for ${id}/${row.supplySpaceName}; units must be 만원`);
  }
  if (row.sourceUrl && !/^https:\/\//.test(row.sourceUrl)) throw new Error('KB sourceUrl must be HTTPS');
  return { complexNumber: id, supplySpaceName: row.supplySpaceName, exclusiveArea: area,
    priceDate: row.priceDate, generalPrice: general, lowerPrice: lower, upperPrice: upper,
    sourceUrl: row.sourceUrl || null };
}

export function importKbCsv(db, source, mappings, today) {
  const [header, ...body] = parseCsv(source);
  if (!header || header.join(',') !== columns.join(',')) throw new Error(`KB CSV header must be: ${columns.join(',')}`);
  const pending = body.filter((row) => row.some((value) => value.trim() !== ''))
    .filter((row) => row[4]?.trim() || row[5]?.trim());
  const records = pending.map((row, index) => {
    if (row.length !== columns.length) throw new Error(`KB CSV row ${index + 2} has ${row.length} columns`);
    return validateKbRow(Object.fromEntries(columns.map((name, i) => [name, row[i].trim()])), mappings, today);
  });
  const keys = new Set();
  for (const row of records) {
    const key = `${row.complexNumber}|${row.supplySpaceName}|${row.priceDate}`;
    if (keys.has(key)) throw new Error(`Duplicate KB input row: ${key}`);
    keys.add(key);
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    const save = db.prepare(`INSERT INTO kb_prices
      (complex_number,supply_space_name,exclusive_area,price_date,general_price,lower_price,upper_price,source_url,imported_at)
      VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(complex_number,supply_space_name,price_date) DO UPDATE SET
      exclusive_area=excluded.exclusive_area,general_price=excluded.general_price,
      lower_price=excluded.lower_price,upper_price=excluded.upper_price,
      source_url=excluded.source_url,imported_at=excluded.imported_at`);
    for (const row of records) save.run(row.complexNumber, row.supplySpaceName, row.exclusiveArea,
      row.priceDate, row.generalPrice, row.lowerPrice, row.upperPrice, row.sourceUrl, new Date().toISOString());
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  return records.length;
}

export function latestKbPrices(db, asOf) {
  return db.prepare(`SELECT complex_number AS complexNumber, supply_space_name AS supplySpaceName,
    exclusive_area AS exclusiveArea, price_date AS priceDate, general_price AS generalPrice,
    lower_price AS lowerPrice, upper_price AS upperPrice, source_url AS sourceUrl
    FROM kb_prices AS k WHERE price_date <= ? AND price_date = (
      SELECT MAX(price_date) FROM kb_prices WHERE complex_number=k.complex_number
      AND supply_space_name=k.supply_space_name AND price_date <= ?)
    ORDER BY complex_number, supply_space_name`).all(asOf, asOf);
}

function main() {
  const action = process.argv[2] ?? 'template';
  const db = openStore(path.join(root, 'storage', 'molit.sqlite'));
  try {
    const mappings = JSON.parse(fs.readFileSync(path.join(root, 'molit-mappings.json'), 'utf8')).mappings;
    const today = kstDate(new Date().toISOString());
    if (action === 'template') {
      const file = path.join(root, 'output', 'kb_prices_input.csv');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const original = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
      const { csv, added } = extendKbTemplate(original, mappings);
      if (csv !== original) fs.writeFileSync(file, csv);
      console.log(`[OK] KB input template: ${file}; ${added} new verified types, ${mappings.length} total`);
    } else if (action === 'import') {
      const file = process.argv[3] ?? path.join(root, 'output', 'kb_prices_input.csv');
      const count = importKbCsv(db, fs.readFileSync(file, 'utf8'), mappings, today);
      console.log(`[OK] Imported ${count} KB prices`);
    } else throw new Error(`Unknown KB action: ${action}`);
  } finally { db.close(); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) main();
