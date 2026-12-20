// @ts-check
import { resolveLocale } from '../locales/index.mjs'
import { stamp } from './model.mjs'

/** @typedef {typeof import('../locales/en.mjs').default} Messages */
/** @typedef {keyof Messages} MessageKey */

/** Cache the formatters for a panel. All dates use the viewer's local time zone.
 * @param {unknown} tag Host locale.
 * @returns Localized labels and formatters for this panel.
 */
export function presentation(tag) {
  const { lang, t } = resolveLocale(tag)
  const number = new Intl.NumberFormat(lang).format
  const percent = new Intl.NumberFormat(lang, { style: 'percent', maximumFractionDigits: 1 }).format
  const compact = new Intl.NumberFormat(lang, { notation: 'compact', maximumFractionDigits: 1 }).format
  const date = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'medium' })
  // Use an unambiguous 24-hour scale even in a narrow sidebar.
  const clock = new Intl.DateTimeFormat(lang, {
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  })
  const precise = new Intl.DateTimeFormat(lang, {
    hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3, hourCycle: 'h23'
  })
  /** @param {number | null | undefined} ms */
  function elapsed(ms) {
    if (ms == null || !Number.isFinite(ms) || ms < 0) return '—'
    if (ms < 1000) return number(Math.round(ms)) + ' ' + t.millisecond
    if (ms < 60000) return number(+(ms / 1000).toFixed(ms < 10000 ? 2 : 1)) + ' ' + t.second
    const minutes = Math.floor(ms / 60000)
    if (minutes < 60) return minutes + ' ' + t.minute + ' ' + Math.floor(ms / 1000 % 60) + ' ' + t.second
    return number(Math.floor(minutes / 60)) + ' ' + t.hour + ' ' + (minutes % 60) + ' ' + t.minute
  }
  /** @param {{percent?: number | null, tokens?: number | null, limit?: number | null, estimate?: boolean} | null} ctx */
  function contextLabel(ctx) {
    if (ctx?.percent != null) return number(ctx.percent) + '%'
    if (ctx?.tokens == null) return ''
    /** @param {number} n */
    const tokens = n => n >= 10000 ? compact(n) : number(n)
    return (ctx.estimate ? '≈' : '') + tokens(ctx.tokens) + (ctx.limit ? ' / ' + tokens(ctx.limit) : '')
  }
  return {
    lang, t, number, compact, percent, elapsed, contextLabel,
    /** @param {number | null | undefined} ms */
    time: ms => stamp(ms) ? clock.format(ms) : '—',
    /** @param {number | null | undefined} ms */
    precise: ms => stamp(ms) ? precise.format(ms) : '—',
    /** @param {number | null | undefined} ms */
    when: ms => stamp(ms) ? date.format(ms) : t.notRecorded
  }
}

/** The host may deliver the locale after the document has loaded.
 * @param {Document} doc Panel document.
 * @param {ReturnType<typeof presentation>} language Current display language.
 */
export function translateDocument(doc, { lang, t }) {
  doc.documentElement.lang = lang
  doc.title = t.appName
  /** @param {Element} el @param {string} attribute */
  function message(el, attribute) {
    const key = /** @type {MessageKey} */ (el.getAttribute(attribute))
    const value = t[key]
    if (typeof value !== 'string') throw new Error('Invalid UI message key ' + key)
    return value
  }
  for (const el of doc.querySelectorAll('[data-text]')) el.textContent = message(el, 'data-text')
  for (const el of doc.querySelectorAll('[data-label]')) {
    const label = message(el, 'data-label')
    el.setAttribute('aria-label', label)
    if (el instanceof HTMLButtonElement) el.title = el.dataset.hint ? message(el, 'data-hint') : label
  }
  for (const el of doc.querySelectorAll('[data-placeholder]')) {
    if (el instanceof HTMLInputElement) el.placeholder = message(el, 'data-placeholder')
  }
}
