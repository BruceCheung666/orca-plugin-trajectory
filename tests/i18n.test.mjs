import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolveLocale } from '../locales/index.mjs'
import en from '../locales/en.mjs'
import simplified from '../locales/zh-CN.mjs'
import traditional from '../locales/zh-TW.mjs'
import { presentation } from '../panel/i18n.mjs'
import { ImportError, parseDSH } from '../panel/import.mjs'
import { organize, selectRows } from '../panel/model.mjs'
import { project } from '../src/project.mjs'

test('Chinese scripts override regions, and unsupported or malformed locales use English', () => {
  for (const tag of ['zh', 'zh-CN', 'zh-SG', 'zh-Hans', 'zh-Hans-TW', 'ZH_cn']) {
    assert.equal(resolveLocale(tag).t, simplified, tag)
  }
  for (const tag of ['zh-Hant', 'zh-Hant-CN', 'zh-TW', 'zh-HK', 'zh-MO', 'zh_hant_hk']) {
    assert.equal(resolveLocale(tag).t, traditional, tag)
  }
  for (const tag of ['en', 'en-GB', 'ja-JP', 'fr', 'zh-Latn', 'zh-', '', '!', 'x'.repeat(65), null, 0, {}]) {
    assert.equal(resolveLocale(tag).t, en, String(tag))
  }
  assert.equal(resolveLocale('fr-FR').lang, 'en')
  assert.equal(resolveLocale('en-GB').lang, 'en-GB')
})

test('Each catalog supplies the same strings and functions, including all static accessibility labels', () => {
  const html = readFileSync(new URL('../panel/index.html', import.meta.url), 'utf8')
  const labels = [...html.matchAll(/data-(?:label|hint|text|placeholder)="(\w+)"/g)].map(m => m[1])
  assert.ok(labels.length > 25)
  for (const t of [en, simplified, traditional]) {
    assert.deepEqual(Object.keys(t).sort(), Object.keys(en).sort())
    for (const key of labels) assert.equal(typeof t[key], 'string', key)
    for (const [key, value] of Object.entries(t)) {
      assert.equal(typeof value, typeof en[key], key)
      for (const n of [0, 1, 2]) {
        const text = typeof value === 'function' ? value(n, String(n)) : value
        assert.ok(text.trim() && !text.includes('undefined'), key)
        if (t === en) assert.doesNotMatch(text, /\p{Script=Han}/u)
      }
    }
  }
  assert.equal(en.entries(1), '1 entry')
  assert.equal(en.entries(2), '2 entries')
  assert.equal(en.requests(0), '0 model requests')
  assert.equal(en.byteCount(1, '1'), '1 byte')
})

test('Dates use the selected locale and local time zone, with compact durations and missing values', () => {
  const ms = new Date(2026, 6, 4, 15, 2, 3).getTime()
  for (const [tag, short, long, missing] of [
    ['en-GB', '1.25 s', '1 h 2 min', 'Not recorded'],
    ['zh-CN', '1.25 秒', '1 小时 2 分', '未记录'],
    ['zh-TW', '1.25 秒', '1 小時 2 分', '未記錄']
  ]) {
    const p = presentation(tag)
    const expected = new Intl.DateTimeFormat(tag, { dateStyle: 'medium', timeStyle: 'medium' }).format(ms)
    assert.equal(p.when(ms), expected)
    assert.equal(p.time(ms), '15:02:03')
    assert.equal(p.time(null), '—')
    assert.equal(p.when(NaN), missing)
    assert.equal(p.elapsed(null), '—')
    assert.equal(p.elapsed(1250), short)
    assert.equal(p.elapsed(3720000), long)
    assert.equal(p.contextLabel({ percent: 0 }), '0%')
  }
  assert.equal(presentation('en').elapsed(62000), '1 min 2 s')
  assert.equal(presentation('zh').elapsed(7), '7 毫秒')
  assert.equal(presentation('fr').elapsed(0), '0 ms')
})

test('Native records localize labels and generated markers while preserving messages, commands and results', () => {
  const row = { root: 1, item_id: 'a', revision: 1, sequence: 2 }
  const raw = '助手 · café · 🌊 · Failed'
  for (const t of [en, simplified, traditional]) {
    const render = body => project({ body }, row, true, '', t)
    const msg = render({kind:'message', role:'user', blocks:[{type:'text', text:raw}, {type:'image-ref'}]})
    assert.equal(msg.record.title, t.user)
    assert.equal(msg.input, raw + '\n[' + t.image + ']')
    const tool = render({kind:'tool-call', name:'上下文', input:{command:raw}, output:{head:raw}})
    assert.equal(tool.record.title, '上下文')
    assert.equal(tool.sourceText, raw)
    assert.equal(tool.output, raw)
    assert.equal(render({kind:'diff'}).record.title, t.diff)
    assert.equal(render({kind:'approval'}).record.title, t.approval)
    assert.equal(render({kind:'status', compaction:true}).record.title, t.compaction)
  }
})

test('The same imported failure is searchable in each UI language without translating source text', () => {
  const text = readFileSync(new URL('../examples/session.v4.jsonl', import.meta.url), 'utf8')
  for (const [t, label, failed] of [[en, 'Turn 1', 'FAILED'], [simplified, '第 1 轮', '失败'], [traditional, '第 1 回合', '失敗']]) {
    const { rows, details, title } = parseDSH(text, t)
    assert.equal(title, 'Demo · Fix shipping for empty carts')
    const data = organize(rows, 0, null, t)
    assert.equal(data.groups[0].label, label)
    assert.equal(data.events[0].title, t.user)
    const { shown } = selectRows(data, failed, 'all', new Set(), new Set(), t)
    assert.deepEqual(shown.map(r => r.call), ['test-before'])
    assert.match(details.get(shown[0].id).output, /Expected: 0\nReceived: 6/)
  }
})

test('Import failures report the original line number in the selected language', () => {
  const header = '{"type":"session","version":4}\n'
  for (const [t, line] of [[en, 'line 2'], [simplified, '第 2 行'], [traditional, '第 2 行']]) {
    assert.throws(() => parseDSH(header + '{', t), err => err instanceof ImportError && err.message.includes(line))
    assert.throws(() => parseDSH(header + '{}', t), { message: t.missingEvent(2) })
    assert.throws(() => parseDSH(header, t), { message: t.noEvents })
  }
})
