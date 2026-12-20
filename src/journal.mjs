import { zstdDecompressSync } from 'node:zlib'
import { resolveLocale } from '../locales/index.mjs'
import { project, timing, turnFacts } from './project.mjs'
import { preview, redact } from '../shared/redact.mjs'
import { summarize } from '../shared/stats.mjs'

// Neither runtime is allowed to create a database, run migrations or acquire a writer transaction.
async function open(file) {
  if (process.versions.bun) {
    const { Database } = await import('bun:sqlite')
    return new Database(file, { readonly: true, create: false, strict: true })
  }
  const { DatabaseSync } = await import('node:sqlite')
  return new DatabaseSync(file, { readOnly: true })
}

const PAGE = 120
const sessionsSQL = `
  SELECT c.session_id AS id, c.epoch, c.last_sequence AS version, c.last_activity_at AS updated,
    substr(json_extract(r.record_json, '$.conversationName'), 1, 1024) AS title,
    substr(json_extract(r.record_json, '$.options.model'), 1, 256) AS model,
    max(c.context_boundary, coalesce((SELECT max(x.sequence) FROM journal_items x WHERE x.session_id = c.session_id
      AND x.epoch = c.epoch AND x.hidden = 0 AND x.context_clear = 1), 0)) AS cleared
  FROM journal_chat_state c JOIN agent_session_records r USING(session_id)
  WHERE c.workspace_id = ? AND c.epoch IS NOT NULL AND c.last_sequence > 0
    AND json_valid(r.record_json)
    AND json_extract(r.record_json, '$.location.workspaceId') = c.workspace_id
    AND json_extract(r.record_json, '$.location.executionHostId') = 'local'
    AND NOT EXISTS (SELECT 1 FROM agent_session_store_meta m
                    WHERE m.key = 'journal.forgotten-chat:' || c.session_id)
    AND EXISTS (SELECT 1 FROM journal_items i
       WHERE i.session_id = c.session_id AND i.epoch = c.epoch AND i.hidden = 0 AND i.root = 1
       AND i.kind = 'message' AND i.message_role IN ('user', 'assistant') AND i.sequence > cleared)
  ORDER BY c.last_activity_at DESC, c.session_id LIMIT 101`

const visible = `session_id = ? AND epoch = ? AND hidden = 0 AND sequence > ?
  AND (kind IN ('turn','tool-call','diff','status','question','approval')
       OR (kind = 'message' AND message_role IN ('user','assistant','system','tool')))`
const order = 'sequence DESC, sequence_index DESC, ordinal DESC'
const ascending = 'sequence, sequence_index, ordinal'
const cursor = '(sequence, sequence_index, ordinal) < (?, ?, ?)'
const location = r => [r.sequence, r.sequence_index, r.ordinal]

// Match both ends of a visible item to the same original sequence. An item ID
// alone can be reused. Older journals and pruned revisions keep their point times.
function addUpdates(db, selected, rows) {
  const pending = new Map()
  let start = Infinity
  for (const row of rows) {
    if (row.kind !== 'assistant' && !row.toolCall) continue
    if (!(row.rev > 0 && row.seq > selected.cleared)) continue
    pending.set(row.id, { row, first: null })
    start = Math.min(start, row.seq)
  }
  if (!pending.size) return
  const fields = db.prepare(`SELECT count(*) AS n FROM pragma_table_info('journal_events')
    WHERE name IN ('session_id','epoch','sequence','saved_at','changes_json')`).get()
  if (fields.n !== 5) return
  // Start at this page's first relevant event and stop at its last revision.
  // Only identifiers, revision numbers and save times leave SQLite.
  const events = db.prepare(`SELECT e.sequence, e.saved_at,
      json_extract(i.value, '$.itemId') AS id, json_extract(i.value, '$.sequence') AS origin,
      json_extract(i.value, '$.revision') AS rev
    FROM journal_events e, json_each(CASE WHEN json_valid(e.changes_json) THEN e.changes_json END, '$.items') i
    WHERE e.session_id=? AND e.epoch=? AND e.sequence BETWEEN ? AND ? AND i.type='object'
    ORDER BY e.sequence`)
  for (const event of events.iterate(selected.id, selected.epoch, start, selected.version)) {
    const match = pending.get(event.id)
    if (!match || match.row.seq !== event.origin || event.rev > match.row.rev) continue
    const time = event.saved_at
    if (!Number.isSafeInteger(time) || time < 0 || time > 8.64e15) continue
    if (event.sequence === event.origin) match.first = time
    if (event.rev !== match.row.rev) continue
    const { first, row } = match
    if (first != null && row.at != null && first >= row.at && time >= first) {
      row.firstUpdate = first
      row.lastUpdate = time
    }
    pending.delete(event.id)
    if (!pending.size) break
  }
}

