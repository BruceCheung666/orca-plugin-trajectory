import { icon, icons } from './icons.mjs'
import { bad, organize, selectRows, chart, agentKey, chartPage, pageOf, phases } from './model.mjs'
import { ImportError, MAX_BYTES, parseDSH } from './import.mjs'
import { presentation, translateDocument } from './i18n.mjs'
import { MASK, redact } from '../shared/redact.mjs'
import { summarize } from '../shared/stats.mjs'
import { usageSummary, usageFacts } from './usage.mjs'
import { phaseLabels, timeSummary } from './timing.mjs'
import { drawMinimap, drawPlot, hitTest, laneHeight, snapEdge } from './plot.mjs'
import { navigation, rangeLabel } from './navigation.mjs'
import { visibleMarks } from './viewport.mjs'
import { composition } from '../shared/phases.mjs'
import { exportDialog } from './export-dialog.mjs'

const hostLanguage = () => window.orca ? window.orca.locale : navigator.language
let hostTag = hostLanguage()
let language = presentation(hostTag)
let { t } = language

const ui = Object.fromEntries([...document.querySelectorAll('[id]')].map(e => [e.id, e]))
const exporter = exportDialog(ui, toast)
let axis = chart([]), plottedRows, plottedFold
const estimates = new Map()
const s = {
  agent: '', trackPage: 0, foldGaps: true,
  rows: [], sessions: [], scope: '', session: '', epoch: '', version: '', before: null,
  earlier: 0, previous: null, imported: null, query: '', filter: 'all', folded: new Set(),
  hidden: new Set(), active: null, detail: null, part: 'output', wrap: true, follow: true,
  live: true, busy: false, olderBusy: false, pending: null, page: 0, failed: false
}
let data = organize([]), view = selectRows(data, '', 'all', s.folded, s.hidden)
let timer, request, detailRequest, refreshGeneration = 0, detailGeneration = 0
let frame = 0, toastTimer, workspaceSeen, statsRequest
const nav = navigation(ui, axis, language, {
  redraw() {
    keyboardPoint = null
    paintChart()
    updateLatest()
  },
  filter() {
    s.follow = false
    rebuild()
    ui.feed.scrollTop = 0
    renderWindow()
  },
  snap: (event, position) => snapEdge(nearest(event), plot.width, position),
  open(event) {
    const point = nearest(event)
    if (point) void openPoint(point)
    else if (nav.range) nav.clear()
  },
  tip: showTip
})
icons()
translateDocument(document, language)
ui.workspace.textContent = t.localSessions
labelButton(ui.expand, t.expand)
labelButton(ui.fold, t.foldAll)
empty(t.reading)

// Host exceptions may contain an untranslated diagnostic. Only show known, actionable messages.
function explain(error, fallback) {
  switch (error?.code) {
    case 'workspace': case 'scope': case 'changed': case 'database': case 'busy':
    case 'schema': case 'stale': case 'invalid': case 'timeout': case 'not_permitted': case 'rate_limited':
      return t[error.code]
    default: return fallback
  }
}

function failedRequest(result) {
  return Object.assign(new Error(result.message), { code: result.code })
}

function labelButton(button, label) {
  button.title = label
  button.setAttribute('aria-label', label)
}

function el(tag, cls, text) {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text != null) e.textContent = text
  return e
}
function button(title, name, action) {
  const b = el('button')
  labelButton(b, title)
  b.append(icon(name))
  b.onclick = event => { event.stopPropagation(); action() }
  return b
}
function notice(text = '', info = false) {
  ui.notice.hidden = !text
  ui.notice.classList.toggle('info', info)
  ui.notice.textContent = text
}
function toast(text) {
  ui.toast.textContent = text
  ui.toast.hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { ui.toast.hidden = true }, 2200)
}
function empty(title, message = '', importable = false) {
  ui.emptyTitle.textContent = title
  ui.emptyMsg.textContent = message
  ui.choose.hidden = !importable
  ui.empty.hidden = false
}
function liveButton() {
  ui.live.classList.toggle('paused', !s.live)
  ui.live.querySelector('span').textContent = s.live ? t.live : t.paused
  labelButton(ui.live, s.live ? t.pause : t.resume)
}
function setListHeight() {
  ui.list.style.height = view.height + 'px'
  ui.older.hidden = !s.before || Boolean(s.imported)
  ui.older.disabled = s.olderBusy
  ui.older.textContent = s.olderBusy ? t.loading : t.older
}
function updateLatest() {
  const filtered = s.query || s.agent || s.filter !== 'all'
  ui.latest.hidden = Boolean(s.imported || s.active || filtered || nav.range) ||
    (!s.pending && (s.follow || nav.inspecting))
  ui.latest.lastChild.textContent = s.pending ? t.pending : t.latest
}
function rebuild(tail = false) {
  // A filter changes the visible markers, never the clock or the source rows.
  if (s.rows !== plottedRows || s.foldGaps !== plottedFold) {
    data = organize(s.rows, s.earlier, s.previous, t)
    axis = chart(data.events, s.rows, data.tracks, s.foldGaps, s.previous)
    nav.update(axis)
    plottedRows = s.rows
    plottedFold = s.foldGaps
    estimates.clear()
    for (const point of axis.points) {
      if (point.basis === 'estimated' && point.phase !== 'wait') estimates.set(point.id, point)
    }
  }
  const focused = data.tracks.get(s.agent)
  if (focused) s.trackPage = pageOf(focused)
  else s.agent = ''
  view = selectRows(data, s.query, s.filter, s.folded, s.hidden, t, s.agent, nav.ids)
  keyboardPoint = null
  if (s.active && !view.list.some(item => (item.row ?? item.group?.head)?.id === s.active)) closeDetail()
  else if (s.active) rebuildDetailButtons()
  setListHeight()
  ui.empty.hidden = view.list.length > 0
  if (!view.list.length && s.rows.length) empty(t.noMatches, nav.range ? t.rangeEmpty : t.searchScope)
  const foldText = data.groups.length && data.groups.every(g => s.folded.has(g.key)) ? t.unfoldAll : t.foldAll
  labelButton(ui.fold, foldText)
  ui.fold.disabled = view.searching
  ui.matches.textContent = s.query ? t.matches(view.shown.length) : ''
  ui.overview.hidden = !s.rows.length
  ui.stats.hidden = !s.rows.length
  ui.export.hidden = !s.rows.length
  ui.toolbar.hidden = !s.rows.length
  updateLatest()
  renderStats()
  renderChart()
  if (tail && !nav.inspecting) {
    s.follow = true
    ui.feed.scrollTop = ui.feed.scrollHeight
    ui.latest.hidden = true
  }
  renderWindow()
}

