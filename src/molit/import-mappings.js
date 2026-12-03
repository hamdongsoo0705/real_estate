import fs from 'node:fs';
import path from 'node:path';
import { openStore } from './store.js';

const root = path.resolve(import.meta.dirname, '../..');
const config = JSON.parse(fs.readFileSync(path.join(root, 'molit-config.json'), 'utf8'));

export function validateMapping(db, mapping, complexes, latestRows) {
  const complex = complexes.find((item) => item.complexNumber === mapping.complexNumber);
  if (!complex) throw new Error(`Unknown Naver complex ${mapping.complexNumber}`);
  if (!latestRows.some((row) => row.complexNumber === mapping.complexNumber
    && row.supplySpaceName === mapping.supplySpaceName)) {
    throw new Error(`Naver supply type not observed for ${mapping.complexNumber}/${mapping.supplySpaceName}`);
  }
  if (mapping.status !== 'APPROVED' || !String(mapping.evidence ?? '').trim()) {
    throw new Error(`Missing manual approval and evidence for ${mapping.complexNumber}/${mapping.supplySpaceName}`);
  }
  if (!Number.isFinite(Number(mapping.naverExclusiveArea))
    || Math.abs(Number(mapping.naverExclusiveArea) - Number(mapping.exclusiveArea)) > config.areaToleranceSqm) {
    throw new Error(`Naver and official exclusive areas differ for ${mapping.complexNumber}/${mapping.supplySpaceName}`);
  }
  const matched = db.prepare(`SELECT 1 FROM transactions WHERE district_code=? AND apt_seq=?
    AND legal_dong_code=? AND jibun=? AND ABS(exclusive_area - ?) <= ? LIMIT 1`)
    .get(mapping.districtCode, mapping.aptSeq, mapping.legalDongCode, mapping.jibun,
      mapping.exclusiveArea, config.areaToleranceSqm);
  if (!matched) throw new Error(`Official apartment/location/area not found for ${mapping.complexNumber}/${mapping.supplySpaceName}`);
  return true;
}

function main() {
  const db = openStore(path.join(root, 'storage', 'molit.sqlite'));
  try {
    const source = JSON.parse(fs.readFileSync(path.join(root, 'molit-mappings.json'), 'utf8'));
    const complexes = JSON.parse(fs.readFileSync(path.join(root, 'complexes.json'), 'utf8'));
    const latestRows = JSON.parse(fs.readFileSync(path.join(root, 'output', 'latest.json'), 'utf8')).rows;
    if (!Array.isArray(source.mappings)) throw new Error('molit-mappings.json mappings must be an array');
    const keys = new Set();
    for (const mapping of source.mappings) {
      const key = `${mapping.complexNumber}|${mapping.supplySpaceName}`;
      if (keys.has(key)) throw new Error(`Duplicate mapping ${key}`);
      keys.add(key);
      validateMapping(db, mapping, complexes, latestRows);
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      const save = db.prepare(`INSERT INTO area_mappings
        (complex_number,supply_space_name,district_code,apt_seq,exclusive_area,status,evidence,updated_at)
        VALUES (?,?,?,?,?,'APPROVED',?,?) ON CONFLICT(complex_number,supply_space_name) DO UPDATE SET
        district_code=excluded.district_code,apt_seq=excluded.apt_seq,exclusive_area=excluded.exclusive_area,
        status=excluded.status,evidence=excluded.evidence,updated_at=excluded.updated_at`);
      for (const mapping of source.mappings) save.run(mapping.complexNumber, mapping.supplySpaceName,
        mapping.districtCode, mapping.aptSeq, mapping.exclusiveArea, mapping.evidence, new Date().toISOString());
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    console.log(`[OK] Imported ${source.mappings.length} manually verified area mappings`);
  } finally { db.close(); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) main();
