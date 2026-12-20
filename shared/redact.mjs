// @ts-check
/** Display marker shared by native logs, imports and the clipboard. */
export const MASK = '••••'

const keys = 'api[ ._-]?key|access[ _-]?key(?:[_-]?id)?|secret[_-]?key|private[_-]?key'
const tokens = '(?:(?:(?:personal[ _-]?)?access|refresh|o?auth|id|session|bearer|api)[ _-]?)?token'
const secrets = '(?:client[_-]?)?secret|pass(?:word|wd|phrase)?|pwd|jwt|authorization|cookie|密码|密碼|密钥|金鑰|令牌'
const prefix = '(?:[a-z][a-z0-9_-]{0,63}[_-])?'
const camel = '[a-z][a-z0-9]{0,47}(?:apikey|accesstoken|authtoken|refreshtoken|password|secretkey)'
const field = '(?:' + prefix + '(?:' + keys + '|' + tokens + '|' + secrets + ')|' + camel + ')'
const sensitive = new RegExp('^' + field + '$', 'i')
const flag = new RegExp('^--?' + field + '$', 'i')
// Preserve delimiters and adjacent JSON / command fields. Quoted values may
// contain whitespace and escaped quotes, or end abruptly in a saved preview.
const quoted = String.raw`\\"[^"\n]*"?|"(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?`
const unquoted = String.raw`(?:[^\s&;,"'<>}\]]|[&;,](?![\w.-]{1,80}[:=]))+`
const assignment = new RegExp(
  String.raw`(?<![a-z0-9_])((?:["']?${field}["']?[ \t]*[:=：][ \t]*(?:\r?\n[ \t]*)?|--?${field}[ \t]+)` +
  String.raw`(?:(?:Bearer|Basic|Token|ApiKey)[ \t]+)?)(${quoted}|${unquoted})`, 'gi')
const cookie = /(\b(?:set-)?cookie[ \t]*:[ \t]*)[^"'\r\n]+/gi
const authorization = /(\bBearer[ \t]+)[a-z0-9._~+/=-]+/gi
const userInfo = /(\b[a-z][a-z\d+.-]{1,25}:\/\/[^\s/:@]*:)[^\s/@]+@/gi
const queryKey = /([?&](?:key|sig|signature)=)[^&\s"'#]+/gi
const userFlag = /((?:^|\s)(?:-u|--user)[= \t]+)(?:"[^":\n]*:[^"\n]*"?|'[^':\n]*:[^'\n]*'?|[^\s"':]+:[^\s"']+)/g
const privateKey = /-----BEGIN (?:[A-Z0-9 ]{1,32} )?PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9 ]{1,32} )?PRIVATE KEY-----|$)/g
const standalone = /(?<![A-Za-z0-9])(?:sk-(?:[a-zA-Z0-9_-]{8,})|gh[pousr]_[a-zA-Z0-9_]{10,}|github_pat_[a-zA-Z0-9_]{10,}|xox[baprs]-[a-zA-Z0-9-]{8,}|AIza[a-zA-Z0-9_-]{20,}|(?:AKIA|ASIA)[A-Z0-9]{16}|eyJ[a-zA-Z0-9_-]{5,}\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+)/g
const controls = /\x1b\[[0-9;]*m|[\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069]/g

/**
 * Mask recognizable credentials before clipping or making a searchable preview.
 * @param {unknown} value Untrusted log text.
 * @returns Plain text for display, with best-effort masking.
 */
export function redact(value) {
  if (typeof value !== 'string' || !value) return ''
  return value.replace(controls, '').replace(privateKey, MASK)
    .replace(userInfo, '$1' + MASK + '@')
    .replace(queryKey, '$1' + MASK)
    .replace(userFlag, '$1' + MASK)
    .replace(cookie, '$1' + MASK)
    .replace(authorization, '$1' + MASK)
    .replace(assignment, (_, prefix, secret) => {
      if (secret.startsWith('\\"')) return prefix + '\\"' + MASK + '\\"'
      const quote = secret[0] === '"' || secret[0] === "'" ? secret[0] : ''
      return prefix + quote + MASK + quote
    })
    .replace(standalone, MASK)
}

/**
 * Mask sensitive properties as a unit, including objects and arrays, and
 * inspect commands before JSON escaping adds backslashes around their quotes.
 * @param {unknown} value Argument or result.
 * @param {string} fallback Localized message for an unserializable value.
 * @returns Text suitable for a details tab.
 */
export function formatValue(value, fallback) {
  if (typeof value === 'string') return redact(value)
  if (value == null) return ''
  try {
    return JSON.stringify(value, function (key, child) {
      if (sensitive.test(key)) return MASK
      if (key === 'value' && [this.name, this.key].some(k => typeof k === 'string' && sensitive.test(k))) return MASK
      const previous = Array.isArray(this) ? this[Number(key) - 1] : null
      if (typeof previous === 'string' && flag.test(previous)) return MASK
      return typeof child === 'string' ? redact(child) : child
    }, 2)
  } catch (error) {
    if (error instanceof RangeError || error instanceof TypeError) return fallback
    throw error
  }
}

/** @param {unknown} value Raw label or preview. @returns A single masked line. */
export function preview(value) {
  return redact(value).replace(/\s+/g, ' ').trim().slice(0, 180)
}
