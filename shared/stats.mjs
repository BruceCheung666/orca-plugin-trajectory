// @ts-check
import { tokenMeter } from './usage.mjs'
import { analyzeTime, durationOf } from './phases.mjs'
/** @typedef {import('./usage.mjs').UsageRow & import('./phases.mjs').TimingRow & {state: string, title: string}} Entry */
/** @typedef {{name: string, calls: number, timed: number, total: number, failed: number}} Tool */

const LIMIT = 10

/**
 * Count actual calls, including child calls. A tool message or an orphan result
 * has no call of its own. Only explicit success and failure settle the rate.
 * @param {Entry[]} entries All visible entries in the session.
 * @param {'native'|'import'} [source] Native turns carry snapshots, imported messages carry requests.
 * @param {ReturnType<typeof analyzeTime>} [analysis] Reuse the report's time intervals.
 * @returns Elapsed time, call outcomes, ranked tool times and recorded token usage.
 */
export function summarize(entries, source = 'native', analysis = analyzeTime(entries, source)) {
  const meter = tokenMeter(source)
  let calls = 0, failed = 0, settled = 0, timed = 0
  /** @type {Map<string, Tool>} */
  const tools = new Map()
  for (const entry of entries) {
    meter.observe(entry)
    if (!entry.toolCall) continue
    const duration = durationOf(entry)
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
    elapsed: analysis.elapsed, breakdown: analysis.breakdown,
    calls, failed, settled, timed, failureRate: settled ? failed / settled : null,
    ranked: ranked.slice(0, LIMIT), rankedCount: ranked.length, tokens: meter.finish()
  }
}
