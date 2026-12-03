import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

function requiredNumber(value, label) {
  const number = Number(String(value ?? '').replaceAll(',', '').trim());
  if (!Number.isFinite(number) || number <= 0) throw new Error(`Invalid ${label}`);
  return number;
}

export function normalizeTrade(raw, districtCode, month, ordinal) {
  const year = Number(raw.dealYear);
  const dealMonth = Number(raw.dealMonth);
  const day = Number(raw.dealDay);
  const date = new Date(Date.UTC(year, dealMonth - 1, day));
  if (!Number.isInteger(year) || !Number.isInteger(dealMonth) || !Number.isInteger(day)
    || date.getUTCFullYear() !== year || date.getUTCMonth() + 1 !== dealMonth || date.getUTCDate() !== day) {
    throw new Error(`Invalid contract date at row ${ordinal}`);
  }
  const contractDate = date.toISOString().slice(0, 10);
  if (contractDate.slice(0, 7).replace('-', '') !== month) throw new Error(`Wrong contract month at row ${ordinal}`);
  const aptSeq = String(raw.aptSeq ?? '').trim();
  const aptName = String(raw.aptNm ?? '').trim();
  if (!aptName) throw new Error(`Missing apartment name at row ${ordinal}`);
  const amount = requiredNumber(raw.dealAmount, 'dealAmount');
  const area = requiredNumber(raw.excluUseAr, 'excluUseAr');
  const floorText = String(raw.floor ?? '').trim();
  const floor = floorText === '' ? null : Number(floorText);
  if (floorText !== '' && !Number.isInteger(floor)) throw new Error(`Invalid floor at row ${ordinal}`);
  const cancellationType = String(raw.cdealType ?? '').trim();
  const cancellationDate = String(raw.cdealDay ?? '').trim();
  const dealingType = String(raw.dealingGbn ?? '').trim();
  return {
    districtCode, contractMonth: month, sourceOrdinal: ordinal, aptSeq, aptName,
    legalDongCode: `${String(raw.sggCd ?? districtCode)}${String(raw.umdCd ?? '')}`,
    legalDongName: String(raw.umdNm ?? '').trim(), jibun: String(raw.jibun ?? '').trim(),
    exclusiveArea: area, dealAmount: amount, contractDate, floor,
    cancelled: cancellationType !== '' || cancellationDate !== '',
    cancellationType, cancellationDate, directTrade: dealingType.includes('직거래'),
    dealingType, registrationDate: String(raw.rgstDate ?? '').trim(), rawJson: JSON.stringify(raw),
  };
}