function renderStats() {
  const track = data.tracks.get(s.agent)
  ui.stat.hidden = Boolean(track)
  ui.focusedTrack.hidden = !track
  ui.trackName.textContent = track ? [track.name, track.label].filter(Boolean).join(' · ') : ''
  ui.trackTokens.textContent = track?.tokens == null ? '' : t.agentTokens + ' ' + language.number(track.tokens)
  labelButton(ui.focusedTrack, track ? t.clearAgent + ' · ' + trackDescription(track) : t.clearAgent)
  ui.counts.replaceChildren()
  const add = (count, unit, cls = '', clickable = false) => {
    const item = el(clickable ? 'button' : 'span', cls)
    item.append(el('b', '', language.number(count)), ' ' + unit(count))
    if (clickable) {
      item.id = 'zoomIssue'
      item.append(icon('search'))
      labelButton(item, t.nextIssue + ' · ' + item.textContent)
      item.onclick = zoomIssue
    }
    ui.counts.append(item)
  }
  add(data.groups.filter(g => g.head).length, t.turnUnit)
  add(data.events.filter(r => r.toolCall).length, t.toolUnit)
  const issues = data.events.filter(bad).length
  if (issues) add(issues, t.issueUnit, 'danger', view.shown.some(bad))
  ui.counts.title = t.loadedStats
  ui.span.textContent = axis.timed ? language.elapsed(axis.end - axis.start) : t.entries(data.events.length)
  ui.span.title = axis.timed ? t.timeSpan : t.byOrder
  ui.gapBar.hidden = !axis.timed || !axis.breakdown?.idleMs || !axis.breakdown?.activeMs
  ui.gapToggle.setAttribute('aria-pressed', String(axis.folded))
  ui.gapLabel.textContent = axis.folded ? t.gapsFolded : t.foldGaps
  ui.idleTime.textContent = ui.gapBar.hidden ? '' : language.elapsed(axis.breakdown.idleMs)
  ui.activeTime.textContent = ui.gapBar.hidden ? '' : t.activeTime + ' ' + language.elapsed(axis.breakdown.activeMs)
  ui.gapToggle.setAttribute('aria-label', ui.gapLabel.textContent + ' ' + ui.idleTime.textContent)
  const names = phaseLabels(t)
  for (const [i, phase] of phases.entries()) {
    const stage = axis.breakdown?.stages[i]
    const estimated = axis.timed && stage?.estimatedMs > 0 && stage.estimatedMs === stage.durationMs
    const label = ui.labels.children[i]
    const text = names[phase] + (estimated ? ' ≈' : '')
    if (label.textContent !== text) label.textContent = text
    label.title = estimated ? names[phase] + ' · ' + t.estimatedTime : names[phase]
  }
}
ui.gapToggle.onclick = () => {
  s.foldGaps = !s.foldGaps
  rebuild()
}

function renderTimeReport(breakdown) {
  const { active, gap, stages, method } = timeSummary(breakdown, language, Boolean(s.imported))
  ui.activeTotal.textContent = breakdown ? active : ''
  ui.idleTotal.textContent = gap
  ui.phaseBar.hidden = ui.explanation.hidden = !stages.length
  ui.timeNote.textContent = stages.length ? t.timingNote : breakdown?.idleMs ? t.idleOnly : t.noIntervals
  ui.timeMethod.textContent = method
  ui.phaseBar.replaceChildren()
  ui.phaseRows.replaceChildren()
  for (const stage of stages) {
    const color = 'phase-' + stage.phase
    const segment = el('span', color)
    segment.style.flexGrow = String(stage.share)
    ui.phaseBar.append(segment)
    const row = el('li', color)
    const name = el('span', 'phaseTitle', stage.label)
    if (stage.basis) name.append(el('span', 'basis', stage.basis))
    row.append(name, el('span', 'phaseValue', stage.duration), el('span', 'phaseRatio', stage.ratio))
    ui.phaseRows.append(row)
  }
}

function renderReport(stats) {
  const { elapsed, calls, settled, failed, failureRate, ranked, rankedCount } = stats
  const number = language.number
  ui.reportStatus.textContent = s.imported ? t.importedStats : t.snapshot + ' ' + language.time(Date.now())
  ui.elapsed.textContent = language.elapsed(elapsed)
  ui.callCount.textContent = number(calls)
  ui.failureRate.textContent = failureRate == null ? '—' : language.percent(failureRate)
  ui.failureRate.classList.toggle('failed', failed > 0)
  ui.outcomes.hidden = calls === 0
  ui.outcomes.textContent = settled ? t.outcomes(number(settled - failed), number(failed)) : t.noOutcomes
  if (settled && calls > settled) ui.outcomes.append(' · ' + t.excluded(number(calls - settled)))
  renderTimeReport(stats.breakdown)
  const report = usageSummary(stats.tokens, language)
  ui.usageNote.textContent = report.note
  ui.usageFacts.replaceChildren()
  for (const [key, value] of report.facts) ui.usageFacts.append(el('dt', '', key), el('dd', '', value))
  ui.usageCoverage.hidden = !report.partial
  ui.rateNote.hidden = stats.tokens.rate == null
  ui.rankCount.textContent = rankedCount > ranked.length ? number(ranked.length) + ' / ' + number(rankedCount) : ''
  ui.ranking.replaceChildren(...ranked.map((tool, index) => {
    const row = el('li'), head = el('div', 'bar rankLine')
    const name = el('span', 'toolName cut', tool.name)
    name.title = tool.name
    head.append(el('span', 'rankIndex', number(index + 1)), name, el('span', 'metric duration', language.elapsed(tool.total)))
    const track = el('div', 'timeTrack')
    const fill = el('div', 'timeFill')
    fill.style.width = (ranked[0].total ? tool.total / ranked[0].total * 100 : 0) + '%'
    track.append(fill)
    const info = el('div', 'rankInfo')
    info.append(el('span', '', number(tool.calls) + ' ' + t.toolUnit(tool.calls)))
    if (tool.timed !== tool.calls) info.append(el('span', '', t.timed + ' ' + number(tool.timed)))
    info.append(el('span', '', t.average + ' ' + language.elapsed(tool.total / tool.timed)))
    if (tool.failed) info.append(el('span', 'failed', t.failed + ' ' + number(tool.failed)))
    row.append(head, track, info)
    return row
  }))
  ui.rankNote.textContent = ranked.length ? t.rankNote(number(stats.timed), number(calls)) : t.noTimes
  if (!calls) ui.rankNote.textContent = t.noCalls
  ui.reportData.hidden = false
}

