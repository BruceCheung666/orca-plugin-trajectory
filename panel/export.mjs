// @ts-check
import { agentKey, organize, stamp } from './model.mjs'
import { usageSummary, usageFacts } from './usage.mjs'
import { timeSummary } from './timing.mjs'
import { summarize } from '../shared/stats.mjs'
import { analyzeTime } from '../shared/phases.mjs'
import { redact } from '../shared/redact.mjs'

/**
 * @typedef {ReturnType<typeof import('./i18n.mjs').presentation>} Language
 * @typedef {{record: import('./model.mjs').Row, input?: string, output?: string, clipped?: boolean, unavailable?: boolean}} Item
 * @typedef {import('../shared/export-api').SessionRef} SessionRef
 * @typedef {Pick<import('orca/host').PluginBridgeApi, 'request'>} ExportBridge
 */

// The desktop save dialog accepts up to 64 MiB.
export const SAVE_LIMIT = 64 * 1024 * 1024
const encoder = new TextEncoder()
/** @param {string} text */
const sizeOf = text => encoder.encode(text).byteLength
const stale = () => Object.assign(new Error('Chat changed'), { code: 'stale' })

/** The three cursor fields follow SQLite's (sequence, sequence_index, ordinal) ordering.
 * @param {number[]} next @param {number[] | undefined} after
 */
function advances(next, after) {
  if (!Array.isArray(next) || next.length !== 3 || !next.every(n => Number.isSafeInteger(n) && n >= 0)) return false
  if (!after) return true
  const i = next.findIndex((value, index) => value !== after[index])
  return i >= 0 && next[i] > after[i]
}

const tooBig = () => Object.assign(new Error('Export size limit'), { code: 'exportTooLarge' })

/**
 * Read from the first visible entry without changing the timeline's pagination.
 * @param {ExportBridge} bridge Panel request bridge.
 * @param {SessionRef} ref Bound session, workspace, epoch and context clear.
 * @param {boolean} details Include displayed inputs and outputs.
 * @param {AbortSignal} signal Cancel when the dialog closes or the source changes.
 * @returns Masked entries from one journal version, in order.
 */
export async function collectNative(bridge, ref, details, signal) {
  /** @type {Item[]} */
  const entries = []
  /** @type {import('../shared/export-api').ExportRequest} */
  let input = { ...ref, details }
  let bytes = 0
  while (true) {
    signal.throwIfAborted()
    /** @type {import('../shared/export-api').ExportPage} */
    const response = await bridge.request('export', input,
      { signal, timeoutMs: 15000 })
    signal.throwIfAborted()
    if (!response.ok) throw Object.assign(new Error('Export interrupted'), { code: response.code })
    if (!Number.isSafeInteger(response.revision) || response.revision < 0 ||
      (input.revision != null && response.revision !== input.revision)) throw stale()
    if (response.next != null && !advances(response.next, input.after)) throw stale()
    bytes += sizeOf(JSON.stringify(response.entries))
    if (bytes > SAVE_LIMIT) throw tooBig()
    entries.push(...response.entries)
    if (response.next == null) break
    input = { ...ref, details, after: response.next, revision: response.revision }
  }
  return entries
}

/**
 * Export only display fields. Ordinals replace internal chat, item, agent and
 * call IDs, including references to parents that appear later in the journal.
 * @param {Item[]} items Projected records with optional details.
 * @param {'native'|'import'} source Selected source.
 * @param {boolean} details Include available arguments and results.
 * @param {Language['t']} t Localized labels.
 * @returns Versioned, self-contained timeline report.
 */
export function buildExport(items, source, details, t) {
  const rows = items.map(({ record }) => record.toolCall ? { ...record, title: redact(record.title) } : record)
  const data = organize(rows, 0, null, t)
  const analysis = analyzeTime(rows, source)
  const ordinals = new Map(rows.map((row, i) => [row.id, i + 1]))
  /** @param {string} id */
  const agentNumber = id => {
    const track = data.tracks.get(id)
    if (track) return track.index + 1
  }
  const agents = [...data.tracks.values()].map(track => ({
    number: track.index + 1, label: redact(track.label) || undefined,
    parent: agentNumber(track.parent), tokens: track.tokens
  }))
  const entries = items.map((item, i) => {
    const r = item.record
    const row = data.lookup.get(r.id)
    const turn = data.lookup.get(row?.group || r.turn || '')
    const include = details && r.kind !== 'turn'
    return {
      index: i + 1, turn: turn?.number, kind: r.kind, title: redact(r.title), state: r.state || undefined,
      timeMs: stamp(r.at) ? r.at : null, durationMs: stamp(r.duration) ? r.duration : null,
      firstUpdateMs: r.firstUpdate, lastUpdateMs: r.lastUpdate, prompt: r.prompt,
      agent: agentNumber(agentKey(r)), parentEntry: row?.parentId ? ordinals.get(row.parentId) : undefined,
      attempt: r.attempt, background: r.background, request: r.request, step: r.step ?? undefined,
      toolCall: r.toolCall, exitCode: r.exitCode, context: r.context || undefined, usage: r.usage,
      preview: redact(r.preview), truncated: r.truncated || undefined, partial: r.partial || undefined,
      ...(include && {
        input: item.input ? redact(item.input) : undefined, output: item.output ? redact(item.output) : undefined,
        clipped: item.clipped || undefined, unavailable: item.unavailable || undefined
      })
    }
  })
  return {
    formatVersion: 1, source: source === 'native' ? 'orca' : 'deepseek-harness-v4',
    details, stats: summarize(rows, source, analysis), intervals: analysis.intervals, agents, entries
  }
}

