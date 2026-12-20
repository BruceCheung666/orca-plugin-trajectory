import { test } from 'node:test'
import assert from 'node:assert/strict'
import { analyzeTime } from '../shared/phases.mjs'
import { chart, chartPage, organize } from '../panel/model.mjs'
import { hitTest } from '../panel/plot.mjs'
import { project } from '../src/project.mjs'
import { parseDSH } from '../panel/import.mjs'
import { buildExport, exportFile } from '../panel/export.mjs'
import { presentation } from '../panel/i18n.mjs'
import { timeSummary } from '../panel/timing.mjs'

const turn = (id, at, duration) => ({ id, turn: id, kind: 'turn', at, duration, state: duration == null ? 'running' : 'ended' })
const call = (id, at, duration, lastUpdate) => ({
  id, turn: 't', kind: 'tool', title: 'read', toolCall: true, at, duration, state: 'done',
  firstUpdate: at, lastUpdate
})
const answer = (id, at, lastUpdate) => ({
  id, turn: 't', kind: 'assistant', at, firstUpdate: at, lastUpdate
})
const decision = (id, at) => ({ id, turn: 't', at, kind: 'meta', prompt: 'automatic' })
const durations = a => Object.fromEntries(a.breakdown.stages.map(s => [s.phase, s.durationMs]))
const axisOf = (rows, fold = false) => chart(organize(rows).events, rows, undefined, fold)

function balanced(a) {
  const { activeMs, idleMs, stages } = a.breakdown
  assert.equal(activeMs + idleMs, a.elapsed)
  assert.equal(stages.reduce((t, s) => t + s.durationMs, 0), activeMs)
  if (activeMs) assert.ok(Math.abs(stages.reduce((t, s) => t + s.share, 0) - 1) < 1e-12)
  let cursor = a.start
  for (const { startMs, endMs } of a.intervals) {
    assert.equal(startMs, cursor)
    assert.ok(endMs > startMs)
    cursor = endMs
  }
  assert.equal(cursor, a.end)
}

test('One wait ends at the first visible update, output occupies the save window, and trailing time stays unclassified', () => {
  const rows = [turn('t', 100, 800), { ...answer('a', 360, 835), at: 350 }]
  const a = analyzeTime(rows)
  balanced(a)
  assert.deepEqual(a.intervals, [
    { phase: 'wait', basis: 'estimated', startMs: 100, endMs: 360 },
    { phase: 'output', basis: 'estimated', startMs: 360, endMs: 835 },
    { phase: 'other', basis: 'unknown', startMs: 835, endMs: 900 }
  ])
  assert.equal(axisOf(rows).points.find(p => p.phase === 'wait').id, 'a')
  assert.equal(rows[1].duration, undefined)
})

test('Parallel tools keep separate markers, count overlap once and start the next wait after the last completion', () => {
  const rows = [turn('t', 0, 6000), call('long', 400, 4420, 4820), call('short', 400, 2422, 2822),
    answer('result', 5300, 5900)]
  const a = analyzeTime(rows)
  balanced(a)
  assert.deepEqual(durations(a), { input: 0, wait: 880, output: 600, tools: 4420, approval: 0, other: 100 })
  const { points } = axisOf(rows)
  assert.deepEqual(points.filter(p => p.phase === 'tools').map(p => p.band), [1, 2])
  assert.equal(hitTest(points, 605, 120, 58).id, 'long')
  assert.equal(hitTest(points, 605, 120, 65).id, 'short')
  assert.equal(hitTest(points, 605, 540, 60), undefined)
})

test('Automatic review precedes reported execution and does not change zero-duration or missing measurements', () => {
  const rows = [turn('t', 0, 6000), call('zero', 100, 0, 1100), decision('a', 1050),
    call('one', 1500, 1200, 3200), decision('b', 2000), call('two', 3600, null, 4900),
    decision('c', 4500), answer('end', 5500, 6000)]
  const a = analyzeTime(rows)
  balanced(a)
  assert.equal(durations(a).approval, 2350)
  assert.equal(durations(a).tools, 1600)
  assert.equal(a.breakdown.stages.find(s => s.phase === 'tools').estimatedMs, 400)
  assert.deepEqual(a.marks.filter(m => m.phase === 'tools').map(m => [m.startMs, m.endMs]),
    [[1100, 1100], [2000, 3200], [4500, 4900]])
  assert.equal(rows[1].duration, 0)
  assert.equal(rows[5].duration, null)
})

