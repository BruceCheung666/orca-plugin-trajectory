import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readUsage, cacheRate, tokenMeter, responseUsage } from '../shared/usage.mjs'
import { summarize } from '../shared/stats.mjs'
import { parseDSH } from '../panel/import.mjs'
import { turnFacts } from '../src/project.mjs'
import { presentation } from '../panel/i18n.mjs'
import { usageSummary } from '../panel/usage.mjs'

function session(events) {
  const rows = [{ type: 'session', version: 4 }, ...events]
  return parseDSH(rows.map(row => JSON.stringify(row)).join('\n')).rows
}

const measured = (inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens) =>
  ({ inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens })

test('Prompt tokens include both cache buckets and reasoning stays within output', () => {
  const usage = readUsage({ ...measured(20, 70, 10, 50), reasoningTokens: 25, ignored: 'extra' })
  assert.deepEqual(usage, { ...measured(20, 70, 10, 50), reasoningTokens: 25, totalTokens: 150 })
  assert.equal(cacheRate(usage), 0.7)
  assert.equal(cacheRate(readUsage(measured(0, 0, 0, 9))), null)
  assert.equal(cacheRate(readUsage(measured(10, 0, 0, 9))), 0)
  assert.equal(cacheRate(readUsage({ cacheReadTokens: 70, outputTokens: 50, totalTokens: 150 })), 0.7)
  assert.equal(cacheRate(readUsage({ inputTokens: 20, cacheReadTokens: 70, outputTokens: 15 })), null)
  assert.equal(readUsage({ inputTokens: 0, outputTokens: 8 }).totalTokens, undefined)
})

test('Malformed, inconsistent and overflowing counters do not produce totals', () => {
  for (const usage of [undefined, null, [], {}, { inputTokens: -1 }, { inputTokens: 2.5 },
    { inputTokens: '0' }, { outputTokens: 1, reasoningTokens: 2 },
    { ...measured(1, 2, 3, 4), totalTokens: 11 }, { inputTokens: 10, totalTokens: 9 },
    { ...measured(Number.MAX_SAFE_INTEGER, 0, 0, 1) }]) assert.equal(readUsage(usage), undefined)
  const rows = [Number.MAX_SAFE_INTEGER, 2].map(n => ({ kind: 'assistant', usage: readUsage(measured(0, n, 0, 0)) }))
  const { tokens } = summarize(rows, 'import')
  assert.equal(tokens.rate, null)
  assert.equal(tokens.totals.cacheReadTokens, undefined)
  assert.equal(tokens.coverage.totalTokens, undefined)
})

test('A retry uses its last stream sample once, a message prefers its final usage and missing values stay absent', () => {
  const chunk = usage => ({ type: 'chunk', chunk: { type: 'usage', usage } })
  const rows = session([
    { type: 'turn/start', time: 0, data: { turn: 1 } },
    { type: 'step/start', time: 2, data: { step: 1 } },
    { type: 'assistant/attempt', time: 3, data: { step: 1, stream: [chunk(measured(1, 9, 5, 2)),
      chunk(measured(0, 10, 0, 4)), { type: 'reasoning-chunks', texts: ['never shown'] }] } },
    { type: 'llm/retry-started', time: 5, data: { step: 1 } },
    { type: 'assistant/message', time: 7, data: { step: 1,
      usage: measured(65, 20, 5, 6), stream: [chunk(measured(50, 13, 4, 8))] } },
    { type: 'step/start', time: 8, data: { step: 2 } },
    { type: 'assistant/message', time: 9, data: { step: 2, usage: { inputTokens: 14, outputTokens: 8 } } },
    { type: 'step/start', time: 10, data: { step: 3 } },
    { type: 'assistant/message', time: 13, data: { step: 3 } },
    { type: 'turn/end', time: 14, data: { reason: { kind: 'completed' } } }
  ])
  assert.ok(!JSON.stringify(rows).includes('never shown'))
  const { tokens } = summarize(rows, 'import')
  assert.equal(tokens.rate, 0.3)
  assert.equal(tokens.rated, 2)
  assert.equal(tokens.requests, 4)
  assert.equal(tokens.measured, 3)
  assert.deepEqual(tokens.totals, { inputTokens: 79, cacheReadTokens: 30, cacheWriteTokens: 5, outputTokens: 18, totalTokens: 110 })
  assert.deepEqual(tokens.coverage, { inputTokens: 3, outputTokens: 3, cacheReadTokens: 2, cacheWriteTokens: 2, totalTokens: 2 })
  for (const tag of ['en', 'zh-CN', 'zh-TW']) {
    const summary = usageSummary(tokens, presentation(tag))
    assert.match(summary.note, /[34]/)
    assert.ok(summary.facts.some(([, value]) => value === '30% · 2/4'))
    assert.ok(summary.facts.some(([, value]) => value === '18 · 3/4'))
  }
})

