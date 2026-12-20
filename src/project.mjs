import en from '../locales/en.mjs'
import { formatValue, preview as line, redact } from '../shared/redact.mjs'

// Only fields needed by the view cross from the worker into the panel.
const string = x => typeof x === 'string' ? x : ''
const count = x => Number.isFinite(x) && x >= 0 ? x : null
const key = x => string(x).slice(0, 256)
const format = (x, t) => formatValue(x, t.formatFailed)

export function contextFact(usage) {
  const used = usage?.used
  const limit = count(usage?.window?.tokens)
  if (used?.kind === 'estimate') {
    const { inputTokens, cacheCreationInputTokens, cacheReadInputTokens } = used.usage ?? {}
    const sizes = [inputTokens, cacheCreationInputTokens, cacheReadInputTokens]
    if (sizes.every(n => count(n) !== null)) {
      return { tokens: sizes.reduce((a, b) => a + b, 0), limit, estimate: true }
    }
  }
  if (used?.kind === 'report') return { tokens: count(used.usedTokens), limit: count(used.windowTokens) ?? limit }
  if (used?.kind === 'percentage') return { percent: count(used.percentage), limit }
  return null
}

function stateOf(body) {
  const value = body.endedAs || body.outcome || body.resolution?.state || body.state
  if (value === 'failure' || value === 'failed' || body.tone === 'error') return 'failed'
  if (value === 'running' || value === 'streaming' || value === 'pending') return 'running'
  if (value === 'unverifiable') return 'unknown'
  if (['interrupted', 'cancelled', 'cancellation', 'superseded'].includes(value)) return 'interrupted'
  if (value === 'completed' && body.kind === 'turn') return 'ended'
  if (['completed', 'resolved', 'success'].includes(value)) return 'done'
  return ''
}

function messageText(b, suffix, t) {
  const blocks = Array.isArray(b.blocks) ? b.blocks : []
  const texts = blocks.filter(x => x?.type === 'text').map(x => string(x.text))
  if (texts.length === 1 && b.role === 'assistant') texts[0] += suffix
  for (const block of blocks) {
    if (block?.type === 'image-ref') texts.push('[' + t.image + ']')
    if (block?.type === 'tool-call') texts.push('[' + t.toolCall + '] ' + string(block.name))
    if (block?.type === 'tool-result') texts.push(string(block.content) || '[' + t.toolResult + ']')
    if (block?.type === 'subagent') texts.push('[' + t.agent + '] ' + string(block.name))
  }
  return texts.join('\n')
}

/** Derive the same times and outcomes for the timeline and whole-session statistics.
 * @param {object} b Native event body or its timing fields.
 * @param {number} observedAt Fallback journal timestamp.
 * @returns Recorded start, duration and normalized outcome.
 */
export function timing(b, observedAt) {
  const at = count(b.startedAt) ?? count(observedAt)
  const finished = count(b.completedAt) ?? count(b.resolution?.resolvedAt)
  const state = stateOf(b)
  const duration = state === 'running' ? null : count(b.durationMs) ??
    (at !== null && finished !== null && finished >= at ? finished - at : null)
  return { at, duration, state }
}

export function project(item, row, detailed, tail = '', t = en) {
  const b = item?.body ?? {}
  const child = !row.root || Boolean(item?.agentId || item?.providerParentRef)
  const common = {
    id: row.item_id, turn: row.turn_item_id ?? '', seq: row.sequence, rev: row.revision,
    ...timing(b, item?.observedAt), child, kind: 'meta', title: t.entry, preview: ''
  }
  let input = '', output = '', preview = '', code = '', truncated = false
  switch (b.kind) {
    case 'message': {
      const role = b.role
      common.kind = role === 'user' ? 'user' : role === 'assistant' ? 'assistant' : role === 'tool' ? 'tool' : 'meta'
      common.title = ({ user: t.user, assistant: t.assistant, tool: t.toolMessage, meta: t.system })[common.kind]
      preview = messageText(b, tail, t)
      if (detailed) {
        if (role === 'user') input = redact(preview)
        else output = redact(preview)
      }
      break
    }
    case 'turn':
      common.kind = 'turn'
      common.title = t.turn
      common.turn = row.item_id
      common.opener = key(b.userItemId)
      common.context = contextFact(b.contextUsage)
      if (detailed) output = format({
        state: b.state, outcome: b.outcome, requestedAt: b.requestedAt,
        startedAt: b.startedAt, completedAt: b.completedAt, durationMs: b.durationMs,
        contextUsage: b.contextUsage
      }, t)
      break
    case 'tool-call': {
      common.kind = 'tool'
      common.toolCall = true
      common.title = line(b.name) || t.toolCall
      common.call = key(redact(b.callId))
      const args = b.input
      preview = [args?.description, args?.command, args?.cmd, args?.path, args?.query,
        args?.file_path, args?.code, args].find(x => typeof x === 'string' && x.trim()) ?? ''
      if (detailed) {
        input = format(args, t)
        code = redact(args?.code || args?.command || args?.cmd)
        output = redact(b.output?.head)
      }
      if (Number.isInteger(b.exitCode)) common.exitCode = b.exitCode
      if (count(b.output?.byteLength) !== null) common.bytes = b.output.byteLength
      truncated ||= Boolean(b.output?.truncated)
      break
    }
    case 'diff':
      common.kind = 'diff'
      common.title = t.diff
      preview = string(b.path)
      if (detailed) {
        input = format(b.paths ?? b.path, t)
        output = redact(b.patch?.head)
      }
      truncated ||= Boolean(b.patch?.truncated)
      break
    case 'question':
    case 'approval':
      common.kind = 'prompt'
      common.title = b.kind === 'question' ? t.question : t.approval
      preview = string(b.question) || string(b.title) || string(b.description)
      if (detailed) {
        input = [redact(preview), redact(b.detail), format(b.questions ?? b.options, t)].filter(Boolean).join('\n')
        output = format(b.resolution?.answers ?? b.resolution?.selectedOptionId, t)
      }
      break
    case 'status':
      common.title = b.presentation === 'compaction' || b.compaction ? t.compaction : t.status
      preview = output = redact(b.text)
      break
    default:
      common.title = line(b.kind) || t.unrecognized
      preview = output = redact(b.title || b.text)
  }
  if (row.oversize && !preview) preview = t.showDetails
  if (child) {
    common.parent = key(redact(item?.providerParentRef))
    common.agent = key(redact(item?.agentId))
  }
  common.preview = line(preview)
  common.truncated = truncated
  if (detailed) {
    // Limits are in UTF-16 units. Even escaped control bytes must fit the 1 MiB bridge.
    return { record: common, unavailable: Boolean(row.unavailable), input: input.slice(0, 48000), output: output.slice(0, 78000),
      sourceText: code.slice(0, 28000), clipped: Boolean(row.oversize) ||
        input.length > 48000 || output.length > 78000 || code.length > 28000 }
  }
  return common
}