function closeReport() {
  statsRequest?.abort()
  if (ui.report.open) ui.report.close()
  ui.report.classList.remove('rangeReport')
  ui.rangeTime.textContent = ui.rangeIdle.textContent = ui.rangeActive.textContent = ''
  ui.reportData.hidden = true
  for (const field of [ui.reportStatus, ui.elapsed, ui.callCount, ui.failureRate, ui.outcomes, ui.usageNote, ui.rankCount, ui.rankNote]) field.textContent = ''
  ui.ranking.replaceChildren()
  ui.usageFacts.replaceChildren()
  ui.phaseBar.replaceChildren()
  ui.phaseRows.replaceChildren()
  ui.activeTotal.textContent = ui.idleTotal.textContent = ''
  ui.explanation.open = false
}

function showRangeStats() {
  const range = nav.range
  if (!range || !axis.timed) return
  statsRequest?.abort()
  const elapsed = range.end - range.start
  const breakdown = composition(axis.intervals, elapsed, range.start)
  ui.report.classList.add('rangeReport')
  ui.reportTitle.textContent = t.rangeStats
  ui.reportStatus.textContent = rangeLabel(axis, range, language)
  ui.rangeTime.textContent = language.elapsed(elapsed)
  ui.rangeActive.textContent = language.elapsed(breakdown.activeMs)
  ui.rangeIdle.textContent = language.elapsed(breakdown.idleMs)
  renderTimeReport(breakdown)
  ui.reloadReport.hidden = true
  ui.reportData.hidden = false
  ui.report.showModal()
  ui.reportBody.scrollTop = 0
}

async function openReport() {
  statsRequest?.abort()
  const controller = statsRequest = new AbortController()
  ui.reportTitle.textContent = t.statsTitle
  ui.report.classList.remove('rangeReport')
  ui.reloadReport.hidden = Boolean(s.imported)
  ui.reloadReport.disabled = true
  ui.reportData.hidden = true
  ui.reportStatus.textContent = t.loading
  if (!ui.report.open) {
    ui.report.showModal()
    ui.reportBody.scrollTop = 0
  }
  try {
    if (s.imported) return renderReport(summarize(s.rows, 'import'))
    const result = await orca.plugin.request('stats', sessionRef(), { signal: controller.signal, timeoutMs: 15000 })
    if (controller.signal.aborted) return
    if (!result.ok) {
      if (['changed', 'stale', 'scope', 'workspace'].includes(result.code)) {
        reset(); empty(t.reloading); void refresh(true, true); return
      }
      throw failedRequest(result)
    }
    renderReport(result.stats)
  } catch (error) {
    if (!controller.signal.aborted) ui.reportStatus.textContent = explain(error, t.statsError)
  } finally {
    if (!controller.signal.aborted) ui.reloadReport.disabled = false
  }
}
ui.export.onclick = () => exporter.open({ language, imported: s.imported, ref: sessionRef() })
ui.stats.onclick = ui.reloadReport.onclick = () => void openReport()
ui.rangeStats.onclick = showRangeStats
ui.closeReport.onclick = closeReport
ui.report.oncancel = event => { event.preventDefault(); closeReport() }
ui.report.onclick = event => { if (event.target === ui.report) closeReport() }

function renderWindow() {
  const scroll = Math.max(0, ui.feed.scrollTop - ui.list.offsetTop)
  const top = scroll - 180, end = scroll + ui.feed.clientHeight + 180
  const visible = view.list.filter(item => item.top + item.height >= top && item.top <= end)
  const focused = document.activeElement?.closest('[data-row]')?.dataset.row
  const nodes = []
  for (const entry of visible) {
    let e
    if (entry.type === 'group') {
      const g = entry.group
      e = el('div', 'group' + (g.head?.id === s.active ? ' active' : ''))
      const fold = button(g.label + ' · ' + (entry.closed ? t.expandTurn : t.collapseTurn), entry.closed ? 'right' : 'down', () => {
        if (view.searching) { toast(t.clearTurns); return }
        s.folded.has(g.key) ? s.folded.delete(g.key) : s.folded.add(g.key)
        rebuild()
      })
      fold.className = 'groupBtn'
      fold.setAttribute('aria-expanded', String(!entry.closed))
      fold.append(el('span', 'cut', g.label), el('small', '', t.entries(entry.size)))
      e.append(fold)
      if (g.head) {
        if (bad(g.head)) e.append(el('span', 'flag ' + g.head.state, t[g.head.state]))
        const ctx = language.contextLabel(g.head.context)
        if (ctx) {
          const label = el('span', 'tag cut', t.context + ' ' + ctx)
          label.title = t.turnUsage
          e.append(label)
        }
        const info = button(t.turnDetails, 'turn', () => select(g.head.id))
        info.className = 'groupInfo'
        info.replaceChildren(el('span', g.head.state === 'running' ? 'running' : '', g.head.state === 'running' ? t.running : language.elapsed(g.head.duration)))
        e.append(info)
      }
    } else {
      const r = entry.row
      e = el('div', ['row', r.kind, r.id === s.active ? 'active' : '', r.child ? 'nested' : '', bad(r) ? 'failure' : ''].filter(Boolean).join(' '))
      e.dataset.row = r.id
      const glyph = el('span', 'glyph')
      glyph.append(icon(r.kind))
      const track = data.tracks.get(agentKey(r))
      let role = track?.name || t.child
      if (r.background) role = t.background
      const label = [r.title, r.child && role, t[r.state], r.preview].filter(Boolean).join(' · ')
      const b = button(label, r.kind, () => select(r.id))
      b.className = 'record'
      b.dataset.id = r.id
      b.replaceChildren()
      const first = el('span', 'bar')
      first.append(el('span', 'label cut', r.title))
      if (r.state && (r.state !== 'done' || r.kind === 'tool')) first.append(el('span', 'flag ' + r.state, t[r.state]))
      if (r.request) first.append(el('span', 'tag', '#' + r.request))
      const estimate = r.duration == null && r.state !== 'running' && estimates.get(r.id)
      const duration = estimate ? '≈' + language.elapsed(estimate.duration) :
        r.state === 'running' ? '…' : language.elapsed(r.duration)
      const metric = el('span', 'metric duration', duration)
      if (estimate) {
        const hint = phaseLabels(t)[estimate.phase] + ' · ' + t.estimatedTime + ' ' + language.elapsed(estimate.duration)
        metric.title = hint
        labelButton(b, label + ' · ' + hint)
      }
      first.append(metric)
      const second = el('span', 'bar')
      if (r.child) second.append(el('span', 'tag', role))
      second.append(el('span', 'preview cut', r.preview || (r.kind === 'tool' ? t.showTool : t.showDetails)), el('span', 'metric', language.time(r.at)))
      b.append(first, second)
      e.append(glyph, b)
      if (data.children.has(r.id)) {
        const isClosed = s.hidden.has(r.id)
        const toggle = button(isClosed ? t.expandChildren : t.collapseChildren, isClosed ? 'right' : 'down', () => {
          if (view.searching) { toast(t.clearChildren); return }
          isClosed ? s.hidden.delete(r.id) : s.hidden.add(r.id)
          rebuild()
        })
        toggle.className = 'toggleChild'
        toggle.setAttribute('aria-expanded', String(!isClosed))
        toggle.append(el('span', '', data.children.get(r.id)))
        e.append(toggle)
      }
    }
    e.style.top = entry.top + 'px'
    nodes.push(e)
  }
  ui.list.replaceChildren(...nodes)
  if (focused) ui.list.querySelector('[data-row="' + CSS.escape(focused) + '"] button')?.focus({ preventScroll: true })
}