function hydrate(body, row) {
  const value = body.kind === 'tool-call' ? body.output : body.kind === 'diff' ? body.patch : null
  if (!value?.stored || typeof value.stored.truncated !== 'boolean') return
  value.truncated = value.stored.truncated
  if (!row.detail) return
  const blob = row.output_blob
  row.unavailable = true
  if (!(blob instanceof Uint8Array) || blob[0] !== 1) return
  try {
    // Orca stores a version byte and one Zstandard-compressed JSON string.
    const bytes = zstdDecompressSync(blob.subarray(1), { maxOutputLength: 12 * 1024 * 1024 + 2 })
    if (value.stored.jsonBytes != null && bytes.length !== value.stored.jsonBytes) return
    const text = JSON.parse(Buffer.from(bytes).toString('utf8'))
    if (typeof text !== 'string') return
    const n = Buffer.byteLength(text)
    if (n > 2097152 || n > value.byteLength || (!value.truncated && n !== value.byteLength)) return
    value.head = text
    row.unavailable = false
  } catch { /* Keep the preview and show the missing-output warning. */ }
}

function readItem(row, tail, selected, detail, t) {
  let item
  if (row.payload_json) {
    try { item = JSON.parse(row.payload_json) } catch { /* Render an unreadable row in its own position. */ }
  }
  if (!item?.body) {
    const [observedAt, agentId, parentAgentId, providerParentRef, producerKind, attempt,
      callId, contextUsage, name, startedAt, completedAt, durationMs, endedAs, outcome, state, tone,
      resolution, resolvedAt, userItemId] = row.linkage ? JSON.parse(row.linkage) : []
    item = { observedAt, agentId, parentAgentId, providerParentRef, producerKind, attempt,
      body: { kind: row.kind, role: row.message_role, callId, contextUsage, name, userItemId,
        startedAt, completedAt, durationMs, endedAs, outcome, state: state ?? row.lifecycle_state,
        tone, resolution: { state: resolution, resolvedAt } } }
    row.oversize = true
  }
  row.detail = detail
  hydrate(item.body, row)
  let suffix = ''
  if (row.kind === 'message' && row.message_role === 'assistant' && tail) {
    const cap = detail ? 33 : 1
    const parts = tail.all(selected.id, selected.epoch, row.item_id, row.revision, cap)
    suffix = parts.map(t => t.text).join('')
    if (detail && (parts.length === cap || parts.some(t => t.clipped))) row.oversize = true
  }
  return project(item, row, detail, suffix, t)
}

