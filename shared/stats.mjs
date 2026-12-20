// @ts-check
import { tokenMeter } from './usage.mjs'
/** @typedef {import('./usage.mjs').UsageRow & {at?: number | null, duration?: number | null, state: string, title: string, toolCall?: boolean}} Entry */
/** @typedef {{name: string, calls: number, timed: number, total: number, failed: number}} Tool */

const LIMIT = 10
/** @param {number | null | undefined} value @returns {value is number} */
const time = value => value != null && Number.isFinite(value) && value >= 0 && value <= 8.64e15

/**
 * Count actual calls, including child calls. A tool message or an orphan result
 * has no call of its own. Only explicit success and failure settle the rate.
 * @param {Iterable<Entry>} entries All visible entries in the session.
 * @param {'native'|'import'} [source] Native turns carry snapshots, imported messages carry requests.
 * @returns Elapsed time, call outcomes, ranked tool times and recorded token usage.
 */
export function summarize(entries, source = 'native') {
  const meter = tokenMeter(source)
  let start = Infinity, end = -Infinity, calls = 0, failed = 0, settled = 0, timed = 0
  let timestamps = 0
  /** @type {Map<string, Tool>} */
  const tools = new Map()
  for (const entry of entries) {
    meter.observe(entry)
    const duration = entry.state !== 'running' && time(entry.duration) ? entry.duration : null
    if (time(entry.at)) {
      timestamps += duration == null ? 1 : 2
      start = Math.min(start, entry.at)
      end = Math.max(end, entry.at + (duration ?? 0))
    }
    if (!entry.toolCall) continue
    calls++
    const name = entry.title
    let tool = tools.get(name)
    if (!tool) {
      tool = { name, calls: 0, timed: 0, total: 0, failed: 0 }
      tools.set(name, tool)
    }
    tool.calls++
    if (entry.state === 'done' || entry.state === 'failed') settled++
    if (entry.state === 'failed') {
      tool.failed++
      failed++
    }
    if (duration !== null) {
      tool.total += duration
      tool.timed++
      timed++
    }
  }
  const ranked = [...tools.values()].filter(tool => tool.timed)
  ranked.sort((a, b) => b.total - a.total || b.calls - a.calls || a.name.localeCompare(b.name, 'en'))
  return {
    elapsed: timestamps > 1 ? end - start : null,
    calls, failed, settled, timed, failureRate: settled ? failed / settled : null,
    ranked: ranked.slice(0, LIMIT), rankedCount: ranked.length, tokens: meter.finish()
  }
}
