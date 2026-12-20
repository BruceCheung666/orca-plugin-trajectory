import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MASK, formatValue, preview, redact } from '../shared/redact.mjs'
import { parseDSH } from '../panel/import.mjs'
import { organize, selectRows } from '../panel/model.mjs'
import { project } from '../src/project.mjs'
import { summarize } from '../shared/stats.mjs'

const sample = 'fictional-value'
const assignment = 'API_KEY=' + sample

test('Credentials in headers, flags, JSON, URLs and environment variables stay masked', () => {
  for (const prefix of ['api.key: ', 'API Key: ', 'apiKey=', 'api_key=', 'X-API-KEY: ', 'MY_API_TOKEN=',
    'token=', 'ACCESS_TOKEN=', 'OAuthToken:', 'clientSecret: ', 'Authorization: Bearer ', 'Authorization: Basic ',
    'Bearer ', 'Authorization: ApiKey ', '密码：', '金鑰：', '--token ', '--api-key=', '--password ', 'db_password = ']) {
    const text = prefix + sample + ' --verbose'
    assert.equal(redact(text), prefix + MASK + ' --verbose')
    assert.equal(redact(redact(text)), redact(text))
  }
  assert.equal(redact('password="one \\"two\\" three" next'), 'password="' + MASK + '" next')
  assert.equal(redact("password='two words' next"), "password='" + MASK + "' next")
  assert.equal(redact('Token: "truncated'), 'Token: "' + MASK + '"')
  assert.equal(redact('TOKEN=\x1b[31m' + sample + '\x1b[0m'), 'TOKEN=' + MASK)
  assert.equal(redact('Cookie: a=demo; b=demo\nkeep'), 'Cookie: ' + MASK + '\nkeep')
  assert.equal(redact('https://example.invalid/?token=demo&tab=2'), 'https://example.invalid/?token=' + MASK + '&tab=2')
  assert.equal(redact('https://example.invalid/?key=demo&tab=2'), 'https://example.invalid/?key=' + MASK + '&tab=2')
  assert.equal(redact('curl -u demo:test example.invalid'), 'curl -u ' + MASK + ' example.invalid')
  assert.equal(redact('curl --user "demo:two words" --dry-run'), 'curl --user ' + MASK + ' --dry-run')
  assert.equal(redact('postgresql://user:demo@example.invalid/db'), 'postgresql://user:' + MASK + '@example.invalid/db')
  assert.equal(redact('{"token":"demo","mode":"read"}'), '{"token":"' + MASK + '","mode":"read"}')
})

test('Punctuation, JSON-escaped shell quotes and a line break cannot expose part of a value', () => {
  const raw = JSON.stringify({ command: 'run --password "' + sample + ' here" --verbose' })
  assert.equal(JSON.parse(redact(raw)).command, 'run --password "' + MASK + '" --verbose')
  assert.equal(redact('Password:\n  ' + sample), 'Password:\n  ' + MASK)
  assert.equal(redact('openaiApiKey=' + sample), 'openaiApiKey=' + MASK)
  assert.equal(redact('password=ab,c&d;ef x=y'), 'password=' + MASK + ' x=y')
  assert.equal(redact('token=demo&next=example'), 'token=' + MASK + '&next=example')
  const args = { env: [{ name: 'API_KEY', value: sample }, { key: 'token', value: sample }] }
  assert.equal(formatValue(args, '').includes(sample), false)
})

test('Standalone key patterns and incomplete private key blocks disappear before preview clipping', () => {
  const key = 'sk-' + sample
  for (const token of [key, 'ghp_' + 'x'.repeat(32), 'github_pat_' + 'y'.repeat(30),
    'eyJ' + 'a'.repeat(8) + '.payload.signature', 'xoxb-' + 'z'.repeat(16)]) {
    assert.equal(redact('before ' + token + ' after'), 'before ' + MASK + ' after')
  }
  const begin = '-----BEGIN ' + 'PRIVATE KEY-----\n'
  assert.equal(redact(begin + sample + '\n-----END PRIVATE KEY-----\nkeep'), MASK + '\nkeep')
  assert.equal(redact(begin + sample), MASK)
  assert.equal(preview('a'.repeat(171) + ' ' + key), 'a'.repeat(171) + ' ' + MASK)
  assert.equal(redact('prefix\n' + ' '.repeat(80000) + assignment).endsWith(MASK), true)
})

