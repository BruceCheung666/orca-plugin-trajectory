import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { zstdCompressSync } from 'node:zlib'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { readJournal } from '../src/journal.mjs'
import activate from '../src/worker.mjs'
import { contextFact, project } from '../src/project.mjs'
import { organize, chart, selectRows } from '../panel/model.mjs'
import { parseDSH } from '../panel/import.mjs'
import { summarize } from '../shared/stats.mjs'
import { MASK } from '../shared/redact.mjs'
import { buildExport, collectNative } from '../panel/export.mjs'
import en from '../locales/en.mjs'

function fixture(t) {
  const path = mkdtempSync(join(tmpdir(), 'test-trajectory-'))
  const file = join(path, 'agent-session-domain.db')
  const db = new DatabaseSync(file)
  t.after(() => { db.close(); rmSync(path, { recursive: true, force: true }) })
  db.exec(`
    CREATE TABLE journal_chat_state(session_id TEXT PRIMARY KEY, workspace_id, epoch, last_sequence, last_activity_at,
      context_boundary INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE agent_session_records(session_id TEXT PRIMARY KEY, record_json);
    CREATE TABLE agent_session_store_meta(key TEXT PRIMARY KEY);
    CREATE TABLE journal_items(session_id, epoch, item_id, sequence, sequence_index, ordinal, revision, hidden, root,
      turn_item_id, lifecycle_state, context_clear, kind, message_role, payload_json, output_blob);
    CREATE TABLE journal_text_tail(session_id, epoch, item_id, seq, text);
  `)
  const here = 'project::/here'
  function chat(id, workspace = here, host = 'local', recordWorkspace = workspace) {
    db.prepare("INSERT INTO journal_chat_state VALUES(?,?,'a',300,10,0)").run(id, workspace)
    db.prepare('INSERT INTO agent_session_records VALUES(?,?)').run(id, JSON.stringify({
      conversationName:'sample', provider:'test', location:{workspaceId:recordWorkspace, executionHostId:host}
    }))
  }
  const item = db.prepare('INSERT INTO journal_items VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
  function put(id, seq, body, opts = {}) {
    item.run(opts.session ?? 's', opts.epoch ?? 'a', id, seq, opts.index ?? 0, opts.ordinal ?? seq,
      opts.revision ?? 1, opts.hidden ?? 0, opts.root ?? 1, opts.turn ?? null, body.state ?? null, opts.clear ?? 0,
      body.kind, body.role ?? null, JSON.stringify({observedAt:seq * 100, itemId:id, ...opts.linkage, body}), opts.blob ?? null)
  }
  const user = { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hello' }] }
  chat('s')
  put('u', 1, user)
  const snap = (input = {}) => readJournal(file, here, input)
  const report = (input = {}) => readJournal(file, here, {session:'s',epoch:'a',cleared:0,...input},'stats')
  const detail = (id, rest = {}) => readJournal(file, here, {session:'s',epoch:'a',id,...rest},'detail')
  return { chat, put, file, db, here, user, snap, detail, report }
}

function revisions(db) {
  db.exec(`CREATE TABLE journal_events(session_id, epoch, sequence, saved_at, changes_json,
    PRIMARY KEY(session_id,epoch,sequence))`)
  const append = db.prepare('INSERT INTO journal_events VALUES(?,?,?,?,?)')
  return (seq, at, id, origin, revision, epoch = 'a', session = 's') => {
    const changes = { items: [{ itemId: id, sequence: origin, revision }], ignored: 'never-copy-this-field' }
    append.run(session, epoch, seq, at, JSON.stringify(changes))
  }
}

test('工作进程只读宿主提供的本地日志，焦点改变时丢弃已读取的结果', async t => {
  const { file, here, chat, put, user } = fixture(t)
  chat('elsewhere', 'project::/elsewhere')
  put('elsewhere-message', 1, user, { session: 'elsewhere' })
  const saved = process.env.ORCA_USER_DATA_PATH
  t.after(() => {
    if (saved === undefined) delete process.env.ORCA_USER_DATA_PATH
    else process.env.ORCA_USER_DATA_PATH = saved
  })
  const handlers = new Map()
  let workspace = here
  let switchDuringRead = false
  activate({
    host: {
      async call(method) {
        if (method === 'workspace.list') {
          return { workspaces: [{ id: here, hostId: 'local', projectId: 'project', path: '/here' }] }
        }
        assert.equal(method, 'workspace.readContext')
        const context = { workspaceId: workspace, displayName: '示例工程' }
        if (switchDuringRead) workspace = 'project::/elsewhere'
        return context
      }
    },
    panels: { handle: (method, handler) => handlers.set(method, handler) }
  })
  const request = (name, input) => handlers.get(name)(input, {})
  process.env.ORCA_USER_DATA_PATH = 'relative'
  assert.equal((await request('snapshot', {})).code, 'database')
  process.env.ORCA_USER_DATA_PATH = dirname(file)
  const page = await request('snapshot', { workspace: 'project::/elsewhere', path: '/other' })
  assert.equal(page.ok, true)
  assert.deepEqual(page.sessions.map(row => row.id), ['s'])
  const ref = { scope: page.scope, session: page.session, epoch: page.epoch, cleared: page.sessions[0].cleared }
  const detail = await request('detail', { ...ref, id: 'u' })
  const report = await request('stats', ref)
  assert.equal(report.ok, true)
  assert.equal(report.stats.calls, 0)
  assert.equal(report.rows, undefined)
  assert.equal(report.sessions, undefined)
  assert.equal((await request('stats', { ...ref, session: 'elsewhere' })).code, 'stale')
  for (const input of [ref, { ...ref, details: 'true' }, { ...ref, details: true, after: [2, 1, 3] },
    { ...ref, details: true, revision: 1, after: [-1, 0, 1] }, { cleared: 0, details: false }]) {
    const result = await request('export', input)
    assert.equal(result.code, 'invalid')
  }
  const pageExport = await request('export', { ...ref, details: false })
  assert.equal(pageExport.ok, true)
  assert.equal(pageExport.entries[0].record.preview, 'hello')
  assert.equal(pageExport.entries[0].input, undefined)
  assert.equal(pageExport.workspace, undefined)
  assert.equal((await request('export', { ...ref, details: true, epoch: 'old' })).code, 'stale')
  assert.equal((await request('export', { ...ref, details: true, session: 'elsewhere' })).code, 'stale')
  assert.equal(detail.input, 'hello')
  assert.equal(detail.record.title, 'User')
  const localized = await request('snapshot', {locale: 'zh-Hant'})
  assert.equal(localized.rows[0].title, '使用者')
  assert.equal(localized.workspace, '示例工程')
  const item = await request('detail', { ...ref, id: 'u', locale: 'zh-CN' })
  assert.equal(item.record.title, '用户')
  assert.equal(item.input, 'hello')
  assert.equal((await request('detail', { ...ref, session: 'elsewhere', id: 'elsewhere-message' })).code, 'stale')
  switchDuringRead = true
  const changed = await request('snapshot', ref)
  assert.equal(changed.code, 'changed')
  assert.equal(changed.rows, undefined)
})

test('只显示当前工作区与当前代际，排除已遗忘、已清空、隐藏和跨主机的记录', async t => {
  const { chat, put, file, db, here, user, snap, detail } = fixture(t)
  chat('other', 'project::/elsewhere')
  chat('remote', here, 'ssh:x')
  chat('forgotten')
  chat('conflict', here, 'local', 'project::/different')
  chat('empty')
  for (const session of ['other','remote','forgotten','conflict']) put('u', 1, user, {session})
  db.prepare("INSERT INTO agent_session_store_meta VALUES('journal.forgotten-chat:forgotten')").run()
  put('c',2,{kind:'status',text:'clear'},{clear:1})
  put('hidden',3,user,{hidden:1})
  put('old',4,user,{epoch:'old'})
  put('private',5,{kind:'message',role:'reasoning',blocks:[{type:'text',text:'hidden'}]})
  put('fresh',6,user)
  const initial = readFileSync(file)
  const page = await snap()
  assert.deepEqual(page.sessions.map(x => x.id), ['s'])
  assert.deepEqual(page.rows.map(r => r.id), ['fresh'])
  for (const id of ['u','c','old','hidden','private']) assert.equal(await detail(id), null)
  for (const session of ['other','remote','forgotten','conflict']) assert.equal(await detail('u',{session}), null)
  assert.equal(await detail('fresh',{epoch:'old'}), null)
  assert.equal(await detail("' OR 1=1 --"), null)
  assert.equal(await snap({session:'other'}),null)
  assert.deepEqual(readFileSync(file), initial)
})

test('相同序号以子序号和顺序分页，整轮跨页时不会丢失开头和归属', async t => {
  const { put, snap, report } = fixture(t)
  put('turn',2,{kind:'turn',userItemId:'u',startedAt:190,state:'running'})
  for (let i=0;i<244;i++) put('t'+i, 3+Math.floor(i/4), {kind:'tool-call',name:'bash',state:'completed',durationMs:0},
    {turn:'turn',index:Math.floor(i%4/2),ordinal:3+i})
  const a = await snap()
  const b = await snap({session:'s',epoch:'a',before:a.before})
  const c = await snap({session:'s',epoch:'a',before:b.before})
  assert.equal(a.rows.length, 120)
  assert.equal(a.previous.id, 'turn')
  const { stats } = await report()
  assert.equal(stats.calls, 244)
  assert.equal(stats.timed, 244)
  const other = await snap({session:'s', epoch:'a', before:a.before, locale:'zh-TW'})
  assert.equal(other.previous.title, '回合')
  assert.equal(other.rows[0].title, 'bash')
  assert.equal(a.earlier, 1)
  assert.equal(c.before, null)
  const all = [...c.rows,...b.rows,...a.rows]
  assert.deepEqual(stats, summarize(all))
  assert.deepEqual(all.map(r=>r.id), ['u','turn',...Array.from({length:244},(_,i)=>'t'+i)])
  const { groups } = organize(all)
  assert.equal(groups.length, 1)
  assert.equal(groups[0].rows[0].id, 'u')
  assert.equal(groups[0].rows.at(-1).duration, 0)
  assert.equal(groups[0].head.duration, null)
  assert.equal((await snap({session:'s',epoch:'a',version:a.version})).unchanged,true)
})

test('统计遵循可见范围，排除普通工具消息、其他代际与旧上下文', async t => {
  const { put, chat, user, report, db, snap } = fixture(t)
  const tool = { kind:'tool-call', name:'test', state:'completed', durationMs:120 }
  chat('other', 'other::/workspace')
  put('elsewhere', 99, tool, {session:'other'})
  put('before', 2, tool)
  put('clear', 3, {kind:'status'}, {clear:1})
  put('after', 4, user)
  put('run', 5, tool)
  put('child', 6, {...tool, state:'completed', outcome:'failure', startedAt:640, completedAt:700, durationMs:null}, {root:0})
  put('running', 7, {...tool, state:'running'})
  put('cancel', 8, {...tool, endedAs:'interrupted', durationMs:null})
  put('message', 9, {kind:'message',role:'tool',state:'failed',blocks:[]})
  put('old', 300, tool, {epoch:'old'})
  put('hidden', 301, tool, {hidden:1})
  put('reasoning', 302, {kind:'message',role:'reasoning'})
  assert.equal(await report(), null)
  const ref = {cleared:3}
  const { stats } = await report(ref)
  assert.deepEqual(stats, summarize((await snap()).rows))
  assert.equal(stats.elapsed, 500)
  assert.equal(stats.calls, 4)
  assert.equal(stats.failureRate, 0.5)
  assert.deepEqual(stats.ranked, [{name:'test',total:180,calls:4,timed:2,failed:1}])
  assert.equal(await report({...ref,epoch:'old'}), null)
  assert.equal(await report({...ref,session:'other'}), null)
  db.exec("INSERT INTO agent_session_store_meta VALUES('journal.forgotten-chat:s')")
  assert.equal(await report(ref), null)
})

test('脱敏覆盖原生列表、工具参数、压缩结果、差异和流式文本，保留原始数据库', async t => {
  const { put, db, snap, detail, report, file } = fixture(t)
  const sample = 'fixture-only-value'
  const secret = 'API_KEY=' + sample
  db.prepare("UPDATE agent_session_records SET record_json = json_set(record_json, '$.conversationName', ?, '$.options.model', ?)").run(secret,secret)
  const bytes = Buffer.from(JSON.stringify('log\n' + secret))
  const blob = Buffer.concat([Buffer.of(1), zstdCompressSync(bytes)])
  const output = {head:'',byteLength:Buffer.byteLength('log\n' + secret),stored:{truncated:false,jsonBytes:bytes.length}}
  put('tool',2,{kind:'tool-call',name:secret,callId:secret,state:'completed',durationMs:9,
    input:{command:secret,password:sample},output},{blob})
  put('patch',3,{kind:'diff',path:secret,patch:output},{blob})
  put('msg',4,{kind:'message',role:'assistant',blocks:[{type:'text',text:'API_'}]})
  db.prepare("INSERT INTO journal_text_tail VALUES ('s','a','msg',2,?)").run('KEY=' + sample)
  const original = readFileSync(file)
  for (const response of [await snap(),await detail('tool'),await detail('patch'),await detail('msg'),await report()]) {
    assert.ok(!JSON.stringify(response).includes(sample))
    assert.ok(JSON.stringify(response).includes(MASK))
  }
  const tool = await detail('tool')
  assert.equal(tool.sourceText, 'API_KEY=' + MASK)
  assert.equal(tool.output, 'log\nAPI_KEY=' + MASK)
  assert.deepEqual(readFileSync(file),original)
})

test('恢复已压缩的工具结果、差异和流式文本，损坏的压缩块仅影响自身', async t => {
  const { put, db, snap, detail } = fixture(t)
  const text = '返回的结果\n'.repeat(1500)
  const bytes = Buffer.from(JSON.stringify(text))
  const output = { head:'', byteLength:Buffer.byteLength(text), truncated:true,
    stored:{truncated:false,jsonBytes:bytes.length} }
  const blob = Buffer.concat([Buffer.of(1), zstdCompressSync(bytes)])
  const tool = {kind:'tool-call',name:'run',input:{command:'echo ok'},state:'completed',durationMs:25,output}
  put('good',2,tool,{blob})
  put('bad',3,tool,{blob:Buffer.of(1,2,3)})
  put('diff',4,{kind:'diff',path:'file',patch:output},{blob})
  put('msg',5,{kind:'message',role:'assistant',blocks:[{type:'text',text:'你好'}]})
  db.exec("INSERT INTO journal_text_tail VALUES ('s','a','msg',1,'过去'),('s','a','msg',3,'！'),('s','a','msg',2,'呀')")
  const s = await snap()
  assert(!JSON.stringify(s.rows).includes('返回的结果'))
  assert.equal((await detail('good')).output,text)
  assert.equal((await detail('diff')).output,text)
  assert.equal((await detail('bad')).unavailable,true)
  assert.equal((await detail('msg')).output,'你好呀！')
  assert.equal((await detail('good')).record.truncated,false)
  assert.equal((await detail('good')).sourceText,'echo ok')
})

test('实时版本变化和上下文清空均使快照失效', async t => {
  const { put, db, snap, user } = fixture(t)
  const {epoch,session,version} = await snap()
  assert((await snap({session,epoch,version})).unchanged)
  db.exec('UPDATE journal_chat_state SET last_sequence=301')
  const fresh = await snap({session,epoch,version})
  assert.equal(fresh.rows.length,1)
  put('clear',2,{kind:'status'},{clear:1})
  assert.equal(await snap({session,epoch,version:fresh.version}),null)
  put('new',3,user)
  assert.deepEqual((await snap({session,epoch,version:fresh.version})).rows.map(r=>r.id),['new'])
})

test('替换上下文后，旧详情和旧分页不能命中新记录', async t => {
  const { put, db, snap, user, detail } = fixture(t)
  const old = await snap()
  const ref = { session: old.session, epoch: old.epoch, cleared: old.sessions[0].cleared }
  db.exec('UPDATE journal_chat_state SET context_boundary = 2')
  put('new', 3, user)
  const current = await snap()
  assert.deepEqual(current.rows.map(row => row.id), ['new'])
  assert.equal(await detail('u'), null)
  assert.equal(await detail('new', ref), null)
  assert.equal(await snap({ ...ref, before: [5, 0, 5] }), null)
  assert.equal((await detail('new', { cleared: 2 })).record.id, 'new')
})

test('示例可以离线预览，异常筛选只定位到首次测试', () => {
  const text = readFileSync(new URL('../examples/session.v4.jsonl', import.meta.url), 'utf8')
  const sample = parseDSH(text)
  const groups = organize(sample.rows)
  assert.equal(groups.groups.length, 2)
  assert.equal(sample.requests, 4)
  assert.equal(sample.omitted, 0)
  const failures = selectRows(groups, '', 'bad', new Set(), new Set()).shown
  assert.deepEqual(failures.map(row => row.call), ['test-before'])
  assert.match(sample.details.get(failures[0].id).output, /Received: 6/)
  const after = groups.events.find(row => row.call === 'test-after')
  assert.equal(after.duration, 2360)
  assert.match(sample.details.get(after.id).output, /8 passed/)
})

test('离线预览为缺少结果的调用标注结束状态，提示超长参数已截断', () => {
  const events = [
    { type: 'session', version: 4 },
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'tool/call', data: { callId: 'a', name: 'read', arguments: { path: 'x'.repeat(100001) } } },
    { type: 'turn/end', data: { reason: { kind: 'completed' } } },
    { type: 'turn/start', data: { turn: 2 } },
    { type: 'tool/call', data: { callId: 'a', name: 'read' } },
    { type: 'turn/end', data: { reason: { kind: 'interrupted' } } }
  ]
  const { rows, details } = parseDSH(events.map(event => JSON.stringify(event)).join('\n'))
  const calls = rows.filter(row => row.kind === 'tool')
  assert.deepEqual(calls.map(row => row.state), ['unknown', 'interrupted'])
  const first = details.get(calls[0].id)
  assert.equal(first.input.length, 100000)
  assert.ok(first.clipped)
})

test('区分轮次结论和工具状态，保留中断、缺失时长和上下文估算', () => {
  const r = {root:1,item_id:'a',revision:1,sequence:2}
  const row = body => project({observedAt:100,body}, r, false)
  assert.equal(row({kind:'turn',state:'completed'}).state,'ended')
  assert.equal(row({kind:'turn',state:'completed',outcome:'failure'}).state,'failed')
  assert.equal(row({kind:'tool-call',state:'failed',endedAs:'interrupted'}).state,'interrupted')
  assert.equal(row({kind:'tool-call',state:'running',durationMs:7}).duration,null)
  assert.equal(row({kind:'message',role:'assistant',completedAt:90}).duration,null)
  assert.deepEqual(contextFact({used:{kind:'estimate',usage:{inputTokens:20,cacheCreationInputTokens:3,cacheReadInputTokens:4,outputTokens:88}}}),
    {tokens:27,limit:null,estimate:true})
  assert.equal(contextFact({used:{kind:'unknown'}}),null)
  assert.equal(chart([{at:0},{at:null}]).timed,false)
  assert.equal(chart([{at:0},{at:80}]).timed,true)
})

test('导入 v4 后以调用 ID 关联子调用，折叠时搜索仍然可用', () => {
  const records = [
    {type:'session',version:4},
    {type:'turn/start',data:{turn:1}},
    {type:'step/start',data:{step:1},time:100},
    {type:'assistant/message',time:110,data:{step:1,message:{content:[{type:'tool-call',name:'run_code'}]},usage:{inputTokens:1}}},
    {type:'tool/call',time:120,data:{name:'run_code',callId:'p',arguments:'{"code":"work()"}'}},
    {type:'tool/ptc-dispatch-start',time:130,data:{name:'read',parentCallId:'p',subCallId:'c',arguments:{file_path:'missing.txt'}}},
    {type:'tool/ptc-dispatch',time:150,data:{name:'read',parentCallId:'p',subCallId:'c',isError:true,content:[{type:'text',text:'error'}]}},
    {type:'tool/result',time:170,data:{message:{source:{callId:'p'},isError:false,content:[{type:'text',text:'done'}]}}},
    {type:'turn/end',data:{reason:{kind:'completed'}}}
  ]
  const x = parseDSH(records.map(x=>JSON.stringify(x)).join('\n'))
  assert.equal(x.requests,1)
  const d = organize(x.rows)
  const [assistant, parent, child] = d.events
  assert.equal(assistant.duration,10)
  assert.equal(child.duration,20)
  assert.equal(parent.duration,50)
  assert.equal(parent.state,'done')
  assert.equal(child.state,'failed')
  assert.equal(child.parentId,parent.id)
  assert.equal(x.details.get(parent.id).sourceText,'work()')
  assert.equal(x.details.get(child.id).output,'error')
  const folded = new Set([parent.id])
  assert.equal(selectRows(d,'','all',new Set(),folded).list.length,3)
  assert.equal(selectRows(d,'missing','bad',new Set([parent.turn]),folded).list.length,2)
  assert.throws(()=>parseDSH('{"type":"session","version":5}'),/v4/)
  assert.throws(()=>parseDSH('{"type":"session","version":4}\n{'),/line 2/)
})

test('Full export paginates by byte size and position without exposing hidden or cleared entries', async t => {
  const { put, user, file, here, db } = fixture(t)
  put('clear', 2, { kind: 'status' }, { clear: 1 })
  put('post', 3, user)
  put('hidden', 4, user, { hidden: 1 })
  put('hidden-role', 5, { kind: 'message', role: 'reasoning' })
  put('other-epoch', 6, user, { epoch: 'other' })
  const large = 'API_KEY=fictional\n' + '床'.repeat(32000)
  for (let i = 0; i < 267; i++) {
    put('call-' + i, 7 + Math.floor(i / 3), { kind: 'tool-call', name: 'read', state: 'completed',
      input: { command: 'run --token fictional' }, output: { head: i < 15 ? large : 'ok' } },
      { index: i % 3, ordinal: i + 7 })
  }
  const ref = { session: 's', epoch: 'a', cleared: 2 }
  const original = readFileSync(file)
  let pages = 0
  const bridge = { async request(name, input) {
    const result = await readJournal(file, here, input, name)
    pages++
    assert.ok(Buffer.byteLength(JSON.stringify(result)) < 1024 * 1024)
    return { ok: true, ...result }
  } }
  for (const full of [false, true]) {
    pages = 0
    const items = await collectNative(bridge, ref, full, new AbortController().signal)
    assert.ok(pages >= (full ? 3 : 2))
    assert.deepEqual(items.map(item => item.record.id), ['post', ...Array.from({ length: 267 }, (_, i) => 'call-' + i)])
    assert.ok(!JSON.stringify(items).includes('fictional'))
    assert.equal(Boolean(items[1].output), full)
    assert.equal(buildExport(items, 'native', full, en).stats.calls, 267)
  }
  assert.deepEqual(readFileSync(file), original)
  const first = await readJournal(file, here, { ...ref, details: false }, 'export')
  const next = { ...ref, details: false, after: first.next, revision: first.revision }
  db.exec('UPDATE journal_chat_state SET last_sequence=304')
  assert.equal(await readJournal(file, here, next, 'export'), null)
  db.exec('UPDATE journal_chat_state SET context_boundary=10')
  assert.equal(await readJournal(file, here, { ...ref, details: true }, 'export'), null)
})

test('Native reports, exported entries and timeline agree on turn snapshots and child attribution', async t => {
  const { put, snap, report, here, file } = fixture(t)
  const contextUsage = { used: { kind: 'estimate', usage: { inputTokens: 21, cacheReadInputTokens: 70,
    cacheCreationInputTokens: 9, outputTokens: 8 } } }
  put('turn', 2, { kind: 'turn', contextUsage, userItemId: 'u', state: 'completed' })
  put('roster', 3, { kind: 'message', role: 'system', blocks: [{ type: 'text', text: 'fallback' },
    { type: 'subagent', id: 'a', label: 'Planner', tokens: 88, state: 'completed', startedAt: 300, settledAt: 800 }] }, { turn: 'turn' })
  put('large', 4, { kind: 'tool-call', name: 'read', state: 'completed', outcome: 'failure',
    startedAt: 390, completedAt: 610, input: { command: 'x'.repeat(140000) } },
    { turn: 'turn', root: 0, linkage: { agentId: 'a', attempt: 2 } })
  const snapshot = await snap()
  const data = organize(snapshot.rows)
  assert.equal(data.tracks.size, 1)
  assert.equal(data.tracks.values().next().value.count, 2)
  assert.equal(snapshot.rows.at(-1).partial, true)
  assert.equal(snapshot.rows.at(-1).duration, 220)
  assert.equal(snapshot.rows.at(-1).state, 'failed')
  assert.equal(snapshot.rows.at(-1).attempt, 2)
  const { stats } = await report()
  assert.equal(stats.elapsed, 700)
  assert.equal(stats.tokens.rate, 0.7)
  assert.equal(stats.tokens.totals.totalTokens, 108)
  const exported = await readJournal(file, here, { session: 's', epoch: 'a', cleared: 0, details: false }, 'export')
  const document = buildExport(exported.entries, 'native', false, en)
  assert.deepEqual(document.stats, stats)
  assert.equal(document.agents[0].tokens, 88)
  assert.equal(document.entries.at(-1).partial, true)
})

test('Large entries preserve timing and outcomes across a summary, a detailed export and the report', async t => {
  const { put, snap, report, here, file } = fixture(t)
  const pad = 'demo'.repeat(35000)
  put('turn', 2, { kind: 'turn', state: 'completed', userItemId: 'u', startedAt: 101, completedAt: 801, pad })
  put('tool', 3, { kind: 'tool-call', state: 'completed', endedAs: 'interrupted',
    name: 'run', input: { command: pad }, startedAt: 103, completedAt: 698 }, { turn: 'turn' })
  put('approval', 4, { kind: 'approval', state: 'pending', detail: pad,
    resolution: { state: 'resolved', resolvedAt: 810 } }, { turn: 'turn' })
  const stats = (await report()).stats
  assert.equal(stats.settled, 0)
  assert.equal(stats.elapsed, 710)
  assert.equal(stats.ranked[0].total, 595)
  const { rows } = await snap()
  assert.deepEqual(summarize(rows), stats)
  assert.equal(organize(rows).groups.length, 1)
  for (const details of [false, true]) {
    const page = await readJournal(file, here, { session: 's', epoch: 'a', cleared: 0, details }, 'export')
    const result = buildExport(page.entries, 'native', details, en)
    assert.deepEqual(result.stats, stats)
    assert.equal(result.entries[0].turn, 1)
    assert.equal(result.entries[2].durationMs, 595)
    assert.equal(result.entries[3].durationMs, 410)
  }
})

test('Native save windows are shared by a snapshot, details, statistics and both exports', async t => {
  const { put, snap, report, detail, here, file, db } = fixture(t)
  const save = revisions(db)
  put('head', 2, { kind: 'turn', state: 'completed', userItemId: 'u', durationMs: 1000 })
  put('reply', 3, { kind: 'message', role: 'assistant', blocks: [] }, { turn:'head', revision:3 })
  put('call', 6, { kind:'tool-call', name:'check', durationMs: 120, state:'completed' }, { turn:'head', revision:2 })
  put('ok', 7, { kind:'status', text:'Automatic approval review approved (risk: low)', pad:'x'.repeat(135000) }, { turn:'head' })
  save(3, 320, 'reply', 3, 1)
  save(4, 340, 'reply', 3, 2)
  save(5, 430, 'reply', 3, 3)
  save(6, 603, 'call', 6, 1)
  save(9, 850, 'call', 6, 2)
  const original = readFileSync(file)
  const { rows } = await snap()
  const { stats } = await report()
  assert.equal(rows[2].firstUpdate, 320)
  assert.equal(rows[2].lastUpdate, 430)
  assert.equal(rows[2].duration, null)
  assert.equal(rows[4].prompt, 'automatic')
  assert.equal((await detail('call')).record.lastUpdate, 850)
  assert.deepEqual(stats, summarize(rows))
  assert.deepEqual(stats.breakdown, chart(organize(rows).events, rows).breakdown)
  assert.deepEqual(stats.breakdown.stages.map(s => s.durationMs), [0, 293, 110, 120, 97, 480])
  for (const details of [true,false]) {
    const page = await readJournal(file, here, { session:'s',epoch:'a',cleared:0,details }, 'export')
    const result = buildExport(page.entries, 'native', details, en)
    assert.deepEqual(stats, result.stats)
    assert.equal(result.entries[2].firstUpdateMs, 320)
    assert.equal(result.entries[2].lastUpdateMs, 430)
    assert.equal(result.entries[3].durationMs, 120)
    assert.equal(result.entries[4].prompt, 'automatic')
    assert.equal(result.intervals.find(i => i.phase === 'tools').startMs, 730)
    assert.ok(!JSON.stringify(result).includes('never-copy-this-field'))
  }
  assert.deepEqual(readFileSync(file), original)
})

test('Missing event tables, removed revisions, malformed events and unrelated generations cannot create output time', async t => {
  const { put, snap, report, db } = fixture(t)
  put('head',2,{kind:'turn',state:'completed',durationMs:900})
  put('a',3,{kind:'message',role:'assistant'},{turn:'head',revision:2})
  const baseline = (await snap()).rows
  db.exec('CREATE TABLE journal_events(sequence, saved_at)')
  assert.deepEqual((await snap()).rows, baseline)
  db.exec('DROP TABLE journal_events')
  const save = revisions(db)
  save(3, 315, 'a', 3, 1)
  save(4, 480, 'a', 3, 2, 'earlier')
  save(5, 590, 'a', 3, 2, 'a', 'elsewhere')
  save(6, 610, 'a', 2, 2)
  save(7, 280, 'a', 3, 2)
  save(8, 700, 'a', 3, 3)
  save(340, 1500, 'a', 3, 2)
  db.exec(`INSERT INTO journal_events VALUES ('s','a',9,900,'{'), ('s','a',10,950,'{"items":[null,1,"test"]}')`)
  assert.deepEqual((await snap()).rows, baseline)
  db.exec(`DELETE FROM journal_events WHERE sequence=3 OR sequence=7`)
  save(11, 1050, 'a', 3, 2)
  assert.deepEqual((await snap()).rows, baseline)
  assert.deepEqual((await report()).stats, summarize(baseline))
})

test('A call, its review and the following response may straddle both export and timeline pages', async t => {
  const { put, db, snap, report, file, here } = fixture(t)
  const save = revisions(db)
  put('head', 2, { kind:'turn',state:'completed',userItemId:'u',durationMs:28000 })
  for (let i = 3; i < 250; i++) put('entry' + i, i, {kind:'status',text:'event'}, { turn:'head' })
  put('slow', 250, { kind:'tool-call', state:'completed', name:'bash', durationMs:450 }, {turn:'head',revision:2})
  put('decision', 251, { kind:'status', text:'Automatic approval review approved' }, {turn:'head'})
  put('answer', 258, {kind:'message',role:'assistant'}, {turn:'head',revision:2})
  save(250, 25010, 'slow', 250, 1)
  save(256, 25600, 'slow', 250, 2)
  save(258, 25820, 'answer', 258, 1)
  save(259, 25900, 'answer', 258, 2)
  const { stats } = await report()
  assert.equal(stats.breakdown.stages.find(s => s.phase === 'approval').durationMs, 90)
  const page = await snap()
  const earlier = await snap({ session:'s', epoch:'a',cleared:0,before:page.before })
  assert.ok(earlier.before)
  assert.equal(page.rows.find(r => r.id === 'slow').lastUpdate, 25600)
  const ref = {session:'s',epoch:'a',cleared:0}
  for (const details of [false,true]) {
    const bridge = { request: async (name, input) => ({ ok:true, ...await readJournal(file, here, input, name) }) }
    const items = await collectNative(bridge, ref, details, new AbortController().signal)
    assert.equal(items.length, 252)
    assert.equal(items[249].record.lastUpdate, 25600)
    assert.equal(items[250].record.prompt, 'automatic')
    assert.deepEqual(buildExport(items, 'native', details, en).stats, stats)
  }
})