test('Context reports never count as spending, and a reset invalidates earlier native estimates', () => {
  const estimate = n => ({ kind: 'turn', ...turnFacts({ used: { kind: 'estimate', usage: {
    inputTokens: n, outputTokens: 8, cacheCreationInputTokens: 4, cacheReadInputTokens: 6
  } } }) })
  const gauge = { kind: 'turn', ...turnFacts({ used: { kind: 'report', usedTokens: 900, windowTokens: 5000 } }) }
  const { tokens } = summarize([estimate(500), estimate(10), gauge, { ...estimate(1050), child: true }])
  assert.deepEqual(tokens.context, { tokens: 900, limit: 5000 })
  assert.equal(tokens.totals.totalTokens, 28)
  assert.equal(tokens.rate, 0.3)
  assert.equal(tokens.measured, 1)
  for (const input of [[gauge], [estimate(50), { kind: 'turn', ...turnFacts({ used: { kind: 'unknown' } }) }]]) {
    const { tokens } = summarize(input)
    assert.equal(tokens.rate, null)
    assert.deepEqual(tokens.totals, {})
    assert.equal(tokens.measured, 0)
  }
})

test('Independent window updates preserve the latest observation and repeated snapshots count each sample once', () => {
  const meter = tokenMeter('native')
  const apply = value => meter.observe({ kind: 'turn', ...turnFacts(value) })
  apply({ window: { tokens: 2048 } })
  apply({ used: { kind: 'estimate', usage: { inputTokens: 120, cacheReadInputTokens: 80,
    cacheCreationInputTokens: 0, outputTokens: 24 } } })
  const first = meter.finish()
  assert.deepEqual(first.context, { tokens: 200, limit: 2048, estimate: true })
  assert.equal(first.totals.totalTokens, 224)
  assert.deepEqual(meter.finish(), first)
  apply({ window: { tokens: 4096 } })
  assert.deepEqual(meter.finish().context, { tokens: 200, limit: 4096, estimate: true })
  assert.equal(first.context.limit, 2048)
  apply({ used: { kind: 'percentage', percentage: 103.5 } })
  assert.equal(meter.finish().context.percent, 103.5)
  assert.equal(meter.finish().rate, 0.4)
  apply({ used: { kind: 'unknown' } })
  assert.deepEqual(meter.finish().totals, {})
  assert.equal(meter.finish().context, null)
})

test('Partial native counters remain partial and invalid counts cannot create a window estimate', () => {
  const usage = { inputTokens: 45, outputTokens: 3, cacheReadInputTokens: 18 }
  assert.deepEqual(responseUsage(usage), { inputTokens: 45, outputTokens: 3, cacheReadTokens: 18 })
  assert.equal(cacheRate(responseUsage(usage)), null)
  for (const value of [-1, 2.4, Number.MAX_SAFE_INTEGER]) {
    const facts = turnFacts({ used: { kind: 'estimate', usage: { ...usage, cacheCreationInputTokens: value } } })
    assert.equal(facts.context, null)
    assert.equal(facts.usage, undefined)
  }
})

test('A retry without an earlier response still includes its missing request in coverage', () => {
  const rows = session([
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'step/start', data: { step: 1 } },
    { type: 'llm/retry', data: { step: 1 } },
    { type: 'llm/retry-started', data: { step: 1 } },
    { type: 'assistant/message', data: { step: 1, usage: measured(2, 7, 1, 4) } },
    { type: 'turn/end', data: { reason: { kind: 'completed' } } }
  ])
  assert.deepEqual(rows.filter(r => r.kind === 'assistant').map(r => [r.request, r.state]), [[1, 'failed'], [2, 'done']])
  const { tokens } = summarize(rows, 'import')
  assert.equal(tokens.requests, 2)
  assert.equal(tokens.measured, 1)
  assert.equal(tokens.rate, 0.7)
  assert.equal(usageSummary(tokens, presentation('en')).partial, true)
})
