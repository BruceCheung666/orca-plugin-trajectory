// @ts-check

/**
 * @typedef {'input'|'wait'|'output'|'tools'|'approval'|'other'} Phase
 * @typedef {'recorded'|'estimated'|'unknown'} Basis
 * @typedef {{id?: string, kind?: string, state?: string, turn?: string, opener?: string,
 *   at?: number | null, duration?: number | null, firstUpdate?: number, lastUpdate?: number,
 *   prompt?: 'approval'|'automatic'|'question', toolCall?: boolean, child?: boolean, request?: number}} TimingRow
 * @typedef {{row: TimingRow, at: number, end: number, first: number, last: number,
 *   duration: number | null, updated: boolean}} Event
 * @typedef {{phase: Phase, basis: Basis, id: string, startMs: number, endMs: number}} Mark
 * @typedef {{startMs: number, endMs: number}} Range
 * @typedef {Range & {phase: Phase|'idle', basis: Basis}} Interval
 */

/** The order of the six fixed lanes, before the individual agents.
 * @type {Phase[]} */
export const phases = ['input', 'wait', 'output', 'tools', 'approval', 'other']

/** @param {number | null | undefined} ms @returns {ms is number} */
export const stamp = ms => ms != null && Number.isFinite(ms) && ms >= 0 && ms <= 8.64e15

/** @param {TimingRow} row @returns A settled duration, including a recorded zero. */
export function durationOf(row) {
  if (row.state === 'running' || !stamp(row.duration)) return null
  return stamp(row.at) && !stamp(row.at + row.duration) ? null : row.duration
}

/** @param {TimingRow} row @returns {Phase} */
export function phaseOf(row) {
  if (row.prompt) return row.prompt === 'question' ? 'input' : 'approval'
  if ((row.kind === 'turn' && !row.child) || row.kind === 'user') return 'input'
  if (row.kind === 'assistant') return 'output'
  if (row.toolCall || row.kind === 'tool') return 'tools'
  return 'other'
}

/** @param {TimingRow} row @returns {Event | null} */
function eventOf(row) {
  const at = row.at
  if (!stamp(at)) return null
  const duration = durationOf(row)
  const end = at + (duration ?? 0)
  const first = row.firstUpdate, last = row.lastUpdate
  if (stamp(first) && stamp(last) && at <= first && first <= last &&
      (row.request == null || last <= end)) {
    return { row, at, end: Math.max(end, last), first, last, duration, updated: true }
  }
  return { row, at, end, first: at, last: end, duration, updated: false }
}

/**
 * Fold only proven gaps between consecutive root turns. A user opener may
 * predate its turn. Never hide intervening work, including child runs.
 * @param {Event[]} heads @param {Event[]} events @param {Map<string, number>} users
 */
function idleWindows(heads, events, users) {
  /** @type {Range[]} */
  const gaps = []
  if (heads.length < 2) return gaps
  const byTime = [...events].sort((a, b) => a.at - b.at)
  let index = 0, busyUntil = -Infinity
  for (let i = 1; i < heads.length; i++) {
    const prev = heads[i - 1], next = heads[i]
    if (prev.duration == null) continue
    const startMs = prev.end
    const endMs = Math.min(next.at, users.get(next.row.opener ?? '') ?? next.at)
    if (endMs <= startMs) continue
    while (index < byTime.length && byTime[index].at < endMs) {
      const event = byTime[index++]
      if (event.row.state === 'running') return gaps
      busyUntil = Math.max(busyUntil, event.end)
    }
    if (busyUntil <= startMs) gaps.push({ startMs, endMs })
  }
  return gaps
}

/**
 * Automatic decisions have no call ID. Require one matching lifecycle in
 * the same turn and exactly one decision for that call.
 * @param {Event[]} events @returns {Map<Event, Event>}
 */
function decisions(events) {
  /** @type {Map<Event, Event>} */
  const result = new Map()
  if (!events[0]?.row.turn || !events.some(e => e.row.prompt === 'automatic')) return result
  const edges = []
  for (const e of events) {
    if (e.row.toolCall && e.updated && e.first < e.last) {
      edges.push({ at: e.first, order: 0, e }, { at: e.last, order: 2, e })
    } else if (e.row.prompt === 'automatic') edges.push({ at: e.at, order: 1, e })
  }
  /** @type {Set<Event>} */
  const active = new Set()
  /** @type {Map<Event, Event>} */
  const seen = new Map()
  for (const { order, e } of edges.sort((a, b) => a.at - b.at || a.order - b.order)) {
    if (order === 0) active.add(e)
    else if (order === 2) active.delete(e)
    else if (active.size === 1 && !e.row.child) {
      const [tool] = active
      if (tool.row.child || e.at <= tool.first || e.at > tool.last - (tool.duration ?? 0)) continue
      const previous = seen.get(tool)
      if (previous) result.delete(previous)
      else {
        seen.set(tool, e)
        result.set(e, tool)
      }
    }
  }
  return result
}