function jump(id) {
  const r = data.lookup.get(id)
  if (!r) return
  const groupKey = r.group ?? r.turn
  s.folded.delete(groupKey)
  let p = r.parentId
  for (let depth = 0; p && depth < 32; depth++) { s.hidden.delete(p); p = data.lookup.get(p)?.parentId }
  rebuild()
  const entry = view.list.find(x => x.row?.id === id || x.group?.head?.id === id)
  if (entry) {
    s.follow = false
    ui.feed.scrollTop = ui.list.offsetTop + entry.top - 60
    renderWindow()
  }
}

let plot = { points: [], width: 0 }
function chooseAgent(key, page) {
  s.agent = key
  s.trackPage = page
  s.follow = false
  rebuild()
  ui.feed.scrollTop = 0
}
ui.focusedTrack.onclick = () => chooseAgent('', s.trackPage)
ui.prevTracks.onclick = () => chooseAgent('', s.trackPage - 1)
ui.nextTracks.onclick = () => chooseAgent('', s.trackPage + 1)

function trackDescription(track) {
  const parent = data.tracks.get(track.parent)
  const label = [track.name, track.label, parent && t.parentAgent + ' · ' + parent.name,
    t.entries(track.count), track.tokens != null && t.agentTokens + ' ' + language.number(track.tokens)]
  return label.filter(Boolean).join(' · ')
}

function renderTracks(page) {
  ui.trackPager.hidden = page.pages < 2
  ui.prevTracks.disabled = page.current === 0
  ui.nextTracks.disabled = page.current + 1 === page.pages
  ui.trackPage.textContent = (page.current + 1) + ' / ' + page.pages
  const old = [...ui.labels.querySelectorAll('button')]
  for (const [index, track] of page.visible.entries()) {
    const b = old[index] || el('button', 'agentLane')
    if (!old[index]) ui.labels.append(b)
    const active = track.key === s.agent
    const description = trackDescription(track)
    const name = active ? t.clearAgent : t.focusAgent
    labelButton(b, name + ' · ' + description)
    b.setAttribute('aria-pressed', String(active))
    b.style.setProperty('--track', 'var(--agent' + track.index % 4 + ')')
    b.textContent = track.name
    b.onclick = () => chooseAgent(active ? '' : track.key, page.current)
  }
  for (const b of old.slice(page.visible.length)) b.remove()
}

let keyboardPoint = null, lastIssue = ''
function renderChart() {
  ui.tip.hidden = true
  if (ui.overview.hidden) return
  const page = chartPage(axis.points, data.tracks, s.trackPage, view.markers)
  s.trackPage = page.current
  renderTracks(page)
  plot.page = page
  drawMinimap(ui.minimap, axis)
  paintChart()
}

function paintChart() {
  ui.tip.hidden = true
  if (!plot.page || ui.overview.hidden) return
  const frame = nav.view
  nav.render(language, view.shown.length)
  const width = ui.axis.clientWidth
  if (!width) return
  const points = visibleMarks(plot.page.markers, frame)
  const breaks = visibleMarks(axis.breaks, frame)
  plot = { page: plot.page, points, breaks, width }
  const focused = keyboardPoint && points.find(p => p.id === keyboardPoint.id && p.phase === keyboardPoint.phase)
  drawPlot(ui.axis, { folded: axis.folded, breaks }, { ...plot.page, markers: points }, s.active, focused)
  const labels = ui.scale.children
  if (axis.timed) {
    const fine = frame.w * axis.span < 10000
    const stamp = value => {
      if (!fine) return language.time(value)
      const time = language.precise(Math.round(value))
      return width < 165 ? time.slice(3) : time
    }
    labels[0].textContent = stamp(axis.valueAt(frame.x))
    labels[1].textContent = width > (fine ? 255 : 215) ? stamp(axis.valueAt(frame.x + frame.w / 2)) : ''
    labels[2].textContent = stamp(axis.valueAt(frame.x + frame.w, true))
  } else {
    labels[0].textContent = frame.w === 1 ? t.order : '#' + (1 + Math.floor(axis.valueAt(frame.x)))
    labels[1].textContent = ''
    labels[2].textContent = frame.w === 1 ? t.entries(data.events.length) : '#' + Math.ceil(axis.valueAt(frame.x + frame.w))
  }
}

function focusMarker(point) {
  keyboardPoint = point
  nav.reveal(point)
  renderChart()
  const mark = plot.points.find(p => p.id === point.id && p.phase === point.phase)
  if (!mark) return
  const rect = ui.axis.getBoundingClientRect()
  pointTip(mark, rect.left + (mark.x + mark.w / 2) * rect.width, rect.top + (mark.lane + .5) * laneHeight)
}

