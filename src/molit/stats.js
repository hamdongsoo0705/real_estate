function asRecord(trade) {
  if (!trade) return null;
  return { dealAmount: trade.deal_amount, contractDate: trade.contract_date,
    floor: trade.floor, directTrade: Boolean(trade.direct_trade),
    exclusiveArea: trade.exclusive_area, aptSeq: trade.apt_seq };
}

function daysBefore(iso, days) {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function summarizeTrades(rows, cutoff, { excludeDirect = false } = {}) {
  const trades = rows.filter((trade) => !trade.cancelled && trade.contract_date >= '2020-01-01'
    && trade.contract_date <= cutoff && (!excludeDirect || !trade.direct_trade));
  const byLow = [...trades].sort((a, b) => a.deal_amount - b.deal_amount
    || a.contract_date.localeCompare(b.contract_date));
  const byHigh = [...trades].sort((a, b) => b.deal_amount - a.deal_amount
    || a.contract_date.localeCompare(b.contract_date));
  const byRecent = [...trades].sort((a, b) => b.contract_date.localeCompare(a.contract_date)
    || b.deal_amount - a.deal_amount);
  const recent30 = trades.filter((trade) => trade.contract_date >= daysBefore(cutoff, 29));
  const recent90 = trades.filter((trade) => trade.contract_date >= daysBefore(cutoff, 89));
  return {
    cutoff, excludeDirect, validCount: trades.length,
    lowest: asRecord(byLow[0]), highest: asRecord(byHigh[0]), latest: asRecord(byRecent[0]),
    recent30Count: recent30.length, recent90Count: recent90.length,
    recent90Median: median(recent90.map((trade) => trade.deal_amount)),
    dataStartDate: trades.length ? [...trades].sort((a, b) => a.contract_date.localeCompare(b.contract_date))[0].contract_date : null,
  };
}

function rate(numerator, denominator) {
  return denominator > 0 && Number.isFinite(numerator) ? Math.round(numerator / denominator * 10000) / 100 : null;
}

export function compareAskToTrades(ask, stats) {
  const low = stats.lowest?.dealAmount ?? null;
  const high = stats.highest?.dealAmount ?? null;
  const recent = stats.latest?.dealAmount ?? null;
  return {
    actualLowVsAskPercent: low == null ? null : rate(low - ask, ask),
    actualHighVsAskPercent: high == null ? null : rate(high - ask, ask),
    currentAskDiscountToRecentPercent: recent == null ? null : rate(ask - recent, recent),
    currentAskDiscountToRecent90MedianPercent: stats.recent90Median == null ? null
      : rate(ask - stats.recent90Median, stats.recent90Median),
    historicalPricePositionPercent: low == null || high == null || low === high ? null
      : rate(ask - low, high - low),
  };
}

export function mappedTradeStats(db, mapping, cutoff, tolerance = 0.05) {
  if (mapping?.status !== 'APPROVED' || !mapping.districtCode || !mapping.aptSeq
    || !Number.isFinite(Number(mapping.exclusiveArea))) return null;
  const trades = db.prepare(`SELECT * FROM transactions WHERE district_code=? AND apt_seq=?
    AND ABS(exclusive_area - ?) <= ? AND contract_date BETWEEN '2020-01-01' AND ?`)
    .all(mapping.districtCode, mapping.aptSeq, Number(mapping.exclusiveArea), tolerance, cutoff);
  const lastSync = db.prepare(`SELECT MAX(attempted_at) AS last_synced_at FROM transaction_sync_history
    WHERE district_code=? AND status='SUCCESS'`).get(mapping.districtCode).last_synced_at;
  return { ...summarizeTrades(trades, cutoff),
    excludingDirect: summarizeTrades(trades, cutoff, { excludeDirect: true }),
    lastSyncedAt: lastSync, matchedTradeCount: trades.length,
    mappingStatus: mapping.status, mappingEvidence: mapping.evidence ?? null };
}
