import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { composition } from '../shared/phases.mjs'
import { chart, chartPage, organize, selectRows } from '../panel/model.mjs'
import { parseDSH } from '../panel/import.mjs'
import { hitTest, snapEdge } from '../panel/plot.mjs'
import { fit, fullView, minimumWidth, pan, projectRange, rangeAt, reframe,
  revealMarker, selectedIds, visibleMarks, zoom } from '../panel/viewport.mjs'

const { rows } = parseDSH(readFileSync(new URL('../examples/session.v4.jsonl', import.meta.url), 'utf8'))
const sample = organize(rows)
const clock = chart(sample.events, rows)
const folded = chart(sample.events, rows, undefined, true)
const start = clock.start
const interval = (from, to) => ({ start: start + from, end: start + to })
const close = (a, b) => assert.ok(Math.abs(a - b) <= 1e-9, a + ' ≠ ' + b)
const breakdown = (axis, { start, end }) => composition(axis.intervals, end - start, start)
const stages = report => Object.fromEntries(report.stages.map(s => [s.phase, s.durationMs]))

test('Repeated zoom stays under the cursor and stops at 20 milliseconds or the whole session', () => {
  for (const axis of [clock, folded]) {
    let view = fullView
    for (const scale of [.5, .53, 1.12, .01, .0001]) {
      view = zoom(axis, view, scale, .317)
      close(view.x + view.w * .317, .317)
    }
    close(view.w * axis.span, 20)
    assert.deepEqual(pan(-.3, view.w), { x: 0, w: view.w })
    close(pan(4, view.w).x, 1 - view.w)
    assert.equal(zoom(axis, view, 9000, .5), fullView)
  }
  assert.equal(minimumWidth(chart([{ at: 4 }, { at: 5 }])), 1)
})

test('A folded break maps to the correct edge in both drag directions and preserves the real idle time', () => {
  const { x } = folded.breaks[0]
  assert.equal(folded.span, 15000)
  assert.equal(folded.position(start + 8500), x)
  assert.deepEqual(rangeAt(folded, x, 0), interval(0, 7700))
  assert.deepEqual(rangeAt(folded, x, 1), interval(9400, 16700))
  const range = rangeAt(folded, x + .02, x - .02)
  assert.deepEqual(range, interval(7400, 9700))
  const totals = breakdown(folded, range)
  assert.equal(totals.idleMs, 1700)
  assert.equal(totals.activeMs, 600)
  assert.deepEqual(totals, breakdown(clock, range))
  assert.deepEqual(breakdown(folded, interval(0, 16700)), clock.breakdown)
})

test('Time selection keeps a crossing tool and its nested approval but charges only the selected milliseconds', () => {
  const approval = interval(2340, 3020)
  const ids = selectedIds(clock, approval)
  assert.deepEqual([...ids].map(id => sample.lookup.get(id).kind), ['tool', 'prompt'])
  assert.deepEqual(stages(breakdown(clock, approval)), { input:0, wait:0, output:0, tools:0, approval:680, other:0 })
  const partial = breakdown(clock, interval(2300, 2500))
  assert.equal(stages(partial).tools, 40)
  assert.equal(stages(partial).approval, 160)
  assert.equal(partial.stages[3].share, .2)
  const wait = breakdown(clock, interval(300, 700))
  assert.equal(wait.stages[1].estimatedMs, 400)
  assert.equal(wait.stages[1].share, 1)
  assert.equal([...selectedIds(clock, interval(300, 700))].some(id => sample.lookup.get(id).kind === 'assistant'), true)
})

test('Rounding mouse coordinates to screen pixels still selects the exact failed call', () => {
  const width = 218
  const view = projectRange(folded, interval(1770, 6070))
  const bars = visibleMarks(folded.points, view)
  const edge = x => snapEdge(hitTest(bars, width, x, 63), width, (x - 2) / (width - 5))
  const at = x => view.x + view.w * edge(x)
  assert.deepEqual(rangeAt(folded, at(23), at(194)), interval(2200, 5640))
  assert.equal(edge(105), 103 / 213)
  assert.equal(snapEdge({ id: 'short', x: .5, w: .02 }, width, .505), .505)
  assert.equal(snapEdge(undefined, width, .2), .2)
})

test('Search, issue filters, collapsed rows and a range intersect in the list while context stays on the plot', () => {
  const ids = selectedIds(clock, interval(2400, 2600))
  const select = (query, filter) => selectRows(sample, query, filter, new Set(sample.groups.map(g => g.key)), new Set(), undefined, '', ids)
  const view = select('bash', 'tool')
  assert.equal(view.shown.length, 1)
  assert.equal(view.shown[0].state, 'failed')
  assert.equal(view.markers.size, 2)
  assert.equal(view.list.filter(i => i.row).length, 1)
  assert.equal(select('', 'bad').shown.length, 1)
  assert.equal(select('unrelated', 'all').list.length, 0)
  assert.equal(select('', 'all').markers, null)
  assert.deepEqual(select('', 'all').shown.map(r => r.kind), ['tool', 'prompt'])
})

