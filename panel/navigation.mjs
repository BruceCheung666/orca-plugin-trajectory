// @ts-check
import { clamp, fit, fullView, minimumWidth, pan, projectRange, rangeAt, reframe,
  revealMarker, selectedIds, zoom } from './viewport.mjs'

/** @typedef {import('./viewport.mjs').Axis} Axis */
/** @typedef {import('./viewport.mjs').Window} Window */
/** @typedef {import('./viewport.mjs').Selection} Selection */
/** @typedef {ReturnType<typeof import('./i18n.mjs').presentation>} Language */
/** @typedef {{axis:HTMLCanvasElement, minimap:HTMLCanvasElement, brush:HTMLElement,
 *   mapWindow:HTMLElement, mapRange:HTMLElement, zoomOut:HTMLButtonElement, zoomIn:HTMLButtonElement,
 *   fitAll:HTMLButtonElement, zoomValue:HTMLElement, selection:HTMLElement, selectionSummary:HTMLElement,
 *   zoomRange:HTMLButtonElement, clearRange:HTMLButtonElement, rangeStats:HTMLButtonElement, tip:HTMLElement}} Controls */
/** @typedef {{kind:'pan'|'select'|'map', target:HTMLCanvasElement, pointer:number, origin:number, clientX:number,
 *   view:Window, anchor:number, moved:boolean}} Gesture */

/** @param {HTMLElement} element @param {Window} target */
function place(element, target) {
  element.style.left = 'min(' + target.x * 100 + '%, calc(100% - 3px))'
  element.style.width = target.w * 100 + '%'
}

/** @param {HTMLCanvasElement} target @param {number} clientX @param {boolean} map */
function fraction(target, clientX, map) {
  const box = target.getBoundingClientRect()
  if (map) return clamp((clientX - box.left) / Math.max(1, box.width))
  return clamp((clientX - box.left - 2) / Math.max(1, box.width - 5))
}

/** @param {Axis} axis @param {Selection} range @param {Language} language */
export function rangeLabel(axis, range, language) {
  if (!axis.timed) return '#' + (range.start + 1) + ' – #' + range.end
  const { precise, when } = language
  const fmt = range.end - range.start >= 86400000 ? when : precise
  return fmt(range.start) + ' – ' + fmt(range.end)
}

/** The viewport changes only the chart. Commit the row filter on release, not on every pointer move.
 * @param {Controls} ui @param {Axis} axis @param {Language} language
 * @param {{redraw:()=>void, filter:()=>void, open:(event:PointerEvent)=>void,
 *   snap:(event:PointerEvent,position:number)=>number, tip:(text:string,x:number,y:number)=>void}} actions
 */
