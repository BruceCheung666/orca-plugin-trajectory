import { readUsage } from '../shared/usage.mjs'
import en from '../locales/en.mjs'
import { formatValue, preview as short, redact } from '../shared/redact.mjs'

// Manual, in-memory DSH v4 event preview. Files never cross the panel/worker bridge.
export const MAX_BYTES = 12 * 1024 * 1024
const str = x => typeof x === 'string' ? x : ''
const number = x => Number.isSafeInteger(x) && x >= 0 ? x : null
const duration = (a, b) => a != null && b != null && b >= a ? b - a : null
const show = (x, t) => formatValue(x, t.formatFailed)
function content(blocks, t) {
  if (!Array.isArray(blocks)) return str(blocks)
  return blocks.map(b => {
    if (b?.type === 'text') return str(b.text)
    if (b?.type === 'tool-call') return t.call + ' ' + (str(b.name) || t.tool)
    if (b?.type === 'image' || b?.type === 'file') return '[' + t.attachment + '] ' + str(b.filename)
    return ''
  }).filter(Boolean).join('\n')
}

// A final message and its stream can carry the same counters. Only take one.
function attemptUsage(data) {
  if (data.usage != null) return readUsage(data.usage)
  if (!Array.isArray(data.stream)) return
  for (let i = data.stream.length - 1; i >= 0; i--) {
    const part = data.stream[i]
    if (part?.type === 'chunk' && part.chunk?.type === 'usage') return readUsage(part.chunk.usage)
  }
}

// A packed text run stores a first timestamp followed by adjacent deltas.
// Only visible text provides evidence of assistant output.
function textWindow(stream, start, end) {
  if (!Array.isArray(stream) || start == null || end == null) return
  let first, last
  for (const part of stream) {
    if (part?.type !== 'text-chunks') continue
    const { dt, time0, texts } = part
    if (number(time0) == null || time0 < (last ?? start) || !Array.isArray(dt) ||
      !Array.isArray(texts) || texts.length !== dt.length + 1 || texts.some(text => typeof text !== 'string')) return
    first ??= time0
    last = time0
    for (const delta of dt) {
      if (number(delta) == null) return
      last += delta
    }
    if (last > end) return
  }
  if (first != null) return { firstUpdate: first, lastUpdate: last }
}

/** Only parser errors have messages intended for display in the panel. */
export class ImportError extends Error {}

