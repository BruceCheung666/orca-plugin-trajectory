import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { presentation } from '../panel/i18n.mjs'
import { parseDSH } from '../panel/import.mjs'
import { buildExport, collectNative, exportFile } from '../panel/export.mjs'
import { project } from '../src/project.mjs'
import { MASK } from '../shared/redact.mjs'

const en = presentation('en')

test('JSON and Markdown represent the same sample, including localized usage and opt-in tool results', () => {
  const log = readFileSync(new URL('../examples/session.v4.jsonl', import.meta.url), 'utf8')
  for (const tag of ['en', 'zh-CN', 'zh-TW']) {
    const language = presentation(tag)
    const { rows, details } = parseDSH(log, language.t)
    for (const full of [false, true]) {
      const report = buildExport(rows.map(row => details.get(row.id)), 'import', full, language.t)
      const json = exportFile(report, 'json', language)
      const md = exportFile(report, 'md', language)
      assert.equal(json.mimeType, 'application/json')
      assert.equal(md.mimeType, 'text/markdown')
      assert.equal(json.suggestedName, 'trajectory.json')
      assert.equal(md.suggestedName, 'trajectory.md')
      const value = JSON.parse(json.data)
      assert.equal(value.formatVersion, 1)
      assert.equal(value.entries.length, rows.length)
      assert.equal(value.stats.elapsed, 16700)
      assert.equal(value.stats.tokens.rate, 0.63)
      assert.ok(md.data.includes(language.t.tokenAnalysis))
      assert.match(md.data, /63%/)
      assert.equal(value.entries.filter(e => e.toolCall).length, 3)
      assert.equal(value.entries.at(-1).turn, 2)
      assert.equal(value.entries.some(e => e.output), full)
      for (const text of [json.data, md.data]) {
        assert.equal(text.includes('Received: 6'), full)
        assert.ok(!text.includes('demo-cart'))
        assert.ok(!text.includes('test-before'))
      }
    }
  }
})

test('Export keeps anonymous parent links, drops unlisted metadata, and treats Markdown from logs as literal text', () => {
  const secret = 'fake-private-value'
  const text = 'token=' + secret + '\r\n~~~\r# [message](https://example.invalid)\n<img src="demo">\n~~~'
  function item(id, producer, body) {
    return project({ ...producer, body, observedAt: 5 }, { item_id: id, root: !producer.agentId,
      sequence: 1, turn_item_id: 'internal-turn' }, true)
  }
  const items = [
    item('internal-turn', {}, { kind: 'turn', state: 'completed', contextUsage: { private: secret } }),
    item('internal-root', {}, { kind: 'tool-call', callId: 'internal-spawn', name: 'dispatch', input: { apiKey: secret } }),
    item('internal-first', { agentId: 'internal-agent', providerParentRef: 'internal-spawn' },
      { kind: 'tool-call', name: 'nested', callId: 'internal-child', output: { head: text, truncated: true } }),
    item('internal-second', { agentId: 'internal-grandchild', parentAgentId: 'internal-agent', providerParentRef: 'internal-child' },
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] })
  ]
  const report = buildExport(items, 'native', true, en.t)
  assert.equal(report.entries[2].parentEntry, 2)
  assert.equal(report.entries[3].parentEntry, 3)
  assert.equal(report.entries[3].agent, 2)
  assert.equal(report.agents[1].parent, 1)
  assert.equal(report.entries[2].truncated, true)
  for (const format of ['json', 'md']) {
    const { data } = exportFile(report, format, en)
    assert.ok(!data.includes(secret))
    assert.ok(!data.includes('internal-'))
    assert.ok(data.includes(MASK))
    if (format === 'md') {
      assert.match(data, /\n    # \[message\]/)
      assert.doesNotMatch(data, /^(?:<img|~~~|# \[message\])/m)
      assert.ok(data.includes(en.t.partialExport))
    }
  }
})

test('Export rejects a changed revision and discards cancelled in-flight pages', async () => {
  const controller = new AbortController()
  let requests = 0
  const bridge = { async request(name, input) {
    requests++
    assert.equal(name, 'export')
    assert.equal(input.details, true)
    if (requests === 1) return { ok: true, entries: [], next: [2, 3, 4], revision: 3 }
    assert.deepEqual(input.after, [2, 3, 4])
    assert.equal(input.revision, 3)
    return { ok: true, entries: [], next: null, revision: 4 }
  } }
  await assert.rejects(collectNative(bridge, {}, true, controller.signal), { code: 'stale' })
  assert.equal(requests, 2)
  await assert.rejects(collectNative({ async request() { return { ok: false, code: 'changed' } } },
    {}, false, controller.signal), { code: 'changed' })
  const cancelled = { async request() { controller.abort(); return { ok: true, entries: [] } } }
  await assert.rejects(collectNative(cancelled, {}, false, controller.signal), { name: 'AbortError' })
})

test('A malformed or non-advancing page cursor stops collection without a partial file', async () => {
  for (const next of [[3, 1, 2], [3, 0, 5], [2, 5, 8], [3, 1, -1], [4, 0]]) {
    let calls = 0
    const bridge = { async request() {
      assert.ok(++calls <= 2)
      return { ok: true, revision: 6, entries: [], next: calls === 1 ? [3, 1, 2] : next }
    } }
    await assert.rejects(collectNative(bridge, {}, false, new AbortController().signal), { code: 'stale' })
  }
})

test('Tool rankings and export previews use the same masks and preserve usable argument text', () => {
  const title = 'api_key=example-private-text'
  const args = { command: 'run --token "demo value" --name "file"', path: 'file' }
  const item = project({ body: { kind: 'tool-call', input: args, name: title, durationMs: 40 } },
    { root: 1, item_id: 'c' }, true)
  item.record.title = title
  const report = buildExport([item], 'native', true, en.t)
  assert.equal(report.stats.ranked[0].name, 'api_key=' + MASK)
  assert.deepEqual(JSON.parse(report.entries[0].input), { command: 'run --token "' + MASK + '" --name "file"', path: 'file' })
  for (const format of ['json', 'md']) {
    const { data } = exportFile(report, format, en)
    assert.ok(!data.includes('example-private-text'))
    assert.ok(!data.includes('demo value'))
  }
})