export function navigation(ui, axis, language, actions) {
  /** @type {Window} */
  let view = fullView
  /** @type {Selection | null} */
  let selection = null
  /** @type {Selection | null} */
  let draft = null
  /** @type {Set<string> | null} */
  let ids = null
  /** @type {Gesture | null} */
  let gesture = null
  /** @type {{anchor:number, cursor:number} | null} */
  let keys = null
  let animation = 0

  /** @param {Selection | null} range */
  function setRange(range) {
    selection = range
    ids = range && selectedIds(axis, range)
  }

  function paintBrush() {
    const range = draft || selection
    ui.mapRange.hidden = ui.brush.hidden = !range
    if (!range) return
    const mark = projectRange(axis, range)
    place(ui.mapRange, mark)
    ui.brush.hidden = mark.x + mark.w < view.x || mark.x > view.x + view.w
    if (ui.brush.hidden) return
    const left = clamp((mark.x - view.x) / view.w)
    const right = clamp((mark.x + mark.w - view.x) / view.w)
    const width = Math.max(0, ui.axis.clientWidth - 5)
    ui.brush.style.left = 2 + left * width + 'px'
    ui.brush.style.width = (right - left) * width + 'px'
  }

  /** @param {Language} current @param {number} count */
  function render(current, count) {
    language = current
    const { t, elapsed, number, compact } = language
    const level = 1 / view.w
    const shown = level >= 1000 ? compact(level) : number(Number(level.toPrecision(3)))
    ui.zoomValue.textContent = shown + '×'
    ui.zoomValue.title = number(level) + '× · ' + t.axisHint
    ui.axis.title = gesture ? '' : t.axisHint
    ui.zoomOut.disabled = view.w === 1
    ui.zoomIn.disabled = view.w <= minimumWidth(axis)
    ui.fitAll.disabled = view.w === 1 && !selection
    ui.minimap.title = t.mapHint
    ui.minimap.setAttribute('aria-valuenow', String(view.w === 1 ? 0 : Math.round(view.x * 100 / (1 - view.w))))
    ui.minimap.setAttribute('aria-valuetext', rangeLabel(axis, rangeAt(axis, view.x, view.x + view.w), language))
    place(ui.mapWindow, view)
    paintBrush()
    ui.selection.hidden = !selection
    if (selection) {
      const span = axis.timed ? elapsed(selection.end - selection.start) : rangeLabel(axis, selection, language)
      ui.selectionSummary.textContent = span + ' · ' + t.entries(count)
      ui.selectionSummary.title = rangeLabel(axis, selection, language)
      ui.rangeStats.hidden = !axis.timed
      ui.zoomRange.disabled = !projectRange(axis, selection).w
    } else {
      ui.selectionSummary.textContent = ''
      ui.selectionSummary.removeAttribute('title')
    }
  }

  function endGesture() {
    const current = gesture
    gesture = null
    draft = null
    ui.axis.classList.remove('panning')
    ui.tip.hidden = true
    cancelAnimationFrame(animation)
    animation = 0
    if (current?.target.hasPointerCapture(current.pointer)) current.target.releasePointerCapture(current.pointer)
  }

  function cancel() {
    keys = null
    if (!gesture) return
    view = gesture.view
    endGesture()
    actions.redraw()
  }

  /** @param {Window} next */
  function move(next) {
    view = next
    keys = null
    actions.redraw()
  }

  /** @param {boolean} [fitAll] */
  function clear(fitAll = false) {
    cancel()
    if (fitAll) view = fullView
    if (selection) {
      setRange(null)
      actions.filter()
    } else actions.redraw()
  }

  /** @param {WheelEvent} event */
  function wheel(event) {
    event.preventDefault()
    if (gesture || !axis.points.length) return
    const unit = [1, 16, ui.axis.clientWidth][event.deltaMode] || 1
    const horizontal = Math.abs(event.deltaX) > Math.abs(event.deltaY)
    if (horizontal || event.shiftKey) {
      const pixels = (horizontal ? event.deltaX : event.deltaY) * unit
      move(pan(view.x + pixels / Math.max(1, ui.axis.clientWidth) * view.w, view.w))
      return
    }
    const scale = Math.exp(event.deltaY * unit * (event.ctrlKey ? .01 : .0015))
    move(zoom(axis, view, scale, fraction(ui.axis, event.clientX, false)))
  }

  /** @param {PointerEvent} event */
  function selectionPoint(event) {
    const position = fraction(ui.axis, event.clientX, false)
    return axis.timed && !event.altKey ? actions.snap(event, position) : position
  }

  /** @param {PointerEvent} event */
  function down(event) {
    if (gesture || !axis.points.length) return
    const map = event.currentTarget === ui.minimap
    const right = event.button === 2 || (event.ctrlKey && event.button === 0)
    if (event.button !== 0 && !right || map && right) return
    const target = map ? ui.minimap : ui.axis
    /** @type {Gesture['kind']} */
    let kind = 'select'
    if (map) kind = 'map'
    else if (right) kind = 'pan'
    const f = kind === 'select' ? selectionPoint(event) : fraction(target, event.clientX, map)
    gesture = { kind, target, pointer: event.pointerId, origin: event.clientX, clientX: event.clientX,
      view, anchor: view.x + f * view.w, moved: false }
    keys = null
    ui.tip.hidden = true
    ui.axis.title = ''
    target.focus({ preventScroll: true })
    target.setPointerCapture(event.pointerId)
    if (right && view.w < 1) ui.axis.classList.add('panning')
    if (map) {
      const frame = ui.mapWindow.getBoundingClientRect()
      if (view.w === 1 || event.clientX < frame.left || event.clientX > frame.right) {
        const w = view.w === 1 ? zoom(axis, view, .5, f).w : view.w
        view = pan(f - w / 2, w)
        actions.redraw()
      }
      gesture.anchor = view.x
    }
  }

  /** @param {Gesture} drag @param {PointerEvent} [event] */
  function brush(drag, event) {
    const f = event ? selectionPoint(event) : fraction(ui.axis, drag.clientX, false)
    draft = rangeAt(axis, drag.anchor, view.x + f * view.w)
    paintBrush()
    const box = ui.axis.getBoundingClientRect()
    let text = rangeLabel(axis, draft, language)
    if (axis.timed) text += ' · ' + language.elapsed(draft.end - draft.start)
    actions.tip(text, box.left + f * box.width, box.bottom - 8)
  }

  // Auto-pan beyond the plot while preserving the original anchor in the loaded domain.
  function slide() {
    animation = 0
    const drag = gesture
    if (!drag || drag.kind !== 'select' || !drag.moved || view.w === 1) return
    const rect = ui.axis.getBoundingClientRect()
    const outside = drag.clientX - Math.max(rect.left, Math.min(rect.right, drag.clientX))
    if (!outside) return
    const next = pan(view.x + view.w * Math.max(-.06, Math.min(.06, outside / 900)), view.w)
    if (next.x === view.x) return
    move(next)
    brush(drag)
    animation = requestAnimationFrame(slide)
  }

  /** @param {PointerEvent} event */
  function dragTo(event) {
    const drag = gesture
    if (!drag || drag.pointer !== event.pointerId) return
    drag.clientX = event.clientX
    const dx = drag.clientX - drag.origin
    if (!drag.moved && Math.abs(dx) < 3) return
    drag.moved = true
    const delta = dx / Math.max(1, drag.target.clientWidth - (drag.kind === 'map' ? 0 : 5))
    if (drag.kind === 'map') move(pan(drag.anchor + delta, view.w))
    else if (drag.kind === 'pan') move(pan(drag.view.x - delta * drag.view.w, view.w))
    else {
      brush(drag, event)
      if (!animation) animation = requestAnimationFrame(slide)
    }
  }

  /** @param {PointerEvent} event */
  function up(event) {
    const drag = gesture
    if (!drag || drag.pointer !== event.pointerId) return
    dragTo(event)
    const chosen = draft
    endGesture()
    if (chosen) {
      setRange(chosen)
      actions.filter()
    } else if (!drag.moved && drag.kind === 'pan') clear()
    else if (!drag.moved && drag.kind === 'select') actions.open(event)
  }

  /** @param {KeyboardEvent} event */
  function key(event) {
    if (event.altKey || event.metaKey || event.ctrlKey) return
    const dir = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1
    if (event.key === 'Escape' && (gesture || selection)) {
      if (gesture) cancel()
      else clear()
    } else if (gesture) return
    else if (event.key === '+' || event.key === '=') move(zoom(axis, view, .5, .5))
    else if (event.key === '-') move(zoom(axis, view, 2, .5))
    else if (event.key === '0') clear(true)
    else if (event.key.startsWith('Arrow') && event.shiftKey) {
      const target = selection && projectRange(axis, selection)
      if (!keys) {
        const middle = view.x + view.w / 2
        const center = axis.timed ? middle : Math.round(middle * axis.span) / axis.span
        keys = { anchor: target?.x ?? center, cursor: target ? target.x + target.w : center }
      }
      const step = axis.timed ? Math.max(1 / axis.span, view.w / 20) : 1 / axis.span
      keys.cursor = clamp(keys.cursor + dir * step)
      view = revealMarker(view, { x: keys.cursor, w: 0 })
      setRange(rangeAt(axis, keys.anchor, keys.cursor))
      actions.filter()
    } else if (event.currentTarget !== ui.minimap) return
    else if (event.key.startsWith('Arrow')) move(pan(view.x + dir * view.w / 4, view.w))
    else if (event.key === 'Home' || event.key === 'End') move(pan(event.key === 'Home' ? 0 : 1, view.w))
    else return
    event.preventDefault()
    event.stopImmediatePropagation()
  }

  for (const element of [ui.axis, ui.minimap]) {
    element.addEventListener('pointerdown', down)
    element.addEventListener('pointermove', dragTo)
    element.addEventListener('pointerup', up)
    element.addEventListener('pointercancel', cancel)
    element.addEventListener('lostpointercapture', cancel)
    element.addEventListener('contextmenu', e => e.preventDefault())
    element.addEventListener('keydown', key)
  }
  window.addEventListener('blur', cancel)
  ui.axis.addEventListener('wheel', wheel, { passive: false })
  ui.zoomOut.onclick = () => move(zoom(axis, view, 2, .5))
  ui.zoomIn.onclick = () => move(zoom(axis, view, .5, .5))
  ui.fitAll.onclick = () => clear(true)
  ui.clearRange.onclick = () => { clear(); ui.axis.focus({ preventScroll: true }) }
  ui.zoomRange.onclick = () => {
    if (selection) move(fit(axis, projectRange(axis, selection)))
  }

  return {
    render, clear, cancel,
    get view() { return view },
    get range() { return selection },
    get ids() { return ids },
    get dragging() { return Boolean(gesture) },
    get inspecting() { return Boolean(gesture || selection || view.w < 1) },
    reset() {
      endGesture()
      view = fullView
      keys = null
      setRange(null)
      ui.selection.hidden = true
      ui.selectionSummary.textContent = ''
      ui.selectionSummary.removeAttribute('title')
      ui.minimap.removeAttribute('aria-valuetext')
      ui.mapRange.hidden = ui.brush.hidden = true
    },
    /** @param {Axis} next */
    update(next) {
      cancel()
      const state = reframe(axis, next, view, selection)
      axis = next
      view = state.view
      setRange(state.range)
    },
    /** @param {Window} point */
    reveal(point) {
      keys = null
      view = revealMarker(view, point)
    },
    /** @param {Window} point */
    focus(point) {
      keys = null
      const width = Math.max(point.w * 1.25, Math.min(.25, 1000 / axis.span))
      view = fit(axis, { x: point.x + (point.w - width) / 2, w: width })
    }
  }
}
