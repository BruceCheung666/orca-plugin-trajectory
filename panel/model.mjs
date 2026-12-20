// @ts-check
import en from '../locales/en.mjs'
import { MASK } from '../shared/redact.mjs'
import { analyzeTime, stamp, phaseOf, phases } from '../shared/phases.mjs'
export { stamp, phases }

/**
 * @typedef {'failed' | 'interrupted' | 'running' | 'idle' | 'done' | 'ended' | 'unknown' | ''} State
 * @typedef {import('../shared/phases.mjs').TimingRow & {id: string, kind: string, title: string, preview?: string, state: State,
 *   number?: number, turn?: string, opener?: string, child?: boolean, call?: string,
 *   agent?: string, agentKey?: string, parentAgent?: string, parentAgentKey?: string, background?: boolean,
 *   agentLabel?: string, agentTokens?: number, parent?: string, parentId?: string | null, toolCall?: boolean,
 *   at?: number | null, duration?: number | null, attempt?: number, request?: number, step?: number | null,
 *   exitCode?: number, truncated?: boolean, partial?: boolean,
 *   context?: import('../shared/usage.mjs').Context | null, usage?: import('../shared/usage.mjs').Usage}} Row
 * @typedef {{key: string, index: number, name: string, label: string, parent: string, count: number, tokens?: number}} Track
 * @typedef {{head?: Row, key: string, label: string, rows: Row[]}} Group
 * @typedef {{id: string, lane: number, run: boolean, band: number, x: number, w: number, color: string,
 *   phase: import('../shared/phases.mjs').Phase, basis: import('../shared/phases.mjs').Basis,
 *   at: number | null, duration: number | null}} Point
 */

/** @param {Row} r */
export const bad = r => r.state === 'failed' || r.state === 'interrupted' || r.state === 'unknown'
/** @param {Row} r */
export const lane = r => phases.indexOf(phaseOf(r))

/** @param {Row} row @returns Parent agent, or the main thread. */
function parentKey(row) {
  if (row.parentAgentKey) return row.parentAgentKey
  return row.parentAgent && !row.parentAgent.includes(MASK) ? row.parentAgent : ''
}

/** @param {Row} row @returns The producing agent. A nested tool ID cannot name an agent. */
export function agentKey(row) {
  if (row.background) return parentKey(row)
  if (row.agentKey) return row.agentKey
  return row.agent && !row.agent.includes(MASK) ? row.agent : ''
}

/** @param {Row[]} rows @param {typeof en} t */
function agentTracks(rows, t) {
  /** @type {Map<string, Track>} */
  const tracks = new Map()
  for (const row of rows) {
    const key = agentKey(row)
    if (!key) continue
    let track = tracks.get(key)
    if (!track) {
      const index = tracks.size
      track = { key, index, name: t.agentNumber(index + 1), label: '', parent: '', count: 0 }
      tracks.set(key, track)
    }
    track.count++
    if (row.background) continue
    if (row.agentLabel) track.label = row.agentLabel
    if (parentKey(row) && parentKey(row) !== key) track.parent = parentKey(row)
    if (row.agentTokens != null) track.tokens = row.agentTokens
  }
  return tracks
}

/** @param {Row[]} rows @param {number} earlier @param {Row | null} previous @param {typeof en} t */
export function organize(rows, earlier = 0, previous = null, t = en) {
  /** @type {Map<string, Row & {continued: boolean, number: number}>} */
  const turns = new Map()
  /** @type {Map<string, string>} */
  const openers = new Map()
  /** @type {Map<string, string | null>} */
  const owners = new Map()
  /** @type {Map<string, Row & {group?: string}>} */
  const lookup = new Map()
  /** @type {Map<string, Group>} */
  const groups = new Map()
  const events = []
  /** @param {Row} r @param {number} n @param {boolean} continued */
  const mark = (r, n, continued) => {
    const head = { ...r, number: r.number ?? n, continued }
    turns.set(r.id, head)
    if (r.opener) openers.set(r.opener, r.id)
    lookup.set(r.id, head)
  }
  if (previous) mark(previous, earlier, true)
  let n = earlier
  for (const r of rows) {
    if (r.kind === 'turn' && !r.child) mark(r, ++n, false)
    else if (r.call && !r.call.includes(MASK)) {
      const id = JSON.stringify([r.turn || '', agentKey(r), r.call])
      owners.set(id, owners.has(id) ? null : r.id)
    }
  }
  const children = new Map()
  for (const row of rows) {
    const isTurn = row.kind === 'turn' && !row.child
    const key = openers.get(row.id) || row.turn || ''
    let group = groups.get(key)
    if (!group) {
      const head = turns.get(key)
      let label = key ? t.otherTurns : t.outsideTurns
      if (head) label = t.turnNumber(head.number) + (head.continued ? ' · ' + t.continued : '')
      group = { key, head, label, rows: [] }
      groups.set(key, group)
    }
    if (isTurn) continue
    const parentId = row.parent ? owners.get(JSON.stringify([key, parentKey(row), row.parent])) ?? null : null
    const record = { ...row, group: key, parentId: parentId !== row.id ? parentId : null }
    if (record.parentId) children.set(record.parentId, (children.get(record.parentId) ?? 0) + 1)
    events.push(record)
    group.rows.push(record)
    lookup.set(row.id, record)
  }
  return { groups: [...groups.values()], events, children, lookup, tracks: agentTracks(events, t) }
}

