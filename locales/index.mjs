// @ts-check
import en from './en.mjs'
import simplified from './zh-CN.mjs'
import traditional from './zh-TW.mjs'

/** Resolve Orca's BCP 47 tag. A script subtag takes precedence over the region.
 * @param {unknown} tag Language received from the host or a panel request.
 * @returns {{lang: string, t: typeof en}} Locale for Intl and matching UI messages.
 */
export function resolveLocale(tag) {
  if (typeof tag === 'string' && tag.length <= 64) {
    try {
      const locale = new Intl.Locale(tag.trim().replaceAll('_', '-'))
      if (locale.language === 'en') return { lang: locale.baseName, t: en }
      if (locale.language === 'zh') {
        const { script, region } = locale.maximize()
        if (script === 'Hans' || script === 'Hant') {
          return { lang: 'zh-' + script + '-' + region, t: script === 'Hant' ? traditional : simplified }
        }
      }
    } catch (error) {
      if (!(error instanceof RangeError)) throw error
    }
  }
  return { lang: 'en', t: en }
}
