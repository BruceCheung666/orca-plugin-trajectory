// @ts-check
import { phases } from './model.mjs'

/** @typedef {import('./model.mjs').Point} Point */
/** @typedef {ReturnType<typeof import('./model.mjs').chart>} Axis */
/** @typedef {ReturnType<typeof import('./model.mjs').chartPage>} Page */

export const laneHeight = 18

/** @param {HTMLCanvasElement} canvas @param {number} height */
function painter(canvas, height) {
  const width = canvas.clientWidth
  const ctx = canvas.getContext('2d')
  if (!ctx || !width || !height) return null
  const scale = devicePixelRatio || 1
  canvas.width = Math.round(width * scale)
  canvas.height = Math.round(height * scale)
  ctx.scale(scale, scale)
  const style = getComputedStyle(document.documentElement)
  /** @param {string} name */
  const color = name => style.getPropertyValue('--' + name)
  const colors = new Map([...phases, 'bad', 'live', 'agent0', 'agent1', 'agent2', 'agent3']
    .map(name => [name, color(name)]))
  return { ctx, width, color, colors }
}

/** Draw all loaded tracks by phase, independent of the current filter or agent page.
 * @param {HTMLCanvasElement} canvas @param {Axis} axis */
export function drawMinimap(canvas, axis) {
  const height = canvas.clientHeight
  const paint = painter(canvas, height)
  if (!paint) return
  const { ctx, width, colors, color } = paint
  const step = (height - 4) / phases.length
  for (const p of axis.points) {
    const y = 2 + Math.floor(phases.indexOf(p.phase) * step)
    ctx.fillStyle = colors.get(p.color) ?? color('sub')
    ctx.globalAlpha = p.id ? .85 : .35
    ctx.fillRect(p.x * (width - 1), y, Math.max(1, p.w * (width - 1)), Math.max(1, Math.floor(step - 1)))
  }
}

/** @param {Point} p @param {number} width */
function box(p, width) {
  const x = Math.min(2 + p.x * (width - 5), width - 3)
  const y = p.lane * laneHeight + (p.band ? (p.band === 1 ? 3 : 10) : p.run ? 6 : 5)
  return { x, y, w: Math.max(2, Math.min(p.w * (width - 5), width - x)), h: p.band ? 5 : p.run ? 6 : 8 }
}

/** Paint a shared wall clock, including visible breaks wherever gaps were folded.
 * @param {HTMLCanvasElement} canvas @param {Pick<Axis,'folded'|'breaks'>} axis @param {Page} page
 * @param {string | null} active @param {Point | null} focused
 */
export function drawPlot(canvas, axis, page, active, focused) {
  const height = (phases.length + page.visible.length) * laneHeight
  if (canvas.style.height !== height + 'px') canvas.style.height = height + 'px'
  const paint = painter(canvas, height)
  if (!paint) return
  const { ctx, width, colors, color } = paint
  ctx.strokeStyle = color('rule')
  for (let n = 0; n <= 4; n++) {
    const x = Math.round(2 + (width - 4) * n / 4) + .5
    ctx.beginPath()
    ctx.moveTo(x, 0)
    ctx.lineTo(x, height)
    ctx.stroke()
  }
  ctx.fillStyle = color('other')
  ctx.strokeStyle = color('sub')
  let previous = -Infinity
  for (const gap of axis.breaks) {
    const x = Math.round(2 + (width - 5) * gap.x) + .5
    if (axis.folded) {
      if (x - previous < 3) continue
      previous = x
      ctx.globalAlpha = .7
      ctx.setLineDash([2, 3])
      ctx.beginPath()
      ctx.moveTo(x, 0)
      ctx.lineTo(x, height)
      ctx.stroke()
    } else {
      ctx.globalAlpha = .1
      ctx.fillRect(x, 0, gap.w * (width - 5), height)
    }
  }
  ctx.setLineDash([])
  ctx.strokeStyle = color('fg')
  for (const p of page.markers) {
    const { x, y, w, h } = box(p, width)
    ctx.fillStyle = colors.get(p.color) ?? color('sub')
    ctx.globalAlpha = p.id === active ? 1 : p.run || !p.id ? .4 : p.basis === 'estimated' ? .72 : .9
    ctx.beginPath()
    ctx.roundRect(x, y, w, h, Math.min(2, w / 2))
    ctx.fill()
    if (p.id === active) {
      ctx.globalAlpha = 1
      ctx.stroke()
    }
  }
  ctx.globalAlpha = 1
  if (focused) {
    const { x, y, w, h } = box(focused, width)
    ctx.strokeRect(x - 1, y - 1, w + 2, h + 2)
  }
}

/** A blank part of a lane must not jump to an unrelated event.
 * @param {Point[]} points @param {number} width @param {number} x @param {number} y
 * @returns The closest visible mark in this lane, with shorter calls ahead of full runs.
 */
export function hitTest(points, width, x, y) {
  const lane = Math.floor(y / laneHeight)
  let best, distance = Infinity
  for (const p of points) {
    if (p.lane !== lane) continue
    const rect = box(p, width)
    const dx = Math.max(0, rect.x - x, x - rect.x - rect.w)
    if (dx > 3) continue
    const d = dx + Math.max(0, rect.y - y, y - rect.y - rect.h)
    if (!best || d < distance || (d === distance && (Boolean(p.id) > Boolean(best.id) ||
      (Boolean(p.id) === Boolean(best.id) && p.w < best.w)))) {
      best = p
      distance = d
    }
  }
  return best
}

/** Allow a whole bar to be selected even when its ends lie between screen pixels.
 * @param {Point | undefined} point Marker under the pointer in the current view.
 * @param {number} width Plot width in CSS pixels.
 * @param {number} fraction Cursor position on the visible scale.
 * @returns The closest edge within two pixels, preserving free selection on dense tracks.
 */
export function snapEdge(point, width, fraction) {
  const span = width - 5
  if (!point?.id || point.w * span < 8 || fraction <= 0 || fraction >= 1) return fraction
  const end = point.x + point.w
  if (Math.abs(fraction - point.x) * span <= 2) return point.x
  if (Math.abs(fraction - end) * span <= 2) return end
  return fraction
}
