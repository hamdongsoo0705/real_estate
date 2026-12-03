import fs from 'node:fs';
import path from 'node:path';
import { openStore } from './store.js';

const root = path.resolve(import.meta.dirname, '../..');
const districtByRegion = { '마곡': '11500', '목동': '11470', '강남': '11680', '서초': '11650', '송파': '11710' };
const normalized = (value) => String(value ?? '').normalize('NFKC').toLowerCase()
  .replace(/아파트|apt|\s|[()\[\]·._-]/g, '');

export function suggestComplexes(complexes, apartments) {
  return complexes.map((complex) => {
    const districtCode = districtByRegion[complex.region] ?? null;
    const name = normalized(complex.complexName);
    const candidates = apartments.filter((apt) => apt.districtCode === districtCode)
      .map((apt) => {
        const candidateName = normalized(apt.aptName);
        const exactName = candidateName === name;
        const partialName = candidateName.includes(name) || name.includes(candidateName);
        return { ...apt, nameMatch: exactName ? 'EXACT' : partialName ? 'PARTIAL' : 'NONE' };
      }).filter((apt) => apt.nameMatch !== 'NONE')
      .sort((a, b) => Number(b.nameMatch === 'EXACT') - Number(a.nameMatch === 'EXACT')
        || b.tradeCount - a.tradeCount).slice(0, 10);
    return { complexNumber: complex.complexNumber ?? null, complexName: complex.complexName,
      region: complex.region, districtCode, status: 'UNVERIFIED',
      reason: '단지명만으로 동일 단지를 확정할 수 없습니다. 법정동·지번·단지 식별정보 확인이 필요합니다.',
      candidates };
  });
}

function main() {
  const db = openStore(path.join(root, 'storage', 'molit.sqlite'));
  try {
    const complexes = JSON.parse(fs.readFileSync(path.join(root, 'complexes.json'), 'utf8'));
    const apartments = db.prepare(`SELECT district_code AS districtCode, apt_seq AS aptSeq,
      apt_name AS aptName, legal_dong_code AS legalDongCode, legal_dong_name AS legalDongName,
      jibun, COUNT(*) AS tradeCount, GROUP_CONCAT(DISTINCT exclusive_area) AS exclusiveAreas
      FROM transactions GROUP BY district_code, apt_seq, apt_name, legal_dong_code,
      legal_dong_name, jibun`).all();
    const review = { generatedAt: new Date().toISOString(), status: 'REVIEW_REQUIRED',
      source: '국토교통부 아파트 매매 실거래가 상세 자료',
      note: '이 파일은 후보 목록입니다. 승인된 매핑이나 가격 비교 결과가 아닙니다.',
      complexes: suggestComplexes(complexes, apartments) };
    fs.mkdirSync(path.join(root, 'output'), { recursive: true });
    const file = path.join(root, 'output', 'molit-mapping-review.json');
    fs.writeFileSync(file, `${JSON.stringify(review, null, 2)}\n`);
    console.log(`[OK] ${complexes.length} complexes; ${review.complexes.filter((x) => x.candidates.length).length} have name candidates; all require identity review`);
  } finally { db.close(); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) main();