// Only run this scan when the user opens statistics. Iterate over metadata in
// the same read transaction as session selection, without fetching tool blobs.
function sessionEntries(db, bind, selected, t) {
  const sql = `SELECT item_id, turn_item_id, sequence, revision, kind, message_role, root, lifecycle_state,
    CASE WHEN message_role='system' AND length(CAST(payload_json AS BLOB)) <= 131072
      AND instr(payload_json, '"subagent"') THEN payload_json END AS roster,
    CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,
      '$.observedAt', '$.body.startedAt', '$.body.completedAt', '$.body.durationMs',
      '$.body.endedAs', '$.body.outcome', '$.body.state', '$.body.tone',
      '$.body.resolution.state', '$.body.resolution.resolvedAt', '$.body.name', '$.body.contextUsage',
      '$.body.userItemId', '$.agentId', '$.providerParentRef') END AS fields,
    CASE WHEN kind='status' AND json_valid(payload_json) THEN substr(json_extract(payload_json, '$.body.text'),1,64) END AS status
    FROM journal_items WHERE ${visible} ORDER BY ${ascending}`
  const entries = []
  for (const row of db.prepare(sql).iterate(...bind)) {
    if (row.roster) {
      entries.push(readItem({ ...row, payload_json: row.roster }, null, null, false, t))
      continue
    }
    const [at, startedAt, completedAt, durationMs, endedAs, outcome, state, tone, resolution, resolvedAt,
      name, context, opener, agent, parent] =
      row.fields ? JSON.parse(row.fields) : []
    const body = { kind: row.kind, startedAt, completedAt, durationMs, endedAs, outcome, tone, text: row.status,
      state: state ?? row.lifecycle_state, resolution: { state: resolution, resolvedAt } }
    const toolCall = row.kind === 'tool-call'
    const child = !row.root || Boolean(agent || parent)
    const head = row.kind === 'turn' && !child
    const kind = toolCall ? 'tool' : row.message_role || row.kind
    entries.push({ ...timing(body, at), kind, child, seq: row.sequence, rev: row.revision, id: row.item_id,
      turn: head ? row.item_id : row.turn_item_id ?? '',
      ...(head && { ...turnFacts(context), opener: typeof opener === 'string' ? opener.slice(0, 256) : '' }),
      toolCall, title: toolCall ? preview(name) || t.toolCall : '' })
  }
  addUpdates(db, selected, entries)
  return entries
}

// Bound each response by serialized size as well as row count. Recheck the
// journal revision on every page so a concurrent edit cannot splice two chats.
function exportPage(db, sql, bind, tail, selected, input, t) {
  if (input.revision != null && input.revision !== selected.version) return null
  const after = input.after ? ' AND (sequence, sequence_index, ordinal) > (?, ?, ?)' : ''
  const statement = db.prepare(sql + after + ' ORDER BY ' + ascending + ' LIMIT 251')
  const entries = []
  let bytes = 0, next = null
  function page(cursor) {
    addUpdates(db, selected, entries.map(e => e.record))
    return { entries, next: cursor, revision: selected.version }
  }
  for (const row of statement.iterate(input.details ? 2097152 : 131072, ...bind, ...(input.after ?? []))) {
    if (entries.length === 250) return page(next)
    const entry = readItem(row, tail, selected, input.details, t)
    const item = input.details ? entry : { record: entry }
    // Source text duplicates the arguments. Raw turn metadata is outside the export.
    delete item.sourceText
    if (item.record.kind === 'turn') delete item.output
    // Reserve space for two optional millisecond timestamps before enriching the page.
    const size = Buffer.byteLength(JSON.stringify(item)) + 1 + (item.record.toolCall || item.record.kind === 'assistant' ? 64 : 0)
    if (bytes + size > 960 * 1024) {
      if (!next) throw new RangeError('Entry exceeds the panel message limit')
      return page(next)
    }
    entries.push(item)
    bytes += size
    next = location(row)
  }
  return page(null)
}