function zoomIssue() {
  const issues = view.shown.filter(bad)
  const index = issues.findIndex(row => row.id === lastIssue)
  const row = issues[(index + 1) % issues.length]
  if (!row) return
  const point = axis.points.find(p => p.id === row.id && p.phase !== 'wait')
  if (!point) return
  lastIssue = row.id
  if (s.active) closeDetail()
  const track = data.tracks.get(agentKey(row))
  if (track) s.trackPage = pageOf(track)
  nav.focus(point)
  jump(row.id)
  ui.axis.focus({ preventScroll: true })
  focusMarker(point)
}
function nearest(event) {
  const box = ui.axis.getBoundingClientRect()
  return hitTest(plot.points, plot.width, event.clientX - box.x, event.clientY - box.y)
}
function showTip(text, x, y) {
  ui.tip.textContent = text
  ui.tip.hidden = false
  ui.tip.style.left = Math.max(8, Math.min(x - 30, innerWidth - ui.tip.offsetWidth - 8)) + 'px'
  ui.tip.style.top = Math.max(8, Math.min(y + 14, innerHeight - ui.tip.offsetHeight - 8)) + 'px'
}
function pointTip(p, x, y) {
  ui.axis.title = ''
  const r = data.lookup.get(p.id)
  const track = r && data.tracks.get(agentKey(r))
  const name = phaseLabels(t)[p.phase]
  const title = [track?.name, name, r?.title !== name && r?.title, r && t[r.state]].filter(Boolean)
  const info = [language.precise(p.at)]
  if (p.duration > 0) {
    info.push(language.elapsed(p.duration))
    if (p.basis !== 'unknown') info.push(p.basis === 'estimated' ? t.estimatedTime : t.recordedTime)
  }
  if (!p.id) title.push(t.unknownTime)
  showTip(title.join(' · ') + '\n' + info.join(' · '), x, y)
}
ui.axis.onpointermove = e => {
  if (e.pointerType === 'touch' || nav.dragging) return
  const p = nearest(e)
  if (p) return pointTip(p, e.clientX, e.clientY)
  const x = e.clientX - ui.axis.getBoundingClientRect().x - 2
  const gap = plot.breaks.find(g => x >= g.x * (plot.width - 5) - 2 && x <= (g.x + g.w) * (plot.width - 5) + 2)
  if (gap) {
    ui.axis.title = ''
    showTip(t.gapTime + ' · ' + language.elapsed(gap.endMs - gap.startMs) + '\n' +
      language.time(gap.startMs) + ' – ' + language.time(gap.endMs), e.clientX, e.clientY)
  } else {
    ui.tip.hidden = true
    if (!ui.axis.title) ui.axis.title = t.axisHint
  }
}
ui.axis.onpointerleave = () => { ui.tip.hidden = true }
async function openPoint(p) {
  if (!p.id) return nav.range ? showRangeStats() : openReport()
  if (nav.ids && !nav.ids.has(p.id)) nav.clear()
  jump(p.id)
  await select(p.id)
  if (s.detail?.record.id === p.id && (p.phase === 'wait' || p.phase === 'approval')) {
    s.part = 'timing'
    renderDetail()
  }
}
ui.axis.onblur = () => {
  if (keyboardPoint) { keyboardPoint = null; renderChart() }
}
ui.axis.onkeydown = event => {
  if (event.key === 'Escape' && keyboardPoint) {
    event.stopPropagation()
    keyboardPoint = null
    renderChart()
    return
  }
  if (event.key === 'Enter' && keyboardPoint) {
    event.preventDefault()
    void openPoint(keyboardPoint)
    return
  }
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return
  event.preventDefault()
  event.stopPropagation()
  const points = plot.page.markers.filter(p => p.id && (!nav.ids || nav.ids.has(p.id))).sort((a, b) => a.x - b.x || a.lane - b.lane)
  if (!points.length) return
  const index = points.findIndex(p => p.id === keyboardPoint?.id && p.phase === keyboardPoint.phase)
  const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1
  const { x, w } = nav.view
  let next = index + step
  if (index < 0) {
    next = step > 0 ? points.findIndex(p => p.x + p.w >= x) : points.findLastIndex(p => p.x <= x + w)
    if (next < 0 && step > 0) next = 0
  }
  focusMarker(points[(next + points.length) % points.length])
}

function sessions(snapshot) {
  ui.sessionBar.hidden = !snapshot.sessions.length
  const signature = JSON.stringify([language.lang, ...snapshot.sessions.map(chat => [chat.id, chat.title, chat.model])])
  if (ui.sessions.dataset.signature === signature && ui.sessions.value === snapshot.session) return
  ui.sessions.replaceChildren(...snapshot.sessions.map((chat, i) => {
    const o = el('option', '', (chat.title || t.untitled + ' ' + (i + 1)) + (chat.model ? ' · ' + chat.model : ''))
    o.value = chat.id
    o.title = o.textContent
    return o
  }))
  ui.sessions.value = snapshot.session ?? ''
  ui.sessions.dataset.signature = signature
}
function wasCleared(snapshot) {
  const prior = s.sessions.find(r => r.id === s.session)
  const now = snapshot.sessions?.find(r => r.id === s.session)
  return prior && now && prior.cleared !== now.cleared
}
function sessionRef() {
  const current = s.sessions.find(r => r.id === s.session)
  return { locale: language.lang, scope: s.scope, session: s.session, epoch: s.epoch, cleared: current?.cleared }
}
function commit(snapshot, tail) {
  const changed = s.session !== snapshot.session || s.epoch !== snapshot.epoch || wasCleared(snapshot)
  if (changed) {
    nav.reset()
    lastIssue = ''
    closeReport()
    exporter.close()
    s.agent = ''; s.trackPage = 0
    s.folded.clear(); s.hidden.clear(); closeDetail()
    s.before = null
  }
  s.rows = snapshot.rows ?? []
  s.scope = snapshot.scope
  s.sessions = snapshot.sessions ?? []
  s.session = snapshot.session ?? ''
  s.epoch = snapshot.epoch ?? ''
  s.version = snapshot.version ?? ''
  s.before = snapshot.before
  s.earlier = snapshot.earlier ?? 0
  s.previous = snapshot.previous
  s.pending = null
  s.failed = false
  ui.workspace.textContent = snapshot.workspace || t.localWorkspace
  sessions(snapshot)
  notice(snapshot.limited ? t.limited : '')
  rebuild(tail)
  if (!s.rows.length) empty(t.noChats, t.startChat, true)
  if (s.active) {
    const row = data.lookup.get(s.active)
    if (!row) closeDetail()
    else if (!s.detail || s.detail.record.rev !== row.rev || s.detail.record.seq !== row.seq || row.state === 'running') void select(s.active, true)
  }
}
function schedule(failed = false) {
  clearTimeout(timer)
  if (window.orca?.plugin?.request && !s.imported && s.live) timer = setTimeout(() => void refresh(), failed ? 7000 : 2000)
}
async function refresh(force = false, initial = false) {
  if (syncLanguage() || s.imported || (s.busy && !force)) return
  request?.abort()
  const controller = request = new AbortController()
  const generation = ++refreshGeneration
  s.busy = true
  ui.refresh.disabled = true
  let failed = false
  try {
    if (!window.orca?.plugin?.request) {
      empty(t.unavailable, t.outsideOrca, true)
      return
    }
    const input = initial || !s.session ? {} : {
      scope: s.scope, session: s.session, ...(s.epoch ? { epoch: s.epoch } : {}),
      ...(!force && s.version ? { version: s.pending?.version ?? s.version } : {})
    }
    const result = await orca.plugin.request('snapshot', { ...input, locale: language.lang }, { signal: controller.signal, timeoutMs: 6000 })
    if (controller.signal.aborted || generation !== refreshGeneration) return
    if (!result.ok) {
      if (['changed', 'stale'].includes(result.code) && !initial) {
        reset(); empty(t.reloading)
        return void refresh(true, true)
      }
      if (['changed', 'stale', 'scope', 'workspace'].includes(result.code)) {
        reset()
        empty(t.unavailable, explain(result, t.readFailed), true)
        schedule(true)
        return
      }
      throw failedRequest(result)
    }
    if (wasCleared(result)) { commit(result, true); return }
    if (result.unchanged) {
      sessions(result)
      notice()
      s.failed = false
      return
    }
    if (!force && !initial && (!s.follow || s.active || s.query || s.agent || s.filter !== 'all' || nav.inspecting) && s.session === result.session && s.epoch === result.epoch) {
      const old = s.active && data.lookup.get(s.active)
      const updated = result.rows?.find(r => r.id === s.active)
      if (old && updated && (old.rev !== updated.rev || old.state === 'running')) void select(s.active, true)
      s.pending = result
      updateLatest()
      return
    }
    commit(result, force || initial || s.follow)
  } catch (error) {
    if (controller.signal.aborted || generation !== refreshGeneration) return
    failed = true; s.failed = true
    const msg = explain(error, t.readFailed)
    if (s.rows.length) notice(t.autoFailed + ' ' + msg)
    else empty(t.unavailable, msg, true)
  } finally {
    if (generation === refreshGeneration) {
      s.busy = false; ui.refresh.disabled = false; schedule(failed)
    }
  }
}
async function older() {
  if (!s.before || s.olderBusy || s.imported) return
  s.live = false; liveButton(); clearTimeout(timer); request?.abort()
  s.olderBusy = true; setListHeight()
  const page = ++s.page
  try {
    const oldHeight = ui.feed.scrollHeight, oldTop = ui.feed.scrollTop
    const result = await orca.plugin.request('snapshot', {
      ...sessionRef(), before: s.before
    }, { timeoutMs: 6000 })
    if (page !== s.page) return
    if (!result.ok || wasCleared(result)) {
      if (wasCleared(result) || ['changed', 'stale', 'scope', 'workspace'].includes(result.code)) {
        reset(); empty(t.reloading); void refresh(true, true); return
      }
      throw failedRequest(result)
    }
    const seen = new Set(s.rows.map(r => r.id))
    s.rows = [...result.rows.filter(r => !seen.has(r.id)), ...s.rows]
    s.before = result.before; s.earlier = result.earlier; s.previous = result.previous
    s.follow = false
    rebuild()
    ui.feed.scrollTop = oldTop + ui.feed.scrollHeight - oldHeight
    renderWindow()
    toast(t.historyLoaded)
  } catch (error) {
    if (page === s.page) notice(explain(error, t.historyFailed))
  } finally {
    if (page === s.page) { s.olderBusy = false; setListHeight() }
  }
}