test('Structured properties, nested values and argument arrays are masked without changing input', () => {
  const raw = { password: [sample], headers: { Authorization: sample }, env: { TEST_ACCESS_TOKEN: sample },
    cmd: ['example', '--token', sample, '--dry-run'], nested: { command: 'run --password "' + sample + ' here" --ok' }, ok: true }
  const clean = formatValue(raw, 'error')
  assert.ok(!clean.includes(sample))
  const value = JSON.parse(clean)
  assert.equal(raw.cmd[2], sample)
  assert.equal(value.ok, true)
  assert.equal(value.password, MASK)
  assert.deepEqual(value.cmd, ['example', '--token', MASK, '--dry-run'])
  assert.equal(value.nested.command, 'run --password "' + MASK + '" --ok')
})

test('Ordinary commands, token counts, paths and messages remain searchable verbatim', () => {
  for (const text of ['pnpm test cart.test.ts', 'task-management', 'Basic user guide', 'tokenizer.js',
    'inputTokens: 405, cache_read_input_tokens=10', 'Token usage', 'read src/password.ts',
    'The password field is empty', '1 failed · 7 passed', 'API_KEY', 'src/ask-questions.ts']) {
    assert.equal(redact(text), text)
  }
})

test('Every native detail surface, including previews and parent references, hides recognizable values', () => {
  const row = { root: 0, item_id: 'event-1', sequence: 1, revision: 1 }
  for (const body of [
    { kind: 'message', role: 'user', blocks: [{ type: 'text', text: assignment }] },
    { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: assignment }] },
    { kind: 'approval', title: assignment, detail: assignment, options: [{ apiKey: sample }] },
    { kind: 'question', question: assignment, resolution: { answers: { password: sample } } },
    { kind: 'status', text: assignment },
    { kind: 'diff', path: assignment, patch: { head: '+' + assignment } },
    { kind: 'tool-call', callId: assignment, input: { command: assignment, password: sample }, output: { head: assignment } }
  ]) {
    const record = project({ body, agentId: assignment, providerParentRef: assignment }, row, true)
    assert.ok(!JSON.stringify(record).includes(sample))
    assert.ok(record.record.preview.includes(MASK))
  }
})

test('Imported arguments, output, title, IDs, tool rankings and search results use masked text', () => {
  const events = [
    { type: 'session', version: 4 },
    { type: 'session/title', data: { title: assignment } },
    { type: 'request/header', data: { header: { config: { model: assignment } } } },
    { type: 'turn/start', time: 0, data: { turn: 1 } },
    { type: 'user/message', data: { content: assignment } },
    { type: 'assistant/message', data: { message: { content: assignment } } },
    { type: 'tool/call', time: 100, data: { callId: assignment, name: assignment,
      arguments: JSON.stringify({ command: 'example --password "' + sample + ' here"', apiKey: sample }) } },
    { type: 'tool/result', time: 120, data: { callId: assignment, message: { content: assignment } } },
    { type: 'turn/end', time: 150, data: { reason: { kind: 'completed', token: sample } } }
  ]
  const data = parseDSH(events.map(e => JSON.stringify(e)).join('\n'))
  const serialized = JSON.stringify([data, [...data.details], summarize(data.rows)])
  assert.ok(!serialized.includes(sample))
  assert.equal(data.rows.find(row => row.toolCall).duration, 20)
  assert.equal(selectRows(organize(data.rows), sample, 'all', new Set(), new Set()).shown.length, 0)
})
