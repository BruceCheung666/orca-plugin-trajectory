// @ts-check
import { buckets, cacheRate } from '../shared/usage.mjs'

/** @typedef {ReturnType<typeof import('./i18n.mjs').presentation>} Language */
/** @typedef {ReturnType<typeof import('../shared/stats.mjs').summarize>['tokens']} Tokens */

/**
 * @param {import('../shared/usage.mjs').Usage} usage One response or a sum of recorded buckets.
 * @param {Language} language Panel formatters.
 * @param {Tokens} [report] Coverage and weighted rate for a full report.
 * @returns Label/value pairs for details, statistics and Markdown.
 */
export function usageFacts(usage, language, report) {
  const { number, percent, t } = language
  /** @type {string[][]} */
  const facts = []
  /** @param {string} label @param {string} value @param {number} n */
  function add(label, value, n) {
    if (report && n && n < report.requests) value += ' · ' + n + '/' + report.requests
    facts.push([label, value])
  }
  for (const key of buckets) {
    const value = usage[key]
    if (value != null) add(t[key], number(value), report?.coverage[key] ?? 0)
  }
  const rate = report ? report.rate : cacheRate(usage)
  if (rate != null) add(t.cacheRate, percent(rate), report?.rated ?? 0)
  else if (report) add(t.cacheRate, t.notRecorded, 0)
  return facts
}

/** @param {Tokens} report @param {Language} language @returns Display scope and coverage. */
export function usageSummary(report, language) {
  const { t } = language
  const facts = usageFacts(report.totals, language, report)
  const label = language.contextLabel(report.context)
  if (label) facts.unshift([t.latestContext, label])
  let note = t.noUsage
  if (report.source === 'import') note = t.requestCoverage(report.measured, report.requests)
  else if (report.measured) note = t.responseOnly
  const partial = report.source === 'import' &&
    [...Object.values(report.coverage), report.rated].some(n => n && n < report.requests)
  return { facts, note, partial }
}