/** @param {Event[]} events @param {Event | undefined} head @param {boolean} imported
 * @param {Mark[]} marks @param {boolean} uncertain */
function traceTurn(events, head, imported, marks, uncertain) {
  const approvals = decisions(head && !uncertain ? events : [])
  const reviewed = new Map([...approvals].map(([review, tool]) => [tool, review.at]))
  let ready = head?.at
  const limit = head?.duration != null ? head.end : Infinity
  for (const e of events) {
    const { row, at, first, last, end, duration, updated } = e
    const id = row.id ?? ''
    /** @param {Phase} phase @param {number} startMs @param {number} endMs @param {Basis} basis */
    const mark = (phase, startMs, endMs, basis) => marks.push({ phase, id, startMs, endMs, basis })
    const root = !row.child && !imported && !uncertain && Boolean(row.turn)
    const response = row.kind === 'assistant' || row.toolCall
    if (root && response && ready != null && first > ready && first <= limit) {
      mark('wait', ready, first, 'estimated')
    }
    if (row.toolCall) {
      // Durations exclude automatic review. Position recorded execution at
      // completion when a lifecycle is available, preserving the raw duration.
      const decision = reviewed.get(e)
      if (duration != null) {
        const start = updated ? Math.max(at, last - duration) : at
        mark('tools', start, start + duration, 'recorded')
      } else if (updated && row.state !== 'running' && last > first) {
        mark('tools', decision ?? first, last, 'estimated')
      } else mark('tools', at, at, 'recorded')
    } else if (row.kind === 'assistant') {
      if (imported) {
        const until = updated ? first : end
        if (duration != null && until > at && (updated || row.state === 'done')) mark('wait', at, until, 'estimated')
        mark('output', until, updated ? last : until, 'recorded')
      } else {
        mark('output', first, last, updated && first !== last ? 'estimated' : 'recorded')
      }
    } else if (row.prompt === 'automatic') {
      const tool = approvals.get(e)
      mark('approval', tool?.first ?? at, at, tool ? 'estimated' : 'recorded')
      continue
    } else {
      mark(phaseOf(row), at, row.kind === 'user' ? at : end, 'recorded')
    }
    if (!root) continue
    // A point with an unknown finish cannot start the next wait. A concurrent
    // call can extend the window but cannot move the cursor backwards.
    if (response || row.prompt) {
      ready = duration != null || (updated && row.state !== 'running' && last > first)
        ? Math.max(ready ?? 0, end) : undefined
    } else if (row.kind !== 'user' || at > (head?.at ?? 0)) ready = undefined
  }
}

// A wall-clock millisecond is charged only once. Explicit prompts and recorded
// work precede estimates, including when a subagent overlaps the main thread.
/** @type {Array<{phase: Phase|'idle', basis: Basis}>} */
const priority = [
  { phase: 'idle', basis: 'recorded' },
  { phase: 'approval', basis: 'recorded' }, { phase: 'input', basis: 'recorded' },
  { phase: 'tools', basis: 'recorded' }, { phase: 'output', basis: 'recorded' },
  { phase: 'approval', basis: 'estimated' }, { phase: 'tools', basis: 'estimated' },
  { phase: 'output', basis: 'estimated' }, { phase: 'wait', basis: 'estimated' },
  { phase: 'other', basis: 'unknown' }
]

/** @param {Mark[]} marks @param {Range[]} gaps @param {number} start @param {number} end */
function partition(marks, gaps, start, end) {
  const edges = [{ at: end, key: 0, change: 0 }]
  /** @param {Range} span @param {number} key */
  const add = (span, key) => {
    if (key < 0 || span.endMs <= span.startMs) return
    edges.push({ at: span.startMs, key, change: 1 }, { at: span.endMs, key, change: -1 })
  }
  for (const gap of gaps) add(gap, 0)
  for (const m of marks) add(m, priority.findIndex(p => p.phase === m.phase && p.basis === m.basis))
  edges.sort((a, b) => a.at - b.at)
  const counts = priority.map(() => 0)
  counts[counts.length - 1] = 1
  /** @type {Interval[]} */
  const result = []
  let cursor = start
  for (const { at, key, change } of edges) {
    if (at > cursor) {
      const type = priority[counts.findIndex(n => n > 0)]
      const prev = result.at(-1)
      if (prev && prev.phase === type.phase && prev.basis === type.basis) prev.endMs = at
      else result.push({ ...type, startMs: cursor, endMs: at })
      cursor = at
    }
    counts[key] += change
  }
  return result
}