test('Ambiguous, duplicated and unbound automatic decisions remain points, even with a matching timestamp', () => {
  const head = turn('t', 0, 2000)
  const a = call('overlap', 400, 500, 1200), b = call('other', 410, 430, 1250)
  const result = decision('status', 600)
  for (const rows of [[a, b, result], [a, result, decision('twice', 620)], [a, { ...result, turn: 'other' }],
    [a, { ...result, child: true }], [{ ...a, turn: '' }, { ...result, turn: '' }],
    [{ ...a, firstUpdate: undefined }, result], [a, decision('in-flight', 810)], [a, decision('late', 1300)]]) {
    const time = analyzeTime([head, ...rows])
    assert.equal(durations(time).approval, 0)
    assert.ok(time.marks.some(m => m.phase === 'approval' && m.startMs === m.endMs))
  }
})

test('Only host status records and explicit prompt kinds supply approval evidence', () => {
  const row = { root: 1, item_id: 'item', turn_item_id: 't' }
  const text = 'Automatic approval review approved (risk: low)'
  const status = body => project({ observedAt: 250, body }, row, false)
  assert.equal(status({kind:'status',text}).prompt, 'automatic')
  assert.equal(status({kind:'status',text:'Automatic approval review denied'}).prompt, 'automatic')
  assert.equal(status({kind:'status',text:'An example: ' + text}).prompt, undefined)
  assert.equal(status({kind:'message',role:'assistant',blocks:[{type:'text',text}]}).prompt, undefined)
  const approval = status({kind:'approval',resolution:{state:'resolved',resolvedAt:450}})
  const question = status({kind:'question',startedAt:480,resolution:{state:'resolved',resolvedAt:550}})
  const a = analyzeTime([turn('t', 0, 1000), call('cmd', 100, 600), approval, question])
  assert.equal(durations(a).input, 70)
  assert.equal(durations(a).approval, 200)
  assert.equal(durations(a).tools, 330)
  assert.equal(a.breakdown.stages.find(s => s.phase === 'approval').estimatedMs, 0)
  balanced(a)
})

test('A child turn does not become user input or a second request on the parent clock', () => {
  const a = analyzeTime([turn('t', 0, 700), { ...turn('child', 120, 500), child: true, turn: 't' },
    { ...call('child-call', 200, 150), child: true }, answer('a', 450, 550)])
  assert.deepEqual(durations(a), { input: 0, wait: 300, output: 100, tools: 150, approval: 0, other: 150 })
  balanced(a)
})

test('Only completed root-turn gaps collapse, from the previous end to the next user opener', () => {
  const rows = [turn('t', 0, 100), answer('a', 20, 95),
    { id: 'u', kind: 'user', at: 10100 }, { ...turn('next', 10110, 190), opener: 'u' },
    { ...call('sub', 10150, 100), child: true, agent: 'child', turn: 'next' }]
  const wall = axisOf(rows), axis = axisOf(rows, true)
  assert.equal(wall.end - wall.start, 10300)
  assert.equal(axis.end, wall.end)
  assert.equal(axis.middle, 10150)
  assert.equal(axis.breaks.length, 1)
  assert.equal(axis.breakdown.activeMs, 300)
  assert.equal(axis.breakdown.idleMs, 10000)
  const sub = axis.points.find(p => p.id === 'sub')
  assert.equal(sub.x, 0.5)
  assert.ok(Math.abs(sub.w - 1 / 3) < 1e-12)
  assert.equal(axis.points.find(p => p.id === 'u').x, 1 / 3)
  assert.deepEqual(chartPage(axis.points, organize(rows).tracks, 0, new Set(['sub'])).markers, [sub])
  assert.deepEqual(axis.breakdown, wall.breakdown)
})

