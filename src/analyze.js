import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { analyze, kstDate } from './analysis.js';
import { buildWorkbook } from './xlsx.js';
import { toCsv } from './csv.js';

const root = path.resolve(import.meta.dirname, '..');
const out = path.join(root, 'output');
const readJson = async (filename) => JSON.parse(await fs.readFile(filename, 'utf8'));
const optionalJson = async (filename) => readJson(filename).catch((error) => {
  if (error.code === 'ENOENT') return null;
  throw error;
});

async function main() {
  const current = await readJson(path.join(out, 'latest.json'));
  if (current.failures?.length) throw new Error(`Collection has ${current.failures.length} failure(s)`);
  if (!current.rows.length) throw new Error('Collection has no listing rows');
  const invalid = current.rows.filter((row) => !Number.isFinite(Number(row.dealPrice))
    || Number(row.dealPrice) <= 0 || !(Number(row.supplySpace) * 0.3025 >= 30
    && Number(row.supplySpace) * 0.3025 < 40));
  if (invalid.length) throw new Error(`Collection contains ${invalid.length} invalid price or supply-area rows`);
  const csv = await fs.readFile(path.join(out, 'latest.csv'), 'utf8');
  if (csv !== toCsv(current.rows)) throw new Error('latest.csv does not match latest.json rows');
  const today = kstDate(new Date().toISOString());
  if (kstDate(current.generatedAt) !== today && process.env.ALLOW_STALE_ANALYSIS !== '1') {
    throw new Error(`Collection is stale: ${current.generatedAt}; today in Korea is ${today}`);
  }
  const candidates = await optionalJson(path.join(out, 'candidates.json'));
  const files = await fs.readdir(path.join(out, 'history')).catch((error) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const priorFiles = files.filter((name) => name.endsWith('.json') && !name.endsWith('.candidates.json')).sort().reverse();
  let previous = null;
  let previousCandidates = null;
  for (const filename of priorFiles) {
    const item = await optionalJson(path.join(out, 'history', filename));
    if (item?.generatedAt && item.generatedAt < current.generatedAt && !item.failures?.length) {
      previous = item;
      previousCandidates = await optionalJson(path.join(out, 'history', filename.replace(/\.json$/, '.candidates.json')));
      break;
    }
  }
  const complexes = await readJson(path.join(root, 'complexes.json'));
  const settings = await readJson(path.join(root, 'analysis-config.json'));
  const result = analyze({ current, previous, candidates, previousCandidates, complexes, settings });
  const data = {
    'daily_analysis.json': result,
    'daily_changes.json': { generatedAt: result.generatedAt, previousAt: result.previousAt, scope: result.scope, disclaimer: result.disclaimer, ...result.changes },
    'tenant_candidates.json': { generatedAt: result.generatedAt, scope: result.scope, rows: result.tenantCandidates },
    'bargain_candidates.json': { generatedAt: result.generatedAt, scope: result.scope,
      generalRows: result.bargainCandidates, tenantRows: result.tenantBargainCandidates },
    'data_quality.json': result.quality,
  };
  const manifest = { generatedAt: result.generatedAt, reportDateKst: result.reportDateKst,
    previousAt: result.previousAt, status: result.quality.status, files: {},
    caveat: result.disclaimer };
  for (const [filename, value] of Object.entries(data)) {
    const bytes = Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
    await fs.writeFile(path.join(out, filename), bytes);
    manifest.files[filename] = crypto.createHash('sha256').update(bytes).digest('hex');
  }
  const workbook = buildWorkbook(result);
  await fs.writeFile(path.join(out, 'daily_report.xlsx'), workbook);
  manifest.files['daily_report.xlsx'] = crypto.createHash('sha256').update(workbook).digest('hex');
  for (const filename of ['latest.json', 'latest.csv']) {
    const bytes = await fs.readFile(path.join(out, filename));
    manifest.files[filename] = crypto.createHash('sha256').update(bytes).digest('hex');
  }
  if (candidates?.generatedAt === result.generatedAt) {
    const bytes = await fs.readFile(path.join(out, 'candidates.json'));
    manifest.files['candidates.json'] = crypto.createHash('sha256').update(bytes).digest('hex');
  }
  await fs.writeFile(path.join(out, 'report_manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`[OK] analysis: ${result.summary.currentObservedCount} observed listings, ${result.summary.supplyTypeCount} supply types, ${result.summary.tenantCandidateCount} tenant candidates; baseline ${result.previousAt ?? 'none'}`);
}

main().catch((error) => { console.error(error.stack ?? error); process.exitCode = 1; });