function reveal(id) {
  const entry = view.list.find(x => x.row?.id === id || x.group?.head?.id === id)
  if (!entry) return
  const top = ui.list.offsetTop + entry.top, end = top + entry.height
  if (top < ui.feed.scrollTop) ui.feed.scrollTop = top
  else if (end > ui.feed.scrollTop + ui.feed.clientHeight) ui.feed.scrollTop = end - ui.feed.clientHeight
}

function closeDetail() {
  detailGeneration++
  detailRequest?.abort()
  s.active = null; s.detail = null
  ui.inspector.hidden = true
  document.body.classList.remove('inspecting')
  updateLatest()
  document.body.classList.remove('big')
  ui.expand.replaceChildren(icon('expand'))
  labelButton(ui.expand, t.expand)
  ui.detail.replaceChildren()
  ui.parts.replaceChildren()
  ui.warning.textContent = ''
  ui.warning.hidden = true
  ui.name.textContent = ''
  ui.name.removeAttribute('title')
  rebuildDetailButtons()
  renderWindow(); renderChart()
}
async function select(id, updating = false) {
  const row = data.lookup.get(id)
  if (!row) return
  detailRequest?.abort()
  const controller = detailRequest = new AbortController(), generation = ++detailGeneration
  s.active = id
  const track = data.tracks.get(agentKey(row))
  if (track) s.trackPage = pageOf(track)
  if (!updating && nav.view.w < 1 && !plot.points.some(p => p.id === id)) {
    const marker = axis.points.find(p => p.id === id && p.phase !== 'wait')
    if (marker) nav.reveal(marker)
  }
  ui.inspector.hidden = false
  document.body.classList.add('inspecting')
  ui.latest.hidden = true
  if (!updating) reveal(id)
  ui.kind.replaceChildren(icon(row.kind))
  detailHeading(row)
  rebuildDetailButtons()
  renderWindow(); renderChart()
  if (!updating) { s.detail = null; ui.detail.textContent = t.loadingDetails; ui.warning.hidden = true; ui.parts.replaceChildren() }
  try {
    const result = s.imported ? { ok: true, ...s.imported.details.get(id) } :
      await orca.plugin.request('detail', { ...sessionRef(), id },
        { signal: controller.signal, timeoutMs: 6000 })
    if (generation !== detailGeneration || controller.signal.aborted) return
    if (!result.ok) {
      if (['changed', 'stale', 'scope', 'workspace'].includes(result.code)) {
        reset(); empty(t.reloading); void refresh(true, true); return
      }
      throw failedRequest(result)
    }
    if (!result.record) {
      ui.detail.textContent = t.noDetails
      ui.copy.disabled = true
      return
    }
    s.detail = result
    if (!updating) {
      s.part = initialPart(row, result)
      ui.detail.scrollTo(0, 0)
    }
    renderDetail()
  } catch (error) {
    if (controller.signal.aborted || generation !== detailGeneration) return
    ui.detail.textContent = explain(error, t.detailFailed)
    ui.copy.disabled = true
  }
}
function initialPart(row, detail) {
  if (row.kind === 'user' || row.kind === 'prompt' || (row.kind === 'meta' && detail.input)) return 'input'
  if (row.kind !== 'tool' || (bad(row) && detail.output)) return 'output'
  if (detail.sourceText) return 'sourceText'
  return detail.input ? 'input' : 'output'
}
function rebuildDetailButtons() {
  const idx = view.shown.findIndex(r => r.id === s.active)
  ui.prev.disabled = idx <= 0
  ui.next.disabled = idx < 0 || idx >= view.shown.length - 1
}
function detailHeading(row) {
  const n = data.lookup.get(row.id)?.number
  ui.name.textContent = row.kind === 'turn' && n != null ? t.turnNumber(n) : row.title
  ui.name.title = ui.name.textContent
  ui.state.textContent = t[row.state] || ''
  ui.state.className = row.state
}
function renderDetail() {
  const d = s.detail
  if (!d) return
  const r = d.record
  detailHeading(r)
  const tabs = []
  if (d.sourceText) tabs.push(['sourceText', t.source])
  if (d.input || r.kind === 'tool' || r.kind === 'user' || r.kind === 'prompt') tabs.push(['input', r.kind === 'tool' ? t.arguments : t.input])
  if (d.output || r.kind === 'assistant' || r.kind === 'tool' || r.kind === 'diff' || r.kind === 'turn') tabs.push(['output', r.kind === 'assistant' ? t.message : t.result])
  tabs.push(['timing', t.details])
  if (!tabs.some(([id]) => id === s.part)) s.part = tabs[0][0]
  ui.parts.replaceChildren(...tabs.map(([id, name]) => {
    const b = el('button', '', name)
    b.setAttribute('aria-pressed', String(id === s.part))
    b.onclick = () => { s.part = id; renderDetail(); ui.detail.scrollTo(0, 0) }
    return b
  }))
  const warnings = []
  if (d[s.part]?.includes(MASK)) warnings.push(t.masked)
  if (d.unavailable) warnings.push(t.compressed)
  if (r.truncated) warnings.push(t.truncated)
  if (d.clipped) warnings.push(t.clipped)
  ui.warning.hidden = !warnings.length
  ui.warning.textContent = warnings.join(' ')
  ui.copy.disabled = s.part === 'timing' || !d[s.part]
  ui.wrap.hidden = s.part === 'timing'
  ui.wrap.setAttribute('aria-pressed', String(s.wrap))
  if (s.part === 'timing') {
    const facts = [
      [t.recordedAt, language.when(r.at)], [t.duration, language.elapsed(r.duration)], [t.status, t[r.state] || t.notRecorded],
      [t.sequence, r.seq ?? t.notRecorded]
    ]
    if (r.firstUpdate != null) facts.push([t.firstUpdate, language.precise(r.firstUpdate)])
    if (r.lastUpdate != null) facts.push([t.lastUpdate, language.precise(r.lastUpdate)])
    for (const p of axis.points) {
      if (p.id !== r.id || !p.duration || (p.basis !== 'estimated' && p.phase !== 'output')) continue
      const basis = p.basis === 'estimated' ? t.estimatedTime : t.recordedTime
      facts.push([phaseLabels(t)[p.phase] + ' · ' + basis, language.elapsed(p.duration)])
    }
    if (r.step != null) facts.push([t.step, r.step])
    if (r.request != null) facts.push([t.request, r.request])
    if (r.rev != null) facts.push([t.revision, r.rev])
    if (r.exitCode != null) facts.push([t.exitCode, r.exitCode])
    if (r.bytes != null) facts.push([t.bytes, t.byteCount(r.bytes, language.number(r.bytes))])
    if (r.call) facts.push([t.callId, r.call])
    const track = data.tracks.get(agentKey(r))
    if (track) facts.push([t.agentTrack, trackDescription(track)])
    if (r.background) facts.push([t.relation, t.background])
    else if (r.child) facts.push([t.relation, track ? t.agent : t.child])
    if (r.parentAgent && !data.tracks.has(track?.parent)) facts.push([t.parentAgent, r.parentAgent])
    if (r.attempt) facts.push([t.runNumber, r.attempt])
    if (r.parent) facts.push([t.parentId, r.parent])
    if (r.agent) facts.push([t.agentId, r.agent])
    const ctx = language.contextLabel(r.context)
    if (ctx) facts.push([t.usage, ctx])
    if (r.usage) {
      if (r.kind === 'turn') facts.push([t.tokenAnalysis, t.responseSample])
      facts.push(...usageFacts(r.usage, language))
    }
    const list = el('dl')
    for (const [k, value] of facts) list.append(el('dt', '', k), el('dd', '', value))
    ui.detail.replaceChildren(list)
  } else {
    const pre = el('pre', [s.wrap ? '' : 'nowrap', s.part === 'output' && r.kind === 'assistant' ? 'prose' : ''].filter(Boolean).join(' '),
      d[s.part] || (s.part === 'output' && r.state === 'running' ? t.waitingResult : t.missingPart))
    ui.detail.replaceChildren(pre)
  }
}
function move(delta) {
  const idx = view.shown.findIndex(r => r.id === s.active)
  const r = view.shown[idx + delta]
  if (r) { jump(r.id); void select(r.id) }
}

