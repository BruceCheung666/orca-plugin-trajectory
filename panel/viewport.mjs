// @ts-check
// The viewport is a fraction of the loaded axis. A selection retains wall-clock
// boundaries (or event offsets) even when the display collapses a long gap.

/** @typedef {ReturnType<typeof import('./model.mjs').chart>} Axis */
/** @typedef {import('./model.mjs').Point} Point */
/** @typedef {{ x: number, w: number }} Window */
/** @typedef {{ start: number, end: number }} Selection */

export const fullView = Object.freeze({ x: 0, w: 1 })

/** @param {number} x @returns A fraction inside the loaded axis. */
export const clamp = x => Math.max(0, Math.min(1, x))

/** @param {Axis} axis @returns Smallest useful view, in fractions of the axis. */
export const minimumWidth = axis => Math.min(1, (axis.timed ? 20 : 4) / axis.span)

/** @param {number} x @param {number} w @returns {Window} */
export function pan(x, w) {
  if (w >= 1 - 4 * Number.EPSILON) return fullView
  return { x: Math.max(0, Math.min(1 - w, x)), w }
}

/** @param {Axis} axis @param {Window} view @param {number} scale Width multiplier.
 * @param {number} anchor Cursor position inside the viewport, between 0 and 1.
 * @returns A bounded zoom with the same time under the cursor where possible.
 */
export function zoom(axis, view, scale, anchor) {
  const w = Math.max(minimumWidth(axis), Math.min(1, view.w * scale))
  return pan(view.x + (view.w - w) * clamp(anchor), w)
}

/** @param {Axis} axis @param {number} a @param {number} b Absolute fractions, in drag order.
 * @returns {Selection} Inclusive clock boundaries or a slice of whole records. */
export function rangeAt(axis, a, b) {
  const left = clamp(Math.min(a, b)), right = clamp(Math.max(a, b))
  const start = axis.valueAt(left), end = axis.valueAt(right, true)
  if (!axis.timed) {
    const first = Math.min(axis.span - 1, Math.floor(start))
    return { start: first, end: Math.max(first + 1, Math.ceil(end)) }
  }
  // Rounding a short selection must not accidentally include a collapsed gap.
  const from = Math.min(axis.end - 1, Math.round(start))
  return { start: from, end: Math.max(from + 1, Math.round(end)) }
}

/** @param {Axis} axis @param {Selection} range @returns Position on the current scale. */
export function projectRange(axis, range) {
  const x = axis.position(range.start)
  return { x, w: Math.max(0, axis.position(range.end) - x) }
}

/** @param {Axis} axis @param {Window} target @returns The closest permitted view around the target. */
export function fit(axis, target) {
  const width = Math.max(minimumWidth(axis), target.w)
  return pan(target.x + (target.w - width) / 2, width)
}

/** @param {Axis} previous @param {Axis} axis @param {Window} view @param {Selection | null} range
 * @returns Focus on the same timestamps after paging, refreshing or folding. Unrelated axes start fresh.
 */
export function reframe(previous, axis, view, range) {
  const reset = { view: fullView, range: null }
  if (previous.timed !== axis.timed || !axis.points.length) return reset
  if (!axis.timed) {
    if (!previous.points.length) return reset
    const offset = axis.points.findIndex(p => p.id === previous.points[0].id)
    if (offset < 0 || previous.points.some((p, i) => axis.points[i + offset]?.id !== p.id)) return reset
    return {
      view: view.w === 1 ? fullView : fit(axis, { x: (offset + view.x * previous.span) / axis.span,
        w: view.w * previous.span / axis.span }),
      range: range && { start: range.start + offset, end: range.end + offset }
    }
  }
  if (range) {
    const start = Math.max(axis.start, range.start), end = Math.min(axis.end, range.end)
    range = end > start ? { start, end } : null
  }
  if (view.w === 1) return { view, range }
  const start = previous.valueAt(view.x), end = previous.valueAt(view.x + view.w, true)
  if (start > axis.end || end < axis.start) return { view: fullView, range }
  const target = projectRange(axis, { start, end })
  // A viewport wholly inside an idle period has no width when it is folded.
  if (!target.w) return { view: pan(target.x - view.w / 2, view.w), range }
  return { view: fit(axis, target), range }
}

/** @param {Axis} axis @param {Selection} selection
 * @returns IDs with any plotted activity in the selection, including a wait before a reply.
 */
export function selectedIds(axis, selection) {
  /** @type {Set<string>} */
  const ids = new Set()
  for (const [i, p] of axis.points.entries()) {
    if (!p.id) continue
    if (!axis.timed) {
      if (i >= selection.start && i < selection.end) ids.add(p.id)
    } else if (p.at != null && p.at <= selection.end && p.at + (p.duration ?? 0) >= selection.start) {
      ids.add(p.id)
    }
  }
  return ids
}

/** @param {Window} view @param {Window} mark @returns A view that shows the marker without zooming out. */
export function revealMarker(view, mark) {
  if (mark.x + mark.w >= view.x && mark.x <= view.x + view.w) return view
  const padding = view.w * .08
  return pan(mark.x < view.x ? mark.x + mark.w - view.w + padding : mark.x - padding, view.w)
}

/** @template {Window} T @param {T[]} items @param {Window} view
 * @returns Visible marks, clipped to the viewport. Durations and IDs retain their source values.
 */
export function visibleMarks(items, view) {
  if (view.w === 1) return items
  const result = []
  for (const item of items) {
    if (item.x + item.w < view.x || item.x > view.x + view.w) continue
    const x = clamp((item.x - view.x) / view.w)
    const right = clamp((item.x + item.w - view.x) / view.w)
    result.push({ ...item, x, w: Math.max(0, right - x) })
  }
  return result
}