/**
 * @param {ReturnType<typeof organize>} data @param {string} query @param {string} filter
 * @param {Set<string>} folded @param {Set<string>} hidden @param {typeof en} t
 * @param {string} focus Selected agent, or empty for all tracks.
 * @param {Set<string> | null} selection Entries active in the selected interval, before list filters.
 */
export function selectRows(data, query, filter, folded, hidden, t = en, focus = '', selection = null) {
  const search = query.trim().toLowerCase()
  /** @param {Row} row */
  const matches = row => {
    if (focus && agentKey(row) !== focus) return false
    if (filter === 'talk' && !['user', 'assistant'].includes(row.kind)) return false
    if (filter === 'tool' && row.kind !== 'tool') return false
    if (filter === 'bad' && !bad(row)) return false
    if (!search) return true
    const text = [row.title, row.preview, row.state && t[row.state], row.call, row.agent]
    const track = data.tracks.get(agentKey(row))
    if (track) text.push(track.name, track.label)
    if (row.child) text.push(row.background ? t.background : track ? t.agent : t.child)
    return text.join(' ').toLowerCase().includes(search)
  }
  const list = [], shown = []
  const filtered = Boolean(focus || search || filter !== 'all')
  const searching = filtered || Boolean(selection)
  // Keep context outside the selection on the chart. Only list filters hide markers.
  const markers = filtered ? new Set() : null
  for (const group of data.groups) {
    const rows = group.rows.filter(row => {
      if (!matches(row)) return false
      markers?.add(row.id)
      return !selection || selection.has(row.id)
    })
    if (searching && !rows.length && (selection || !group.head || !matches(group.head))) continue
    const closed = !searching && folded.has(group.key)
    list.push({ type: 'group', group, closed, size: rows.length, top: 0, height: 35 })
    for (const row of rows) {
      shown.push(row)
      if (closed) continue
      let ancestor = row.parentId
      let skip = false
      for (let d = 0; !searching && ancestor && d < 32; d++) {
        if (hidden.has(ancestor)) { skip = true; break }
        ancestor = data.lookup.get(ancestor)?.parentId
      }
      if (!skip) list.push({ type: 'entry', row, top: 0, height: 49 })
    }
  }
  let height = 0
  for (const entry of list) {
    entry.top = height
    height += entry.height
  }
  return { list, shown, height, searching, markers }
}

/** Map the same source times for every track. Breaks have zero width on a
 * folded axis, while the labels and tooltips retain their wall-clock times.
 * @param {ReturnType<typeof analyzeTime>} analysis @param {boolean} fold
 * @param {number} count Number of events on an untimed axis.
 */
function timeScale({ start, end, gaps, breakdown, complete }, fold, count) {
  const timed = complete && end > start
  const folded = Boolean(fold && gaps.length && breakdown?.activeMs)
  const span = timed ? end - start - (folded ? breakdown?.idleMs ?? 0 : 0) : Math.max(count, 1)
  let skipped = 0
  const breaks = (timed ? gaps : []).map(({ startMs, endMs }) => {
    const x = (startMs - start - skipped) / span
    if (folded) skipped += endMs - startMs
    return { x, w: folded ? 0 : (endMs - startMs) / span, startMs, endMs, skipped }
  })
  /** @param {number} value @param {boolean} inverse @param {boolean} before */
  function preceding(value, inverse, before) {
    let low = 0, high = folded ? breaks.length : 0
    while (low < high) {
      const mid = (low + high) >>> 1
      const boundary = inverse ? breaks[mid].x : breaks[mid].endMs
      // Adding a projected width to its left edge can shift the seam by a few ulps.
      const same = inverse ? Math.abs(boundary - value) <= 4 * Number.EPSILON : boundary === value
      if (same ? !before : boundary < value) low = mid + 1
      else high = mid
    }
    return low
  }
  /** @param {number} value Wall time or an event offset. */
  function position(value) {
    if (!timed) return value / span
    const i = preceding(value, false, false)
    if (folded && i < breaks.length && value >= breaks[i].startMs) return breaks[i].x
    return (value - start - (i ? breaks[i - 1].skipped : 0)) / span
  }
  /** At a collapsed gap the left window edge starts after it and the right edge ends before it.
   * @param {number} fraction @param {boolean} [before] */
  function valueAt(fraction, before = false) {
    if (!timed) {
      const offset = fraction * span
      const nearest = Math.round(offset)
      return Math.abs(offset - nearest) <= 4 * Number.EPSILON * span ? nearest : offset
    }
    if (fraction <= 0) return start
    if (fraction >= 1) return end
    const i = preceding(fraction, true, before)
    return start + fraction * span + (i ? breaks[i - 1].skipped : 0)
  }
  return { folded, position, valueAt, span, breaks, middle: valueAt(.5) }
}

