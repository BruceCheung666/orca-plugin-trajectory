// @ts-check
import en from '../locales/en.mjs'
import { MASK } from '../shared/redact.mjs'

/**
 * @typedef {'failed' | 'interrupted' | 'running' | 'done' | 'ended' | 'unknown' | ''} State
 * @typedef {{id: string, kind: string, title: string, preview?: string, state: State,
 *   number?: number, turn?: string, opener?: string, child?: boolean, call?: string,
 *   agent?: string, parent?: string, parentId?: string | null, toolCall?: boolean, at?: number | null, duration?: number | null}} Row
 * @typedef {{head?: Row, key: string, label: string, rows: Row[]}} Group
 */

/** @param {Row} r */
export const bad = r => r.state === 'failed' || r.state === 'interrupted' || r.state === 'unknown'
/** @param {Row} r */
export const lane = r => r.kind === 'user' || r.kind === 'prompt' || r.kind === 'meta' ? 0 : r.kind === 'assistant' ? 1 : 2
/** @param {number | null | undefined} ms @returns {ms is number} */
export const stamp = ms => ms != null && Number.isFinite(ms) && ms >= 0 && ms <= 8.64e15

/** @param {Row[]} rows @param {number} earlier @param {Row | null} previous @param {typeof en} t */
export function organize(rows, earlier = 0, previous = null, t = en) {
  const turns = new Map(), openers = new Map(), owners = new Map(), lookup = new Map()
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
    else if (r.call && !r.call.includes(MASK)) owners.set(JSON.stringify([r.turn, r.call]), r.id)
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
    const parentId = row.parent ? owners.get(JSON.stringify([key, row.parent])) : null
    const record = { ...row, group: key, parentId: parentId !== row.id ? parentId : null }
    if (record.parentId) children.set(record.parentId, (children.get(record.parentId) ?? 0) + 1)
    events.push(record)
    group.rows.push(record)
    lookup.set(row.id, record)
  }
  return { groups: [...groups.values()], events, children, lookup }
}

/**
 * @param {ReturnType<typeof organize>} data @param {string} query @param {string} filter
 * @param {Set<string>} folded @param {Set<string>} hidden @param {typeof en} t
 */
export function selectRows(data, query, filter, folded, hidden, t = en) {
  const search = query.trim().toLowerCase()
  /** @param {Row} row */
  const matches = row => {
    if (filter === 'talk' && !['user', 'assistant'].includes(row.kind)) return false
    if (filter === 'tool' && row.kind !== 'tool') return false
    if (filter === 'bad' && !bad(row)) return false
    if (!search) return true
    const text = [row.title, row.preview, row.state && t[row.state], row.call, row.agent]
    if (row.child) text.push(row.parentId ? t.child : t.agent)
    return text.join(' ').toLowerCase().includes(search)
  }
  const list = [], shown = [], searching = Boolean(search || filter !== 'all')
  for (const group of data.groups) {
    const rows = group.rows.filter(matches)
    if (searching && !rows.length && !(group.head && matches(group.head))) continue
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
  return { list, shown, height, searching }
}

/** A single axis uses either timestamps or ordinals for all entries.
 * @param {Row[]} rows Plotted events, excluding group headers.
 * @param {Row[]} bounds Loaded entries, including turn starts and ends.
 */
export function chart(rows, bounds = rows) {
  let start = Infinity, end = -Infinity
  for (const r of bounds) {
    if (r.kind === 'turn' && !r.child && !stamp(r.at)) continue
    if (!stamp(r.at)) { start = Infinity; end = -Infinity; break }
    start = Math.min(start, r.at)
    end = Math.max(end, r.at + (r.duration ?? 0))
  }
  const timed = rows.length > 0 && end > start
  const points = rows.map((row, idx) => ({
    id: row.id, lane: lane(row),
    x: timed && row.at != null ? (row.at - start) / (end - start) : (idx + 0.5) / rows.length,
    w: timed && row.duration != null && row.duration > 0 ? row.duration / (end - start) : 0,
    color: bad(row) ? 'bad' : row.state === 'running' ? 'live' : 'lane' + lane(row)
  }))
  return { points, start, end, timed }
}