test('Multiple breaks use one scale and retain active time even with a day between turns', () => {
  const rows = [turn('t', 0, 100), turn('b', 86400100, 100), turn('c', 86405200, 400)]
  const axis = axisOf([...rows, {id:'marker',at:86405300,kind:'user'}], true)
  assert.equal(axis.breaks.length, 2)
  assert.equal(axis.middle, 86405300)
  assert.equal(axis.points.find(p => p.id === 'marker').x, .5)
  assert.equal(axis.breakdown.activeMs, 600)
  assert.equal(axis.breakdown.idleMs, 86405000)
})

test('Unfinished turns, missing clocks and intervening activity prevent false gap folding', () => {
  const head = turn('t', 0, 100), next = turn('n', 900, 100)
  for (const rows of [[turn('t', 0, null), next], [head, turn('x', null, null), next],
    [head, { ...call('sub', 25, 620), child: true }, next], [head, answer('extra', 150, 250), next],
    [head, { ...call('running', 25, null), child: true, state: 'running' }, next],
    [head, { id:'unknown', at:null, kind:'meta' }, next], [head, turn('n', 50, 600)]]) {
    const a = analyzeTime(rows)
    assert.equal(a.breakdown.idleMs, 0)
    balanced(a)
  }
  const a = analyzeTime([head, { ...answer('a', 1, 2), at: null }, answer('b', 80, 90)])
  assert.equal(durations(a).wait, 0)
})

test('No wait before an ungrouped or partial record, after an unresolved call, or after an untimed assistant', () => {
  const head = turn('t', 0, 200)
  const tail = answer('after', 150, 160)
  for (const rows of [[tail], [call('orphan', 10, 20), { ...tail, turn: '' }],
    [head, { ...call('busy', 10, 20, 30), state: 'running' }, tail],
    [head, { ...answer('a', 10, 10), firstUpdate: undefined }, tail]]) {
    const a = analyzeTime(rows)
    assert.equal(a.marks.filter(m => m.id === tail.id && m.phase === 'wait').length, 0)
  }
  assert.equal(analyzeTime([{at:0}]).breakdown, null)
  assert.equal(analyzeTime([call('zero', 0, 0)]).breakdown.stages[0].share, null)
})

test('A clock with only turn headers can still display its elapsed range without dividing by zero', () => {
  const axis = axisOf([turn('a', 0, 0), turn('b', 100, 0)], true)
  assert.equal(axis.timed, true)
  assert.equal(axis.folded, false)
  assert.equal(axis.breakdown.idleShare, 1)
  assert.equal(axis.breakdown.activeMs, 0)
  assert.deepEqual(axis.points.map(p => p.x), [0, 1])
})

test('DeepSeek text chunks split a request window without exposing its private stream', () => {
  const stream = [
    { type: 'reasoning-chunks', time0: 12, dt: [1], texts: ['hidden-one','hidden-two'] },
    { type: 'text-chunks', time0: 31, dt: [2, 5], texts: ['x','y','z'] },
    { type: 'chunk', time: 46, chunk: {type:'usage',usage:{outputTokens:14}} },
    { type: 'text-chunks', time0: 48, dt: [4], texts: ['a','b'] }
  ]
  function parse(parts) {
    const log = [{ type:'session',version:4 }, { type:'turn/start',time:0,data:{turn:1} },
      { type:'step/start',time:10,data:{step:1} },
      { type:'assistant/message',time:60,data:{stream:parts,step:1,message:{content:'hello'}} },
      { type:'turn/end',time:80,data:{reason:{kind:'completed'}} }]
    return parseDSH(log.map(r => JSON.stringify(r)).join('\n'))
  }
  const { rows, details } = parse(stream)
  const a = analyzeTime(rows, 'import')
  assert.deepEqual(durations(a), { input: 0, wait: 21, output: 21, tools: 0, approval: 0, other: 38 })
  assert.equal(rows[1].duration, 50)
  assert.equal(rows[1].usage.outputTokens, 14)
  for (const parts of [[], [stream[0]], [{ ...stream[1], time0: 9 }], [{ ...stream[1], dt: [1,-1] }],
    [{ ...stream[1], dt: [3] }], [{ ...stream[1], time0: 57 }]]) {
    const b = analyzeTime(parse(parts).rows, 'import')
    assert.equal(durations(b).wait, 50)
    assert.equal(durations(b).output, 0)
  }
  for (const lang of ['en','zh-CN','zh-TW']) {
    const p = presentation(lang)
    const report = buildExport([...details.values()], 'import', true, p.t)
    assert.deepEqual(report.intervals, a.intervals)
    assert.equal(report.entries[1].firstUpdateMs, 31)
    assert.equal(report.entries[1].lastUpdateMs, 52)
    const md = exportFile(report, 'md', p).data
    assert.ok(md.includes(p.t.timingImport))
    assert.ok(md.includes(p.t.phaseOutput))
    assert.ok(!md.includes('hidden-one') && !JSON.stringify(report).includes('hidden-two'))
  }
})