export function openStore(filename = ':memory:') {
  if (filename !== ':memory:') fs.mkdirSync(path.dirname(filename), { recursive: true });
  const db = new DatabaseSync(filename, { timeout: 5000 });
  db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = DELETE;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS transactions (
      id INTEGER PRIMARY KEY,
      district_code TEXT NOT NULL,
      contract_month TEXT NOT NULL,
      source_ordinal INTEGER NOT NULL,
      apt_seq TEXT NOT NULL,
      apt_name TEXT NOT NULL,
      legal_dong_code TEXT,
      legal_dong_name TEXT,
      jibun TEXT,
      exclusive_area REAL NOT NULL,
      deal_amount INTEGER NOT NULL,
      contract_date TEXT NOT NULL,
      floor INTEGER,
      cancelled INTEGER NOT NULL,
      cancellation_type TEXT,
      cancellation_date TEXT,
      direct_trade INTEGER NOT NULL,
      dealing_type TEXT,
      registration_date TEXT,
      raw_json TEXT NOT NULL,
      synced_at TEXT NOT NULL,
      UNIQUE(district_code, contract_month, source_ordinal)
    );
    CREATE INDEX IF NOT EXISTS ix_transactions_apt_area_date
      ON transactions(apt_seq, exclusive_area, contract_date);
    CREATE INDEX IF NOT EXISTS ix_transactions_partition
      ON transactions(district_code, contract_month);
    CREATE TABLE IF NOT EXISTS transaction_sync_history (
      id INTEGER PRIMARY KEY,
      district_code TEXT NOT NULL,
      contract_month TEXT NOT NULL,
      attempted_at TEXT NOT NULL,
      status TEXT NOT NULL,
      previous_count INTEGER,
      new_count INTEGER,
      page_count INTEGER,
      error_code TEXT,
      error_message TEXT
    );
    CREATE INDEX IF NOT EXISTS ix_sync_history_partition
      ON transaction_sync_history(district_code, contract_month, status);
    CREATE TABLE IF NOT EXISTS area_mappings (
      complex_number INTEGER NOT NULL,
      supply_space_name TEXT NOT NULL,
      district_code TEXT NOT NULL,
      apt_seq TEXT NOT NULL,
      exclusive_area REAL NOT NULL,
      status TEXT NOT NULL DEFAULT 'UNVERIFIED',
      evidence TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY(complex_number, supply_space_name)
    );
    CREATE TABLE IF NOT EXISTS daily_analysis (
      report_date TEXT NOT NULL,
      complex_number INTEGER NOT NULL,
      supply_space_name TEXT NOT NULL,
      analysis_json TEXT NOT NULL,
      generated_at TEXT NOT NULL,
      PRIMARY KEY(report_date, complex_number, supply_space_name)
    );
    CREATE TABLE IF NOT EXISTS kb_prices (
      complex_number INTEGER NOT NULL,
      supply_space_name TEXT NOT NULL,
      exclusive_area REAL NOT NULL,
      price_date TEXT NOT NULL,
      general_price INTEGER NOT NULL,
      lower_price INTEGER NOT NULL,
      upper_price INTEGER,
      source_url TEXT,
      imported_at TEXT NOT NULL,
      PRIMARY KEY(complex_number, supply_space_name, price_date)
    );
    CREATE INDEX IF NOT EXISTS ix_kb_prices_latest
      ON kb_prices(complex_number, supply_space_name, price_date DESC);
    CREATE TABLE IF NOT EXISTS data_quality_logs (
      id INTEGER PRIMARY KEY,
      created_at TEXT NOT NULL,
      code TEXT NOT NULL,
      detail_json TEXT NOT NULL
    );
  `);
  return db;
}

export function hasSuccessfulPartition(db, districtCode, month) {
  return Boolean(db.prepare(`SELECT 1 FROM transaction_sync_history
    WHERE district_code=? AND contract_month=? AND status='SUCCESS' LIMIT 1`).get(districtCode, month));
}

export function replacePartition(db, partition) {
  const { districtCode, month, items, expected, pages } = partition;
  if (!Array.isArray(items) || !Number.isInteger(expected) || items.length !== expected || pages < 1) {
    throw new Error(`Incomplete partition ${districtCode}/${month}`);
  }
  const normalized = items.map((item, index) => normalizeTrade(item, districtCode, month, index + 1));
  const countStmt = db.prepare('SELECT COUNT(*) AS count FROM transactions WHERE district_code=? AND contract_month=?');
  const previousCount = countStmt.get(districtCode, month).count;
  const syncedAt = new Date().toISOString();
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('DELETE FROM transactions WHERE district_code=? AND contract_month=?').run(districtCode, month);
    const insert = db.prepare(`INSERT INTO transactions (
      district_code,contract_month,source_ordinal,apt_seq,apt_name,legal_dong_code,legal_dong_name,jibun,
      exclusive_area,deal_amount,contract_date,floor,cancelled,cancellation_type,cancellation_date,
      direct_trade,dealing_type,registration_date,raw_json,synced_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    for (const trade of normalized) insert.run(
      trade.districtCode, trade.contractMonth, trade.sourceOrdinal, trade.aptSeq, trade.aptName,
      trade.legalDongCode, trade.legalDongName, trade.jibun, trade.exclusiveArea, trade.dealAmount,
      trade.contractDate, trade.floor, Number(trade.cancelled), trade.cancellationType,
      trade.cancellationDate, Number(trade.directTrade), trade.dealingType,
      trade.registrationDate, trade.rawJson, syncedAt,
    );
    db.prepare(`INSERT INTO transaction_sync_history
      (district_code,contract_month,attempted_at,status,previous_count,new_count,page_count)
      VALUES (?,?,?,'SUCCESS',?,?,?)`).run(districtCode, month, syncedAt, previousCount, normalized.length, pages);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return { previousCount, newCount: normalized.length, syncedAt };
}

export function recordFailure(db, districtCode, month, error) {
  const code = String(error.code ?? 'UNKNOWN');
  const message = String(error.message ?? error).slice(0, 500);
  db.prepare(`INSERT INTO transaction_sync_history
    (district_code,contract_month,attempted_at,status,error_code,error_message)
    VALUES (?,?,?,'FAILED',?,?)`).run(districtCode, month, new Date().toISOString(), code, message);
}
