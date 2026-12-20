// @ts-check
/** @typedef {'inputTokens'|'outputTokens'|'cacheReadTokens'|'cacheWriteTokens'|'reasoningTokens'|'totalTokens'} Bucket */
/** @typedef {Partial<Record<Bucket, number>>} Usage */
/** @typedef {{tokens?: number | null, limit?: number | null, percent?: number | null, estimate?: boolean}} Context */
/** @typedef {{kind?: string, child?: boolean, usage?: Usage, context?: Context | null, contextWindow?: number, contextReset?: boolean}} UsageRow */

/** @type {Bucket[]} */
export const buckets = ['inputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'outputTokens', 'reasoningTokens', 'totalTokens']

/** @param {unknown} value @returns {value is number} */
const count = value => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

/**
 * Keep missing counters distinct from zero. Both sources report uncached input
 * separately from cache reads and writes. Reasoning is part of output.
 * @param {unknown} raw Usage from one response.
 * @returns {Usage | undefined} Valid counters, including an exact total when available.
 */
export function readUsage(raw) {
  if (!raw || typeof raw !== 'object') return
  /** @type {Usage} */
  const usage = {}
  for (const key of buckets) {
    if (!(key in raw)) continue
    const n = Reflect.get(raw, key)
    if (!count(n)) return
    usage[key] = n
  }
  if (!Object.keys(usage).length) return
  const { inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens, reasoningTokens, totalTokens } = usage
  if (reasoningTokens != null && outputTokens != null && reasoningTokens > outputTokens) return
  const minimum = (inputTokens ?? 0) + (cacheReadTokens ?? 0) + (cacheWriteTokens ?? 0) + (outputTokens ?? 0)
  if (!count(minimum) || (totalTokens != null && totalTokens < minimum)) return
  if ([inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens].every(count)) {
    if (totalTokens != null && minimum !== totalTokens) return
    usage.totalTokens = minimum
  }
  return usage
}

/**
 * An Orca estimate holds one response, even if a turn made many requests.
 * @param {{inputTokens?: number, outputTokens?: number, cacheCreationInputTokens?: number, cacheReadInputTokens?: number}} raw
 * @returns Normalized counters from the saved response.
 */
export function responseUsage(raw) {
  return readUsage({
    ...(raw.inputTokens !== undefined && { inputTokens: raw.inputTokens }),
    ...(raw.outputTokens !== undefined && { outputTokens: raw.outputTokens }),
    ...(raw.cacheReadInputTokens !== undefined && { cacheReadTokens: raw.cacheReadInputTokens }),
    ...(raw.cacheCreationInputTokens !== undefined && { cacheWriteTokens: raw.cacheCreationInputTokens })
  })
}

/** @param {Usage} usage @returns Exact cache hits and matching prompt size, when recorded. */
function cacheSample(usage) {
  const { inputTokens, cacheReadTokens, cacheWriteTokens, totalTokens, outputTokens } = usage
  if (cacheReadTokens == null) return
  let prompt
  if (totalTokens != null && outputTokens != null) prompt = totalTokens - outputTokens
  else if (inputTokens != null && cacheWriteTokens != null) prompt = inputTokens + cacheReadTokens + cacheWriteTokens
  if (count(prompt) && prompt > 0 && prompt >= cacheReadTokens) return { read: cacheReadTokens, prompt }
}

/** @param {Usage} usage @returns Fraction of this response's prompt read from cache. */
export function cacheRate(usage) {
  const sample = cacheSample(usage)
  return sample ? sample.read / sample.prompt : null
}

/**
 * Collect only comparable observations in journal order. A context report
 * replaces the previous gauge and never contributes to token expenditure.
 * @param {'native'|'import'} source Source of the ordered entries.
 */
export function tokenMeter(source) {
  /** @type {Usage} */
  const totals = {}
  /** @type {Usage} */
  const coverage = {}
  /** @type {Context | null} */
  let context = null
  /** @type {number | null} */
  let limit = null
  /** @type {Usage | undefined} */
  let last
  let requests = 0, measured = 0, hits = 0, prompt = 0, rated = 0

  /** @param {Usage | undefined} usage */
  function include(usage) {
    requests++
    if (!usage) return
    measured++
    for (const key of buckets) {
      const value = usage[key]
      if (value == null) continue
      totals[key] = (totals[key] ?? 0) + value
      coverage[key] = (coverage[key] ?? 0) + 1
    }
    const pair = cacheSample(usage)
    if (pair) {
      hits += pair.read
      prompt += pair.prompt
      rated++
    }
  }
  return {
    /** @param {UsageRow} row */
    observe(row) {
      if (source === 'import') {
        if (row.kind === 'assistant') include(row.usage)
        return
      }
      if (row.kind !== 'turn' || row.child) return
      if (row.contextReset) { context = null; last = undefined; limit = null }
      if (row.contextWindow != null) limit = row.contextWindow
      if (row.context) context = { ...row.context, limit: row.context.limit ?? limit }
      else if (context && row.contextWindow != null) context = { ...context, limit }
      if (row.usage) last = row.usage
    },
    finish() {
      if (source === 'native') {
        const sample = last ? 1 : 0
        const rate = last ? cacheRate(last) : null
        const fields = Object.fromEntries(Object.keys(last ?? {}).map(key => [key, 1]))
        return { source, context, requests: sample, measured: sample, totals: { ...last },
          coverage: fields, rated: rate == null ? 0 : 1, rate }
      }
      for (const key of buckets) {
        if (!count(totals[key])) { delete totals[key]; delete coverage[key] }
      }
      const rate = count(hits) && count(prompt) && prompt > 0 ? hits / prompt : null
      return { source, context, requests, measured, totals: { ...totals }, coverage: { ...coverage }, rated, rate }
    }
  }
}
