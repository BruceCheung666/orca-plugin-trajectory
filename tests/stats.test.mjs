import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { summarize } from '../shared/stats.mjs'
import { parseDSH } from '../panel/import.mjs'
import { chart, organize } from '../panel/model.mjs'
import { presentation } from '../panel/i18n.mjs'

const call = (title, at, duration, state = 'done') => ({ title, at, duration, state, toolCall: true })

test('The demo ranks by cumulative duration and shows the same time span as the timeline', () => {
  const text = readFileSync(new URL('../examples/session.v4.jsonl', import.meta.url), 'utf8')
  for (const tag of ['en', 'zh-CN', 'zh-TW']) {
    const { t, percent } = presentation(tag)
    const { rows } = parseDSH(text, t)
    const report = summarize(rows, 'import')
    assert.deepEqual(report, {
      elapsed: 16700, calls: 3, settled: 3, failed: 1, timed: 3, failureRate: 1 / 3,
      breakdown: {
        activeMs: 15000, idleMs: 1700, idleShare: 1700 / 16700,
        stages: [
          { phase: 'input', durationMs: 0, estimatedMs: 0, share: 0 },
          { phase: 'wait', durationMs: 4140, estimatedMs: 4140, share: 4140 / 15000 },
          { phase: 'output', durationMs: 3100, estimatedMs: 0, share: 3100 / 15000 },
          { phase: 'tools', durationMs: 5750, estimatedMs: 0, share: 5750 / 15000 },
          { phase: 'approval', durationMs: 680, estimatedMs: 0, share: 680 / 15000 },
          { phase: 'other', durationMs: 1330, estimatedMs: 0, share: 1330 / 15000 }
        ]
      },
      tokens: {
        source: 'import', context: null, requests: 4, measured: 4, rated: 4, rate: 0.63,
        totals: { inputTokens: 2820, outputTokens: 253, cacheReadTokens: 6300, cacheWriteTokens: 880, totalTokens: 10253 },
        coverage: { inputTokens: 4, outputTokens: 4, cacheReadTokens: 4, cacheWriteTokens: 4, totalTokens: 4 }
      },
      rankedCount: 2,
      ranked: [
        { name: 'bash', calls: 2, failed: 1, timed: 2, total: 5800 },
        { name: 'edit', calls: 1, failed: 0, timed: 1, total: 630 }
      ]
    })
    assert.equal(percent(report.failureRate), '33.3%')
    const axis = chart(organize(rows).events, rows)
    assert.equal(axis.end - axis.start, report.elapsed)
  }
})

test('Overlapping calls, gaps and incomplete outcomes keep distinct time and rate denominators', () => {
  const report = summarize([
    { at: 0 }, call('read', 100, 900), call('read', 150, 910, 'failed'),
    call('edit', 200, 1300, 'interrupted'), call('edit', 300, 2000, 'running'),
    call('read', 400, null, 'unknown'), call('write', 500, null, 'done'),
    { at: 1600, state: 'failed', kind: 'tool' }
  ])
  assert.equal(report.elapsed, 1600)
  assert.equal(report.calls, 6)
  assert.equal(report.timed, 3)
  assert.equal(report.settled, 3)
  assert.equal(report.failureRate, 1 / 3)
  assert.deepEqual(report.ranked, [
    { name: 'read', calls: 3, timed: 2, total: 1810, failed: 1 },
    { name: 'edit', calls: 2, timed: 1, total: 1300, failed: 0 }
  ])
})

test('Missing durations and undefined failure rates stay distinct from zero', () => {
  const empty = summarize([])
  assert.equal(empty.elapsed, null)
  assert.equal(empty.failureRate, null)
  assert.equal(empty.calls, 0)
  const running = summarize([call('pending', 0, 7, 'running'), call('other', null, -1, 'unknown')])
  assert.equal(running.failureRate, null)
  assert.equal(running.elapsed, null)
  assert.deepEqual(running.ranked, [])
  const zero = summarize([call('instant', 0, 0)])
  assert.equal(zero.elapsed, 0)
  assert.equal(zero.failureRate, 0)
  assert.equal(zero.ranked[0].timed, 1)
  const incomplete = summarize([call('tool', null, 100, 'failed')])
  assert.equal(incomplete.elapsed, null)
  assert.equal(incomplete.failureRate, 1)
  assert.equal(incomplete.ranked[0].total, 100)
})

test('Ties are stable and the top ten list does not cap totals', () => {
  const calls = Array.from({ length: 15 }, (_, i) => call('tool' + i, i, i))
  calls.push(call('b', 8, 50), call('a', 6, 50), call('c', 0, 20), call('c', 1, 30))
  const report = summarize(calls)
  assert.deepEqual(report, summarize([...calls].reverse()))
  assert.equal(report.calls, 19)
  assert.equal(report.ranked.length, 10)
  assert.equal(report.rankedCount, 18)
  assert.deepEqual(report.ranked.slice(0, 3).map(r => r.name), ['c', 'a', 'b'])
})

test('Child calls count once and an unmatched result never adds a second call', () => {
  const records = [
    { type: 'session', version: 4 },
    { type: 'tool/call', time: 10, data: { name: 'run_code', callId: 'p' } },
    { type: 'tool/ptc-dispatch-start', time: 20, data: { name: 'read', subCallId: 's', parentCallId: 'p' } },
    { type: 'tool/ptc-dispatch', time: 30, data: { subCallId: 's', isError: true } },
    { type: 'tool/result', time: 40, data: { callId: 'p', message: { isError: false } } },
    { type: 'tool/result', time: 41, data: { callId: 'p', message: { isError: true } } }
  ]
  const { rows } = parseDSH(records.map(record => JSON.stringify(record)).join('\n'))
  const report = summarize(rows)
  assert.equal(report.calls, 2)
  assert.equal(report.failureRate, 0.5)
  assert.deepEqual(report.ranked.map(r => [r.name, r.total]), [['run_code', 30], ['read', 10]])
})