/**
 * @param {Interval[]} intervals Exclusive intervals for the unfiltered timeline.
 * @param {number | null} elapsed Wall-clock length of the requested range.
 * @param {number} start First millisecond to count.
 * @returns Phase shares within the range, preserving the original overlap priorities.
 */
export function composition(intervals, elapsed, start) {
  if (elapsed == null) return null
  const stages = phases.map(phase => ({ phase, durationMs: 0, estimatedMs: 0 }))
  let idleMs = 0
  for (const { phase, basis, startMs, endMs } of intervals) {
    if (startMs >= start + elapsed) break
    const ms = Math.min(endMs, start + elapsed) - Math.max(startMs, start)
    if (ms <= 0) continue
    if (phase === 'idle') idleMs += ms
    else {
      const stage = stages[phases.indexOf(phase)]
      stage.durationMs += ms
      if (basis === 'estimated') stage.estimatedMs += ms
    }
  }
  const activeMs = elapsed - idleMs
  return { activeMs, idleMs, idleShare: elapsed ? idleMs / elapsed : null,
    stages: stages.map(s => ({ ...s, share: activeMs ? s.durationMs / activeMs : null })) }
}

/**
 * Build parallel chart marks, exclusive report intervals and a common clock.
 * Missing turn heads on a partial page never create a synthetic first wait.
 * @param {TimingRow[]} rows Ordered visible records, including loaded turn headers.
 * @param {'native'|'import'} [source] Only imported attempts have request numbers.
 * @param {TimingRow | null} [previous] Header for a turn that began before the loaded page.
 * @returns The same elapsed span and phase totals for the chart, statistics and exports.
 */
export function analyzeTime(rows, source = rows.some(r => r.request != null) ? 'import' : 'native', previous = null) {
  const events = [], heads = []
  /** @type {Map<string, number>} */
  const users = new Map()
  /** @type {Map<string, Event>} */
  const turns = new Map()
  /** @type {Map<string, Event[]>} */
  const groups = new Map()
  /** @type {Mark[]} */
  const marks = []
  let start = Infinity, end = -Infinity, stamps = 0, complete = true, missingHead = false
  /** @type {Set<string>} */
  const uncertain = new Set()
  for (const row of rows) {
    const e = eventOf(row)
    if (!e) {
      if (row.kind === 'turn' && !row.child) missingHead = true
      else {
        complete = false
        uncertain.add(row.turn ?? '')
      }
      continue
    }
    events.push(e)
    start = Math.min(start, e.at)
    end = Math.max(end, e.end)
    stamps += e.duration != null || e.end > e.at ? 2 : 1
    if (row.kind === 'user' && !row.child && row.id) users.set(row.id, e.at)
    if (row.kind === 'turn' && !row.child) {
      heads.push(e)
      if (row.id) turns.set(row.id, e)
      marks.push({ id: row.id ?? '', phase: 'input', basis: 'recorded', startMs: e.at, endMs: e.at })
      continue
    }
    const key = row.turn ?? ''
    let group = groups.get(key)
    if (!group) groups.set(key, group = [])
    group.push(e)
  }
  for (const [key, group] of groups) traceTurn(group, turns.get(key), source === 'import', marks, uncertain.has(key))
  // A continued turn can bound a gap without bringing unloaded history into
  // the clock or treating its first visible event as the first response.
  if (previous?.kind === 'turn' && !previous.child && previous.id && groups.has(previous.id) && !turns.has(previous.id)) {
    const prior = eventOf(previous)
    if (prior && prior.at <= start && prior.end >= start) heads.unshift(prior)
  }
  const gaps = complete && !missingHead ? idleWindows(heads, events, users) : []
  const elapsed = stamps > 1 ? end - start : null
  const intervals = elapsed ? partition(marks, gaps, start, end) : []
  return { start, end, complete, elapsed, marks, gaps, intervals, breakdown: composition(intervals, elapsed, start) }
}