test('Zooming into a narrow window clips both edges and keeps the original tool duration for hit testing', () => {
  const view = fit(clock, projectRange(clock, interval(2300, 2500)))
  const points = visibleMarks(clock.points, view)
  const tool = hitTest(points, 305, 150, 62)
  assert.equal(tool.duration, 3440)
  assert.equal(tool.x, 0)
  assert.equal(tool.w, 1)
  const decision = points.find(p => p.phase === 'approval')
  close(decision.x, .2)
  close(decision.w, .8)
  assert.equal(hitTest(points, 305, 15, 81), undefined)
  assert.equal(hitTest(points, 305, 150, 81).phase, 'approval')
  assert.equal(revealMarker(view, tool), view)
  const target = clock.points.find(p => p.id && sample.lookup.get(p.id).call === 'test-after')
  const next = revealMarker(view, target)
  assert.equal(view.w, next.w)
  assert.ok(next.x < target.x && next.x + next.w > target.x)
  assert.equal(visibleMarks(clock.points, fullView), clock.points)
})

test('Paging and changing the gap display preserve selection times and zoomed content', () => {
  const range = interval(10300, 12100)
  const view = projectRange(clock, range)
  const next = reframe(clock, folded, view, range)
  assert.deepEqual(next.range, range)
  assert.deepEqual(rangeAt(folded, next.view.x, next.view.x + next.view.w), range)
  const earlier = chart(sample.events, [{ id: 'before', kind: 'user', at: start - 14321 }, ...rows])
  const { view: expanded } = reframe(folded, earlier, next.view, range)
  assert.deepEqual(rangeAt(earlier, expanded.x, expanded.x + expanded.w), range)
  const unrelated = chart([{ at: 2000 }, { at: 2200 }])
  assert.deepEqual(reframe(clock, unrelated, view, range), { view:fullView, range:null })
})

test('Idle-only selections have no active percentage and survive collapsing that gap', () => {
  const idle = interval(8100, 8200)
  assert.equal(selectedIds(clock, idle).size, 0)
  const totals = breakdown(clock, idle)
  assert.equal(totals.idleShare, 1)
  assert.equal(totals.activeMs, 0)
  assert.ok(totals.stages.every(s => s.share === null))
  const state = reframe(clock, folded, projectRange(clock, idle), idle)
  assert.deepEqual(state.range, idle)
  assert.equal(projectRange(folded, idle).w, 0)
  assert.ok(state.view.w > 0 && state.view.w <= 1)
})

test('Ordinal axes use whole entries, a four-event minimum, and stable IDs when prepending history', () => {
  const input = Array.from({ length: 10 }, (_, i) => ({ id:String(i), kind:'tool', at:null }))
  const axis = chart(input)
  const range = rangeAt(axis, .67, .41)
  assert.deepEqual(range, { start:4, end:7 })
  assert.deepEqual([...selectedIds(axis, range)], ['4','5','6'])
  const view = zoom(axis, fullView, .01, .5)
  assert.equal(view.w, .4)
  const older = chart([{ id:'old', kind:'user' }, ...input])
  const next = reframe(axis, older, view, range)
  assert.deepEqual([...selectedIds(older, next.range)], ['4','5','6'])
  close(next.view.w * older.span, 4)
  assert.deepEqual(reframe(axis, clock, view, range), { view:fullView, range:null })
  assert.deepEqual(reframe(axis, chart(input.slice(4)), view, range), { view:fullView, range:null })
})

test('Zooming to whole entries never adds a neighbor at a fractional boundary', () => {
  const axis = chart(Array.from({ length: 100 }, (_, i) => ({ id: String(i), kind: 'tool' })))
  for (const [start, end] of [[0, 7], [29, 58], [30, 90], [56, 100]]) {
    const frame = fit(axis, projectRange(axis, { start, end }))
    assert.deepEqual(rangeAt(axis, frame.x, frame.x + frame.w), { start, end })
  }
})

test('Tiny rounding differences at the end of a view never pull in the next turn', () => {
  const { x } = folded.breaks[0]
  assert.deepEqual(rangeAt(folded, 0, x + Number.EPSILON), interval(0, 7700))
  assert.deepEqual(rangeAt(folded, x - Number.EPSILON, 1), interval(9400, 16700))
  assert.equal(pan(.01, 1 - Number.EPSILON), fullView)
})

test('Overlapping agents count once even on a different track page and remain selectable while filtered', () => {
  const calls = Array.from({ length:7 }, (_, i) => ({
    kind:'tool', id:'tool'+i, at:1000+i, duration:500, state:'done', title:'tool', toolCall:true, agentKey:'a'+i
  }))
  const data = organize(calls)
  const axis = chart(data.events, calls)
  const range = { start:1100, end:1200 }
  const ids = selectedIds(axis, range)
  assert.equal(ids.size, 7)
  const result = selectRows(data, '', 'all', new Set(), new Set(), undefined, 'a6', ids)
  assert.deepEqual(result.shown.map(r => r.id), ['tool6'])
  assert.equal(chartPage(axis.points, data.tracks, 1, result.markers).markers.length, 1)
  assert.equal(stages(breakdown(axis, range)).tools, 100)
})