/** Keep untrusted log text out of Markdown links, images, HTML and closing fences.
 * @param {string} text
 */
function literal(text) {
  return '    ' + text.replace(/\r\n?|\n/g, '\n    ')
}

/** @param {ReturnType<typeof buildExport>} report @param {Language} language */
function markdown(report, language) {
  const { t, elapsed, percent, number, when } = language
  const { stats, agents, entries } = report
  const tokens = usageSummary(stats.tokens, language)
  const lines = ['# ' + t.appName, '', t.entries(entries.length) + ' · ' + report.source, '',
    '- ' + t.totalTime + ' — ' + elapsed(stats.elapsed),
    '- ' + t.totalCalls + ' — ' + number(stats.calls),
    '- ' + t.failureRate + ' — ' + (stats.failureRate == null ? '—' : percent(stats.failureRate)),
    '', '## ' + t.timeAnalysis, '']
  const time = timeSummary(stats.breakdown, language, report.source !== 'orca')
  if (stats.breakdown) lines.push('- ' + time.active)
  if (time.gap) lines.push('- ' + time.gap)
  for (const stage of time.stages) {
    lines.push('- ' + [stage.label, stage.duration, stage.ratio, stage.basis].filter(Boolean).join(' · '))
  }
  if (time.stages.length) lines.push('', t.timingNote, '', time.method, '', t.timingPriority)
  else lines.push(t.noIntervals)
  lines.push('', '## ' + t.tokenAnalysis, '', tokens.note, '')
  for (const [key, value] of tokens.facts) lines.push('- ' + key + ' — ' + value)
  if (tokens.partial) lines.push('', t.coverageHint)
  if (stats.tokens.rate != null) lines.push('', t.cacheFormula)
  if (stats.ranked.length) {
    lines.push('', '## ' + t.ranking, '')
    for (const tool of stats.ranked) {
      lines.push(literal(tool.name + ' · ' + elapsed(tool.total) + ' · ' + number(tool.calls) + ' ' + t.toolUnit(tool.calls)))
    }
  }
  if (agents.length) {
    lines.push('', '## ' + t.agentTracks, '')
    for (const a of agents) {
      const info = [t.agentNumber(a.number), a.label, a.parent && t.parentAgent + ' ' + a.parent,
        a.tokens != null && t.agentTokens + ' ' + number(a.tokens)]
      lines.push(literal(info.filter(Boolean).join(' · ')))
    }
  }
  lines.push('', '## ' + t.feed)
  for (const entry of entries) {
    const info = [entry.turn != null && t.turnNumber(entry.turn), entry.agent && t.agentNumber(entry.agent),
      entry.parentEntry && t.parentEntry + ' #' + entry.parentEntry,
      entry.attempt && t.runNumber + ' ' + entry.attempt, entry.background && t.background,
      entry.request && t.request + ' ' + entry.request, entry.exitCode != null && t.exitCode + ' ' + entry.exitCode,
      when(entry.timeMs),
      entry.durationMs != null && elapsed(entry.durationMs), entry.state && t[entry.state]]
    lines.push('', '### #' + entry.index + ' · ' + info.filter(Boolean).join(' · '), '', literal(entry.title))
    if (entry.preview && !entry.input && !entry.output) lines.push(literal(entry.preview))
    if (entry.input) lines.push('', entry.toolCall ? t.arguments : t.input, '', literal(entry.input))
    if (entry.output) lines.push('', t.result, '', literal(entry.output))
    if (entry.context) lines.push('', t.usage + ' — ' + language.contextLabel(entry.context))
    if (entry.usage) {
      lines.push('')
      for (const [label, value] of usageFacts(entry.usage, language)) lines.push('- ' + label + ' — ' + value)
    }
    if (entry.truncated || entry.partial || entry.clipped || entry.unavailable) lines.push('', t.partialExport)
  }
  return lines.join('\n') + '\n'
}

/**
 * Serialize before the save button is pressed, preserving the native user gesture.
 * @param {ReturnType<typeof buildExport>} report Masked report.
 * @param {'json'|'md'} format File format.
 * @param {Language} language Display formatters.
 * @returns Parameters accepted by the desktop save dialog.
 */
export function exportFile(report, format, language) {
  const json = format === 'json'
  const data = json ? JSON.stringify(report, null, 2) + '\n' : markdown(report, language)
  if (sizeOf(data) > SAVE_LIMIT) throw tooBig()
  return { suggestedName: 'trajectory.' + format, mimeType: json ? 'application/json' : 'text/markdown', data }
}