test('A mixed stage separates estimated and recorded contributions, including small nonzero shares', () => {
  const a = analyzeTime([turn('t', 0, 20000), call('a', 2000, 4), call('b', 2200, null, 2202)])
  for (const tag of ['en','zh-CN','zh-TW']) {
    const language = presentation(tag)
    const item = timeSummary(a.breakdown, language, false).stages.find(s => s.phase === 'tools')
    assert.ok(item.basis.includes(language.t.estimatedTime) && item.basis.includes(language.t.recordedTime))
    assert.equal(item.ratio, '<0.1%')
  }
})

test('Imported approvals pair within a turn and take precedence inside a recorded tool window', () => {
  const events = [
    { type:'session',version:4 }, { type:'turn/start', time:0, data:{turn:1} },
    { type:'tool/call',time:10,data:{callId:'c',name:'bash'} },
    { type:'approval/asked',time:20,data:{id:'private-approval',toolName:'bash',callId:'c',reason:'token=example-value'} },
    { type:'approval/decided',time:80,data:{id:'private-approval',outcome:'allowed-once'} },
    { type:'tool/result',time:130,data:{callId:'c',message:{content:'ok'}} },
    { type:'approval/asked',time:150,data:{id:'again',toolName:'write'} },
    { type:'turn/end',time:160,data:{reason:{kind:'interrupted'}} },
    { type:'turn/start',time:200,data:{turn:2} },
    { type:'approval/decided',time:220,data:{id:'again',outcome:'cancelled'} },
    { type:'approval/asked',time:240,data:{id:'reused',toolName:'write'} },
    { type:'approval/asked',time:250,data:{id:'reused',toolName:'write'} },
    { type:'approval/decided',time:270,data:{id:'reused',outcome:'rejected'} },
    { type:'turn/end',time:300,data:{reason:{kind:'completed'}} }
  ]
  const { rows, omitted, details } = parseDSH(events.map(r => JSON.stringify(r)).join('\n'))
  const a = analyzeTime(rows, 'import')
  balanced(a)
  assert.equal(omitted, 2)
  assert.equal(a.breakdown.idleMs, 40)
  assert.equal(durations(a).approval, 60)
  assert.equal(durations(a).tools, 60)
  assert.equal(a.breakdown.stages[4].estimatedMs, 0)
  assert.deepEqual(rows.filter(r => r.prompt).map(r => r.state), ['done','interrupted','unknown','unknown'])
  const report = buildExport(rows.map(r => details.get(r.id)), 'import', true, presentation('en').t)
  assert.equal(report.stats.calls, 1)
  assert.equal(report.stats.ranked[0].total, 120)
  assert.equal(report.entries[2].parentEntry, 2)
  assert.ok(!JSON.stringify(report).includes('private-approval') && !JSON.stringify(report).includes('example-value'))
})

test('A continued turn supplies only its end for a gap, without extending the loaded time range', () => {
  const prior = turn('t', 10, 990)
  const page = [answer('last', 910, 980), { id:'new', kind:'user', at:61000 },
    { ...turn('n', 61010, 190), opener:'new' }]
  const data = organize(page, 1, prior)
  const graph = chart(data.events, page, data.tracks, true, prior)
  assert.equal(graph.start, 910)
  assert.equal(graph.end, 61200)
  assert.equal(graph.breakdown.idleMs, 60000)
  assert.equal(graph.breakdown.activeMs, 290)
  assert.equal(graph.points.some(p => p.id === 't' || p.phase === 'wait'), false)
  assert.equal(chart(data.events, page, data.tracks, true).breakdown.idleMs, 0)
  assert.equal(chart(data.events, page, data.tracks, true, turn('unrelated', 10, 990)).breakdown.idleMs, 0)
})