function reset() {
  nav.reset()
  lastIssue = ''
  closeReport()
  exporter.close()
  s.agent = ''; s.trackPage = 0
  request?.abort(); detailRequest?.abort()
  refreshGeneration++; s.page++; clearTimeout(timer); clearTimeout(toastTimer)
  ui.toast.hidden = true
  s.rows = []; s.sessions = []; s.session = ''; s.scope = ''; s.epoch = ''; s.version = ''
  s.before = null; s.earlier = 0; s.previous = null; s.pending = null; s.busy = false; s.olderBusy = false
  s.follow = true; s.folded.clear(); s.hidden.clear()
  closeDetail()
  notice()
  s.query = ''; s.filter = 'all'
  ui.query.value = ''; ui.searchbar.hidden = true
  for (const b of ui.toolbar.querySelectorAll('[data-filter]')) b.setAttribute('aria-pressed', String(b.dataset.filter === 'all'))
  rebuild()
  ui.sessionBar.hidden = true
  ui.workspace.textContent = t.localSessions
  ui.sessions.replaceChildren()
  delete ui.sessions.dataset.signature
  ui.tip.hidden = true
  ui.refresh.disabled = false
  ui.labels.querySelectorAll('button').forEach(button => button.remove())
  ui.trackPager.hidden = true
  plot = { points: [], width: 0 }
}
ui.older.onclick = () => void older()
ui.live.onclick = () => {
  if (s.imported) return
  s.live = !s.live; liveButton()
  if (s.live) { nav.clear(true); s.follow = true; void refresh(true) }
  else { request?.abort(); clearTimeout(timer) }
}
ui.refresh.onclick = () => {
  if (s.imported) { rebuild(true); return }
  s.page++; s.olderBusy = false
  s.follow = true
  void refresh(true)
}
ui.sessions.onchange = () => {
  const id = ui.sessions.value, scope = s.scope
  reset()
  s.session = id; s.scope = scope
  s.live = true; liveButton(); empty(t.switching); void refresh(true)
}
ui.latest.onclick = () => {
  nav.reset()
  s.follow = true
  if (s.active) closeDetail()
  if (s.pending) commit(s.pending, true)
  else rebuild(true)
  if (!s.imported && !s.live) { s.live = true; liveButton(); void refresh(true) }
}
ui.feed.addEventListener('scroll', () => {
  if (frame) return
  frame = requestAnimationFrame(() => {
    frame = 0
    s.follow = !nav.inspecting && !s.query && !s.agent && s.filter === 'all' && ui.feed.scrollHeight - ui.feed.scrollTop - ui.feed.clientHeight < 45
    updateLatest()
    renderWindow()
  })
}, { passive: true })
for (const b of ui.toolbar.querySelectorAll('[data-filter]')) {
  b.onclick = () => {
    s.filter = b.dataset.filter
    for (const n of ui.toolbar.querySelectorAll('[data-filter]')) n.setAttribute('aria-pressed', String(n === b))
    s.follow = false
    rebuild()
    ui.feed.scrollTop = 0
  }
}
ui.find.onclick = () => {
  if (!ui.searchbar.hidden) { ui.clear.click(); return }
  ui.searchbar.hidden = false
  ui.query.focus()
}
ui.query.oninput = () => { s.query = ui.query.value; s.follow = false; rebuild(); ui.feed.scrollTop = 0 }
ui.clear.onclick = () => { s.query = ''; ui.query.value = ''; ui.searchbar.hidden = true; rebuild(); ui.find.focus() }
ui.fold.onclick = () => {
  const keys = data.groups.map(g => g.key), close = !keys.every(k => s.folded.has(k))
  if (view.searching) { toast(t.clearTurns); return }
  s.folded = close ? new Set(keys) : new Set()
  rebuild()
}
ui.close.onclick = closeDetail
ui.expand.onclick = () => {
  const big = document.body.classList.toggle('big')
  ui.expand.replaceChildren(icon(big ? 'shrink' : 'expand'))
  labelButton(ui.expand, big ? t.shrink : t.expand)
}
ui.prev.onclick = () => move(-1)
ui.next.onclick = () => move(1)
ui.wrap.onclick = () => { s.wrap = !s.wrap; renderDetail() }
ui.copy.onclick = async () => {
  const text = ui.detail.querySelector('pre')?.textContent
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
    toast(t.copied)
  } catch {
    // The isolated frame may have clipboard disabled by the host.
    const pre = ui.detail.querySelector('pre')
    if (!pre) return
    const selection = getSelection(), range = document.createRange()
    range.selectNodeContents(pre); selection.removeAllRanges(); selection.addRange(range)
    toast(t.manualCopy)
  }
}
function importedHeader() {
  const { requests, omitted } = s.imported
  ui.workspace.textContent = t.offline
  notice([t.preview, t.requests(requests), omitted && t.omitted(omitted)].filter(Boolean).join(' · '), true)
}
ui.import.onclick = ui.choose.onclick = () => ui.file.click()
ui.file.onchange = async () => {
  const file = ui.file.files[0]
  ui.file.value = ''
  if (!file) return
  if (file.size > MAX_BYTES) { toast(t.tooLarge); return }
  try {
    const source = await file.text()
    const imported = parseDSH(source, t)
    reset()
    s.imported = { ...imported, source }
    s.rows = imported.rows
    s.live = false
    liveButton()
    ui.live.hidden = true
    ui.importBar.hidden = false
    ui.fileLabel.textContent = imported.title || redact(file.name)
    ui.fileLabel.title = redact(file.name)
    importedHeader()
    rebuild(true)
  } catch (error) { toast(error instanceof ImportError ? error.message : t.importFailed) }
}
ui.local.onclick = () => {
  s.imported = null
  reset()
  s.live = true; liveButton()
  ui.live.hidden = false; ui.importBar.hidden = true
  empty(t.reading)
  void refresh(true, true)
}
document.addEventListener('keydown', event => {
  if (ui.report.open || ui.exportDialog.open) return
  const input = /INPUT|TEXTAREA|SELECT/.test(event.target.tagName)
  if (event.key === 'Escape') {
    if (!ui.inspector.hidden) { closeDetail(); ui.feed.focus() }
    else if (!ui.searchbar.hidden) ui.clear.click()
    else if (nav.range || nav.dragging) nav.clear()
    else if (s.agent) chooseAgent('', s.trackPage)
    return
  }
  if (input || event.metaKey || event.ctrlKey || event.altKey) return
  if (event.key === '/') { event.preventDefault(); ui.searchbar.hidden = false; ui.query.focus() }
  if (s.active && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
    event.preventDefault(); move(event.key === 'ArrowDown' ? 1 : -1)
  }
})
// Orca sends its locale with the initial theme, sometimes after this module runs.
function syncLanguage() {
  const tag = hostLanguage()
  if (tag === hostTag) return false
  hostTag = tag
  const next = presentation(tag)
  if (next.lang === language.lang) return false
  language = next
  t = next.t
  closeReport()
  exporter.close()
  translateDocument(document, language)
  liveButton()
  labelButton(ui.expand, document.body.classList.contains('big') ? t.shrink : t.expand)
  ui.tip.hidden = true
  ui.toast.hidden = true
  if (s.imported) {
    const { source } = s.imported
    s.imported = { ...parseDSH(source, t), source }
    s.rows = s.imported.rows
    importedHeader()
    rebuild()
    if (s.active) {
      s.detail = s.imported.details.get(s.active)
      renderDetail()
    }
  } else {
    // Invalidate in-flight responses and cached labels, retaining the selected chat.
    const { session, scope } = s
    reset()
    s.session = session
    s.scope = scope
    empty(t.reading)
    void refresh(true)
  }
  return true
}
window.orca?.on?.('theme', syncLanguage)
window.addEventListener('languagechange', syncLanguage)
window.addEventListener('focus', syncLanguage)
document.addEventListener('visibilitychange', syncLanguage)
const resize = new ResizeObserver(() => {
  if (s.active && !document.body.classList.contains('big')) reveal(s.active)
  renderWindow()
  renderChart()
})
resize.observe(ui.feed); resize.observe(ui.plot)
new MutationObserver(renderChart).observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style'] })
if (window.orca?.on) orca.on('workspace.changed', ({ context }) => {
  const id = context?.workspaceId
  if (id && id === workspaceSeen) return
  workspaceSeen = id
  if (s.imported) return
  reset(); empty(t.reading)
  void refresh(true, true)
})
window.addEventListener('pagehide', () => { nav.cancel(); closeReport(); exporter.close(); request?.abort(); detailRequest?.abort(); clearTimeout(timer); resize.disconnect() })
liveButton()
void refresh(true, true)
