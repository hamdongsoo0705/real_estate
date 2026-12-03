import { kstDate } from '../analysis.js';

export function reportCutoff(now = new Date()) {
  const today = kstDate(now.toISOString());
  const yesterday = new Date(`${today}T00:00:00Z`);
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  return yesterday.toISOString().slice(0, 10);
}

export function monthOf(date) { return String(date).slice(0, 7).replace('-', ''); }

export function addMonths(month, offset) {
  const date = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(4, 6)) - 1 + offset, 1));
  return `${date.getUTCFullYear()}${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function monthsBetween(start, end) {
  if (!/^\d{6}$/.test(start) || !/^\d{6}$/.test(end) || start > end) throw new Error('Invalid month range');
  const months = [];
  for (let month = start; month <= end; month = addMonths(month, 1)) months.push(month);
  return months;
}

export function monthsForMode(mode, config, cutoff = reportCutoff()) {
  const last = monthOf(cutoff);
  const count = mode === 'daily' ? config.dailyMonths : mode === 'monthly' ? config.monthlyMonths : null;
  if (mode === 'initial' || mode === 'full') return monthsBetween(config.startMonth, last);
  if (count == null) throw new Error(`Unknown sync mode: ${mode}`);
  return monthsBetween(addMonths(last, 1 - count), last);
}

export function autoMode(config, now = new Date()) {
  const today = kstDate(now.toISOString());
  const day = Number(today.slice(8));
  const month = Number(today.slice(5, 7));
  if (day === 1 && config.fullSyncMonths.includes(month)) return 'full';
  if (day === 1) return 'monthly';
  return 'daily';
}