export function parseDSH(text, t = en) {
  if (typeof text !== 'string' || text.length > MAX_BYTES) throw new ImportError(t.tooLarge)
  const rows = [], details = new Map(), calls = new Map(), requests = new Map()
  const approvals = new Map()
  const lines = text.trim().split(/\r?\n/)
  if (lines.length > 40000) throw new ImportError(t.tooManyLines)
  let turn = null, step = null, model = '', title = '', total = 0, omitted = 0
  function settleMissing(request, state) {
    if (!request || request.matched) return
    request.matched = true
    request.state = state
    request.preview = t.noOutput
    rows.push(request)
    details.set(request.id, { record: request, output: t.noOutput })
  }
  for (const [i, line] of lines.entries()) {
    if (!line.trim()) continue
    let e
    try { e = JSON.parse(line) } catch { throw new ImportError(t.invalidJson(i + 1)) }
    if (!i) {
      if (e?.type !== 'session' || e.version !== 4) throw new ImportError(t.wrongFile)
      continue
    }
    if (typeof e?.type !== 'string' || !e.data || typeof e.data !== 'object') {
      throw new ImportError(t.missingEvent(i + 1))
    }
    const d = e.data, m = d.message ?? {}
    const at = number(e.time), seq = number(e.seq) ?? i
    function add(kind, label, fields = {}, detail = {}) {
      const row = { id: 'event-' + i, kind, title: label, at, seq, state: '', duration: null,
        turn: turn?.id ?? '', step: number(d.step) ?? step, ...fields }
      row.preview = short(row.preview || detail.input || detail.output)
      rows.push(row)
      const item = { record: row }
      for (const part of ['input', 'output', 'sourceText']) {
        const value = part === 'input' && kind === 'tool' ? str(detail[part]) : redact(detail[part])
        item[part] = value.slice(0, 100000)
        if (value.length > 100000) item.clipped = true
      }
      details.set(row.id, item)
      return row
    }
    switch (e.type) {
      case 'session/title': title = short(d.title); break
      case 'request/header': model = short(d.header?.config?.model); break
      case 'turn/start':
        approvals.clear()
        step = null
        turn = add('turn', t.turn, { number: number(d.turn), state: 'running' })
        turn.turn = turn.id
        break
      case 'turn/end': {
        if (turn) {
          const end = d.reason?.kind
          turn.state = end === 'completed' ? 'done' : ['interrupted', 'cancelled', 'aborted'].includes(end) ? 'interrupted' : 'failed'
          turn.duration = duration(turn.at, at)
          const info = details.get(turn.id)
          const reason = show(d.reason, t)
          info.output = reason.slice(0, 100000)
          info.clipped = reason.length > 100000
          for (const call of calls.values()) {
            if (call.turn === turn.id) call.state = turn.state === 'interrupted' ? 'interrupted' : 'unknown'
          }
          for (const r of requests.values()) {
            if (r.turn === turn.id) settleMissing(r, turn.state === 'interrupted' ? 'interrupted' : 'failed')
          }
          for (const pending of approvals.values()) {
            if (pending) pending.state = turn.state === 'interrupted' ? 'interrupted' : 'unknown'
          }
        }
        turn = null
        step = null
        calls.clear()
        requests.clear()
        approvals.clear()
        break
      }
      case 'approval/asked': {
        const id = str(d.id)
        if (!turn || !id) { omitted++; break }
        const request = add('prompt', t.approval, {
          prompt: 'approval', state: 'running', parent: redact(str(d.callId)),
          preview: short(d.toolName) || t.approval
        }, { input: [str(d.toolName), str(d.reason)].filter(Boolean).join('\n') })
        if (approvals.has(id)) {
          const previous = approvals.get(id)
          if (previous) previous.state = 'unknown'
          request.state = 'unknown'
          approvals.set(id, null)
        } else approvals.set(id, request)
        break
      }
      case 'approval/decided': {
        const id = str(d.id), request = approvals.get(id)
        if (!request) { omitted++; break }
        approvals.delete(id)
        request.duration = duration(request.at, at)
        request.state = d.outcome === 'allowed-once' ? 'done' : d.outcome === 'cancelled' ? 'interrupted' :
          ['rejected', 'unavailable'].includes(d.outcome) ? 'failed' : 'unknown'
        details.get(request.id).output = t[request.state]
        break
      }
      case 'llm/retry':
        settleMissing(requests.get(number(d.step) ?? step), 'failed')
        break
      case 'llm/retry-started':
      case 'step/start':
        step = number(d.step)
        settleMissing(requests.get(step), 'failed')
        requests.set(step, { id: 'step-' + i, kind: 'assistant', title: t.request,
          step, at, seq, turn: turn?.id ?? '', request: ++total, preview: t.waitingOutput, state: 'running' })
        break
      case 'step/end': step = null; break
      case 'system/message': add('meta', t.system, {}, { input: content(m.content ?? d.content, t) }); break
      case 'user/message': {
        const user = !d.source?.kind || d.source.kind === 'user'
        add(user ? 'user' : 'meta', user ? t.user : t.context, {}, { input: content(d.content ?? m.content, t) })
        break
      }
      case 'assistant/attempt':
      case 'assistant/message': {
        const req = requests.get(number(d.step) ?? step)
        const attempt = e.type === 'assistant/attempt'
        if (req) req.matched = true
        const answer = attempt ? '' : content(m.content, t)
        let state = d.interrupted || m.interrupted ? 'interrupted' : 'done'
        if (attempt) state = 'unknown'
        add('assistant', attempt ? t.request : t.assistant, {
          request: req?.request ?? ++total, at: req?.at ?? at, duration: duration(req?.at, at),
          ...(!attempt && textWindow(d.stream, req?.at, at)),
          state, usage: attemptUsage(d), preview: answer || t.noText
        }, { output: answer })
        break
      }
      case 'tool/call':
      case 'tool/ptc-dispatch-start':
      case 'tool/ptc-dispatch':
      case 'tool/result': {
        const child = e.type.startsWith('tool/ptc-')
        const isResult = e.type === 'tool/result' || e.type === 'tool/ptc-dispatch'
        const id = str(child ? d.subCallId : d.callId ?? m.source?.callId ?? m.toolCallId)
        const callKey = JSON.stringify([turn?.id, child, id])
        let row = id && isResult ? calls.get(callKey) : null
        if (!row) {
          let args = d.arguments
          if (typeof args === 'string') {
            try { args = JSON.parse(args) } catch { /* Preserve the literal arguments. */ }
          }
          const input = show(args, t)
          row = add('tool', short(d.name) || t.toolResult, {
            toolCall: !isResult, call: redact(id), child, parent: child ? redact(d.parentCallId || d.rootCallId) : '',
            state: 'running', at: isResult ? null : at,
            preview: short(args?.description) || short(args?.command) || short(args?.file_path) || short(input)
          }, { input, sourceText: str(args?.code) || str(args?.command) })
          if (id && !isResult) calls.set(callKey, row)
        }
        if (isResult) {
          const result = child ? d : m
          row.state = result.isError || result.error ? 'failed' : 'done'
          row.duration = duration(row.at, at)
          const out = redact(content(result.content, t)) || show(result.error, t)
          const item = details.get(row.id)
          item.output = out.slice(0, 100000)
          item.clipped ||= out.length > 100000
          if (!row.preview) row.preview = short(out)
          calls.delete(callKey)
        }
        break
      }
      case 'compaction/start':
      case 'compaction/end':
      case 'compaction/message':
        add('meta', t.compaction, {}, { output: content(m.content, t) || str(d.summary) })
        break
      default: omitted++
    }
  }
  for (const r of requests.values()) {
    if (!r.matched) {
      rows.push(r)
      details.set(r.id, { record: r })
    }
  }
  if (!rows.length) throw new ImportError(t.noEvents)
  rows.sort((a, b) => a.seq - b.seq)
  return { rows, details, title, model, requests: total, omitted }
}