function snapshot(db, workspace, input, action) {
  const exporting = action === 'export'
  const detail = action === 'detail' || (exporting && input.details)
  const sessions = db.prepare(sessionsSQL).all(workspace)
  const limited = sessions.length > 100
  if (limited) sessions.pop()
  const selected = input.session ? sessions.find(s => s.id === input.session) : sessions[0]
  if (!selected) return input.session || action !== 'snapshot' ? null : { sessions: [], rows: [], limited }
  if (input.epoch && input.epoch !== selected.epoch) return null
  // A replacement can reuse both the physical epoch and item IDs.
  if (input.cleared != null && input.cleared !== selected.cleared) return null
  const bind = [selected.id, selected.epoch, selected.cleared]
  const { t } = resolveLocale(input.locale)
  if (action === 'stats') return { stats: summarize(sessionEntries(db, bind, selected, t)) }
  if (action === 'snapshot') {
    for (const chat of sessions) {
      chat.title = redact(chat.title).slice(0, 100)
      chat.model = redact(chat.model).slice(0, 80)
    }
  }
  const before = input.before
  const version = [selected.version, selected.cleared, ...(before ?? [])].join('/')
  const header = { sessions, limited, session: selected.id, epoch: selected.epoch, version }
  if (action === 'snapshot' && input.session && input.epoch && input.version === version) {
    return { ...header, unchanged: true }
  }

  // Large payloads stay inside SQLite. Even a partial record retains its timing and position.
  const blob = detail && db.prepare("SELECT 1 FROM pragma_table_info('journal_items') WHERE name='output_blob'").get()
    ? 'CASE WHEN length(output_blob) <= 2097153 THEN output_blob END AS output_blob, ' : ''
  const sql = `SELECT ${blob}item_id, sequence, sequence_index, ordinal, revision, root, kind, message_role,
    turn_item_id, lifecycle_state,
    CASE WHEN length(CAST(payload_json AS BLOB)) <= ?1 THEN payload_json END AS payload_json,
    CASE WHEN length(CAST(payload_json AS BLOB)) > ?1 AND json_valid(payload_json) THEN json_extract(payload_json,
      '$.observedAt', '$.agentId', '$.parentAgentId', '$.providerParentRef', '$.producerKind', '$.attempt',
      '$.body.callId', '$.body.contextUsage', '$.body.name', '$.body.startedAt', '$.body.completedAt', '$.body.durationMs',
      '$.body.endedAs', '$.body.outcome', '$.body.state', '$.body.tone', '$.body.resolution.state',
      '$.body.resolution.resolvedAt', '$.body.userItemId') END AS linkage,
    CASE WHEN kind='status' AND length(CAST(payload_json AS BLOB)) > ?1 AND json_valid(payload_json)
      THEN substr(json_extract(payload_json, '$.body.text'),1,64) END AS status
    FROM journal_items WHERE ${visible}`
  const hasTail = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='journal_text_tail'").get()
  const tail = hasTail ? db.prepare(`SELECT substr(text,1,8192) AS text, length(text) > 8192 AS clipped
    FROM journal_text_tail WHERE session_id=? AND epoch=? AND item_id=? AND seq>? ORDER BY seq LIMIT ?`) : null
  if (exporting) return exportPage(db, sql, bind, tail, selected, input, t)
  if (detail) {
    const r = db.prepare(sql + ' AND item_id=?').get(2097152, ...bind, input.id)
    if (!r) return null
    const result = readItem(r, tail, selected, true, t)
    addUpdates(db, selected, [result.record])
    return result
  }
  const page = db.prepare(sql + (before ? ' AND ' + cursor : '') + ' ORDER BY ' + order + ' LIMIT ?')
    .all(131072, ...bind, ...(before ?? []), PAGE + 1)
  const more = page.length > PAGE
  if (more) page.pop()
  const records = page.reverse()
  const start = records[0] ? location(records[0]) : null
  const earlier = start && more ? db.prepare(`SELECT count(*) AS n FROM journal_items
    WHERE ${visible} AND kind='turn' AND root=1 AND ${cursor}`).get(...bind, ...start).n : 0
  const rows = records.map(r => readItem(r, tail, selected, false, t))
  addUpdates(db, selected, rows)
  let previous = null
  if (earlier && (rows[0]?.kind !== 'turn' || rows[0].child)) {
    const prior = db.prepare(sql + " AND kind='turn' AND root=1 AND " + cursor + " ORDER BY " + order + " LIMIT 1")
      .get(131072, ...bind, ...start)
    if (prior && rows.some(r => r.turn === prior.item_id)) previous = readItem(prior, tail, selected, false, t)
  }
  return { ...header, earlier, previous, rows, before: more ? start : null }
}

export async function readJournal(file, workspace, input = {}, action = 'snapshot') {
  const db = await open(file)
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA busy_timeout=250; BEGIN')
    return snapshot(db, workspace, input, action)
  } finally {
    db.close()
  }
}
