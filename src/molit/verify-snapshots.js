import fs from 'node:fs';
import path from 'node:path';
import { openStore } from './store.js';

const root = path.resolve(import.meta.dirname, '../..');
const output = path.join(root, 'output');
const config = JSON.parse(fs.readFileSync(path.join(root, 'molit-config.json'), 'utf8'));
const clean = (text) => String(text ?? '').normalize('NFKC').replace(/\s|아파트|[()·._-]/g, '')
  .replaceAll('엠벨리', '엠밸리').replace(/(\d+)단지$/, '$1');

export function parseSnapshot(html) {
  const metadata = html.match(/\\"result\\":\{\\"name\\":\\"([^"\\]+)\\"[\s\S]*?\\"address\\":\{\\"legalDivisionNumber\\":\\"(\d+)\\"[\s\S]*?\\"jibun\\":\\"([^"\\]+)\\"/);
  if (!metadata) return null;
  const areas = new Map();
  for (const match of html.matchAll(/data-testid="article-card-summary">\s*(\d+(?:\.\d+)?[A-Za-z]?)㎡\s*\(전용\s*(\d+(?:\.\d+)?)[A-Za-z]?\)/g)) {
    const supplyType = `${match[1]}㎡`;
    if (!areas.has(supplyType)) areas.set(supplyType, new Set());
    areas.get(supplyType).add(Number(match[2]));
  }
  return { name: metadata[1], legalDongCode: metadata[2], jibun: metadata[3], areas };
}

export function verifiedMappings(db, complexes, latestRows, snapshots, tolerance) {
  const mappings = [];
  const unresolved = [];
  for (const complex of complexes) {
    const latestTypes = new Set(latestRows.filter((row) => row.complexNumber === complex.complexNumber)
      .map((row) => row.supplySpaceName));
    const snapshot = snapshots.get(complex.complexNumber);
    if (!snapshot || clean(snapshot.name) !== clean(complex.complexName)) {
      unresolved.push({ complexNumber: complex.complexNumber, reason: '단지 화면 또는 단지명 확인 불가' });
      continue;
    }
    const apartments = db.prepare(`SELECT DISTINCT district_code AS districtCode, apt_seq AS aptSeq,
      apt_name AS aptName, legal_dong_code AS legalDongCode, jibun
      FROM transactions WHERE legal_dong_code=? AND jibun=?`)
      .all(snapshot.legalDongCode, snapshot.jibun);
    const candidates = apartments.filter((item) => clean(item.aptName) === clean(complex.complexName));
    if (candidates.length !== 1) {
      unresolved.push({ complexNumber: complex.complexNumber, reason: `주소·이름에 맞는 국토부 단지 ${candidates.length}건` });
      continue;
    }
    const apt = candidates[0];
    for (const supplySpaceName of latestTypes) {
      const naverAreas = [...(snapshot.areas.get(supplySpaceName) ?? [])];
      if (naverAreas.length !== 1) {
        unresolved.push({ complexNumber: complex.complexNumber, supplySpaceName, reason: `네이버 전용면적 ${naverAreas.length}건` });
        continue;
      }
      const officialAreas = db.prepare(`SELECT DISTINCT exclusive_area AS area FROM transactions
        WHERE district_code=? AND apt_seq=? AND legal_dong_code=? AND jibun=?
        AND ABS(exclusive_area - ?) <= ?`)
        .all(apt.districtCode, apt.aptSeq, apt.legalDongCode, apt.jibun, naverAreas[0], Math.min(tolerance, 0.005));
      if (officialAreas.length !== 1) {
        unresolved.push({ complexNumber: complex.complexNumber, supplySpaceName,
          reason: `허용 오차 안의 국토부 전용면적 ${officialAreas.length}건` });
        continue;
      }
      mappings.push({ complexNumber: complex.complexNumber, supplySpaceName,
        districtCode: apt.districtCode, aptSeq: apt.aptSeq,
        legalDongCode: apt.legalDongCode, jibun: apt.jibun,
        naverExclusiveArea: naverAreas[0], exclusiveArea: officialAreas[0].area,
        status: 'APPROVED', evidence: '네이버 화면 기록의 단지명·법정동 코드·지번·공급타입별 전용면적과 국토부 응답의 단지 ID·법정동 코드·지번·전용면적을 유일하게 대조' });
    }
  }
  return { mappings, unresolved };
}

function main() {
  const db = openStore(path.join(root, 'storage', 'molit.sqlite'));
  try {
    const complexes = JSON.parse(fs.readFileSync(path.join(root, 'complexes.json'), 'utf8'));
    const latestRows = JSON.parse(fs.readFileSync(path.join(output, 'latest.json'), 'utf8')).rows;
    const snapshots = new Map();
    for (const complex of complexes) {
      const file = path.join(output, `failure-${complex.complexNumber}.html`);
      if (fs.existsSync(file)) snapshots.set(complex.complexNumber, parseSnapshot(fs.readFileSync(file, 'utf8')));
    }
    const result = verifiedMappings(db, complexes, latestRows, snapshots, config.areaToleranceSqm);
    fs.writeFileSync(path.join(output, 'molit-verified-snapshot-mappings.json'), `${JSON.stringify(result, null, 2)}\n`);
    console.log(`[OK] ${result.mappings.length} verified supply types; ${result.unresolved.length} unresolved checks`);
  } finally { db.close(); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) main();