/** Show overlapping tool calls in separate bands where space permits.
 * @param {Point[]} points
 */
function splitTools(points) {
  const tools = points.filter(p => p.lane === phases.indexOf('tools') && p.w > 0).sort((a, b) => a.x - b.x)
  let latest
  for (const tool of tools) {
    if (latest && tool.x < latest.x + latest.w) {
      if (!latest.band) latest.band = 1
      tool.band = latest.band === 1 ? 2 : 1
    }
    if (!latest || tool.x + tool.w > latest.x + latest.w) latest = tool
  }
}

/** A single axis uses either timestamps or ordinals for all entries.
 * @param {Row[]} rows Plotted events, excluding group headers.
 * @param {Row[]} bounds Loaded entries, including turn starts and ends.
 * @param {Map<string, Track>} tracks All agents in the loaded timeline, before filtering.
 * @param {boolean} fold Collapse inter-turn gaps on the chart only.
 * @param {Row | null} previous Continued turn when the first visible page starts mid-turn.
 */
export function chart(rows, bounds = rows, tracks = agentTracks(rows, en), fold = false, previous = null) {
  const analysis = analyzeTime(bounds, undefined, previous)
  const { start, end, complete, breakdown } = analysis
  const timed = complete && end > start
  const scale = timeScale(analysis, timed && fold, rows.length)
  const { position } = scale
  const byId = new Map(bounds.map(r => [r.id, r]))
  /** @type {Point[]} */
  const points = []
  /** @param {Row | undefined} row @param {import('../shared/phases.mjs').Phase} phase
   * @param {import('../shared/phases.mjs').Basis} basis @param {number} x @param {number} w
   * @param {number | null} at @param {number | null} duration */
  function point(row, phase, basis, x, w, at, duration) {
    const track = row && tracks.get(agentKey(row))
    const index = track ? track.index + phases.length : phases.indexOf(phase)
    let color = track ? 'agent' + track.index % 4 : phase
    if (row && phase !== 'wait') {
      if (bad(row)) color = 'bad'
      else if (row.state === 'running') color = 'live'
    }
    points.push({ id: row?.id ?? '', lane: index, run: Boolean(row?.agentLabel), band: 0,
      x, w, color, phase, basis, at, duration })
  }
  if (timed) {
    for (const { phase, startMs, endMs } of analysis.intervals) {
      if (phase === 'other') point(undefined, phase, 'unknown', position(startMs),
        position(endMs) - position(startMs), startMs, endMs - startMs)
    }
    for (const { phase, basis, startMs, endMs, id } of analysis.marks) {
      const row = byId.get(id)
      const startX = position(startMs)
      point(row, phase, basis, startX, position(endMs) - startX, startMs, endMs - startMs)
    }
    splitTools(points)
  } else {
    rows.forEach((r, i) => point(r, phaseOf(r), 'recorded', (i + 0.5) / rows.length, 0, r.at ?? null, r.duration ?? null))
  }
  return { points, start, end, timed, ...scale, breakdown, intervals: analysis.intervals }
}

const perPage = 4

/** Keep the time scale and main lanes fixed while paging through many agents.
 * @param {ReturnType<typeof chart>['points']} points
 * @param {Map<string, Track>} tracks
 * @param {number} page Zero-based page.
 * @param {Set<string> | null} matches Entry IDs after filtering.
 */
export function chartPage(points, tracks, page, matches = null) {
  const pages = Math.max(1, Math.ceil(tracks.size / perPage))
  const current = Math.min(Math.max(page, 0), pages - 1)
  const start = current * perPage
  const visible = [...tracks.values()].slice(start, start + perPage)
  const markers = []
  for (const p of points) {
    if (matches && !matches.has(p.id)) continue
    if (p.lane < phases.length) markers.push(p)
    else if (p.lane >= start + phases.length && p.lane < start + phases.length + visible.length) {
      markers.push({ ...p, lane: p.lane - start })
    }
  }
  return { markers, visible, current, pages }
}

/** @param {Track} track @returns Page containing a selected track. */
export function pageOf(track) {
  return Math.floor(track.index / perPage)
}
