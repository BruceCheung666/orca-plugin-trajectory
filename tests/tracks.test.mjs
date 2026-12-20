import { test } from 'node:test'
import assert from 'node:assert/strict'
import { agentKey, chart, chartPage, organize, pageOf, selectRows } from '../panel/model.mjs'
import { project } from '../src/project.mjs'
import { MASK } from '../shared/redact.mjs'
import en from '../locales/en.mjs'

function event(id, item, body, at = 100) {
  return project({ ...item, observedAt: at, body },
    { root: !item.agentId, item_id: id, turn_item_id: 'turn', sequence: at }, false)
}
const tool = (callId, state = 'completed') => ({ kind: 'tool-call', name: 'read', callId, durationMs: 20, state })

test('Nested agents attach to their own parent call despite reused IDs, and resumed agents keep a track', () => {
  const rows = [
    event('root', {}, tool('spawn')),
    event('agent', { agentId: 'a', providerParentRef: 'spawn' }, tool('spawn'), 120),
    event('nested', { agentId: 'b', parentAgentId: 'a', providerParentRef: 'spawn' }, tool('other', 'failed'), 140),
    event('retry', { agentId: 'a', attempt: 2 }, { kind: 'message', role: 'assistant', blocks: [] }, 160),
    event('subcall', { providerParentRef: 'spawn' }, tool('sub'), 180),
    event('background', { agentId: 'shell', producerKind: 'background' }, tool('shell'), 190),
    event('bg-child', { agentId: 'job', producerKind: 'background', parentAgentId: 'a' }, tool('job'), 200)
  ]
  const data = organize(rows)
  assert.equal(data.tracks.size, 2)
  assert.equal(data.lookup.get('agent').parentId, 'root')
  assert.equal(data.lookup.get('nested').parentId, 'agent')
  assert.equal(data.lookup.get('subcall').parentId, 'root')
  assert.equal(data.tracks.get(agentKey(rows[2])).parent, agentKey(rows[1]))
  const axis = chart(data.events, rows, data.tracks)
  const events = axis.points.filter(p => p.id)
  assert.deepEqual(events.map(p => p.lane), [3, 6, 7, 6, 3, 3, 6])
  assert.equal(events[2].color, 'bad')
  const filtered = selectRows(data, 'read', 'tool', new Set(['turn']), new Set(['root']), en, agentKey(rows[1]))
  assert.deepEqual(filtered.shown.map(r => r.id), ['agent', 'bg-child'])
  const page = chartPage(axis.points, data.tracks, 0, new Set(filtered.shown.map(r => r.id)))
  assert.deepEqual(page.markers, [events[1], events[6]])
})

test('A roster label, latest run and child token total stay attached to the same ID as the child messages', () => {
  const roster = event('run', {}, { kind: 'message', role: 'system', blocks: [
    { type: 'text', text: 'fallback' },
    { type: 'subagent', id: 'review', label: 'Review API_KEY=fictional', tokens: 21,
      state: 'completed', startedAt: 110, settledAt: 320, earlierRunsMs: 400 }
  ] })
  const data = organize([roster, event('msg', { agentId: 'review' }, tool('c'))])
  assert.equal(data.tracks.size, 1)
  const [track] = data.tracks.values()
  assert.equal(track.label, 'Review API_KEY=' + MASK)
  assert.equal(track.tokens, 21)
  assert.equal(roster.duration, 210)
  assert.equal(roster.at, 110)
  assert.equal(roster.state, 'done')
  assert.equal(roster.child, true)
  assert.equal(roster.usage, undefined)
  assert.equal(selectRows(data, 'review', 'all', new Set(), new Set()).shown.length, 2)
})

test('Track pages keep every child reachable with a common time scale even when IDs are masked', () => {
  const rows = Array.from({ length: 10 }, (_, i) => event('agent-' + i,
    { agentId: 'token=fake' + i }, tool('read-' + i), 100 + i * 20))
  assert.ok(!JSON.stringify(rows).includes('fake'))
  const data = organize(rows)
  const axis = chart(data.events)
  const last = chartPage(axis.points, data.tracks, 20)
  assert.equal(last.current, 2)
  assert.equal(last.pages, 3)
  assert.equal(last.visible.length, 2)
  assert.equal(pageOf(last.visible[0]), 2)
  assert.deepEqual(last.markers.map(p => p.lane), [6, 7])
  assert.equal(last.markers[0].x, axis.points[8].x)
  assert.equal(last.markers[1].w, axis.points[9].w)
  assert.equal(chartPage(axis.points, data.tracks, -1).visible.length, 4)
  assert.equal(chart([{ ...rows[0], at: null }, ...rows.slice(1)]).timed, false)
})

test('Idle rosters show no active duration and preserve a reported zero token count', () => {
  const item = event('roster', {}, { kind: 'message', role: 'system', blocks: [
    { type: 'subagent', id: 'a', label: 'Unit tests', state: 'idle', tokens: 0, startedAt: 20 }
  ] })
  assert.equal(item.state, 'idle')
  assert.equal(item.duration, null)
  assert.equal(organize([item]).tracks.get(agentKey(item)).tokens, 0)
  assert.equal(chart([item]).points[0].run, true)
})

test('Child turns keep their owning turn and a resumed working agent does not inherit a prior duration', () => {
  const head = event('turn', {}, { kind: 'turn', state: 'completed' })
  const run = event('run', {}, { kind: 'message', role: 'system', blocks: [
    { type: 'subagent', id: 'child', label: 'Guide', state: 'working', startedAt: 110, settledAt: 330 }
  ] })
  const child = event('child-turn', { agentId: 'child', attempt: 2 }, { kind: 'turn',
    contextUsage: { used: { kind: 'percentage', percentage: 75 } } })
  const data = organize([head, run, child])
  assert.equal(run.duration, null)
  assert.equal(run.state, 'running')
  assert.equal(data.tracks.size, 1)
  assert.equal(data.groups.length, 1)
  assert.equal(data.groups[0].head.number, 1)
  assert.equal(data.groups[0].rows.at(-1).id, 'child-turn')
})
