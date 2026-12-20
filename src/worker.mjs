import { isAbsolute, join } from 'node:path'
import { createHash } from 'node:crypto'
import { resolveLocale } from '../locales/index.mjs'
import { redact } from '../shared/redact.mjs'
import { readJournal } from './journal.mjs'

// A frame can select a session, never a folder, database, or workspace.
export function workspaceKey(context, entries) {
  const id = context?.workspaceId
  if (!id) return null
  const matches = entries.filter(w => w.id === id)
  if (matches.length !== 1) return null
  const w = matches[0]
  if (w.hostId !== 'local' && w.hostId !== null) return null
  if (id.startsWith('folder:') && w.kind === 'folder') return id
  if (!w.projectId || !w.path) return null
  const raw = w.projectId + '::' + w.path
  return id.startsWith('identity:') || id === raw ? raw : null
}

function valid(input, action) {
  const id = x => typeof x === 'string' && x.length > 0 && x.length <= 1024
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false
  if (input.session != null && !id(input.session)) return false
  if (input.scope != null && !id(input.scope)) return false
  if (input.version != null && !id(input.version)) return false
  if (input.epoch != null && !id(input.epoch)) return false
  if (input.cleared != null && !Number.isSafeInteger(input.cleared)) return false
  const cursor = value => Array.isArray(value) && value.length === 3 &&
    value.every(n => Number.isSafeInteger(n) && n >= 0)
  if (input.before != null && !cursor(input.before)) return false
  if (input.session && !input.scope) return false
  if (input.before && !(input.session && input.epoch)) return false
  const bound = Boolean(input.session && input.epoch && input.cleared != null && !input.before)
  if (action === 'stats') return bound
  if (action === 'export') {
    if (!bound || typeof input.details !== 'boolean') return false
    if (input.after == null) return input.revision == null
    return cursor(input.after) && Number.isSafeInteger(input.revision) && input.revision >= 0
  }
  return action !== 'detail' || Boolean(input.session && input.epoch && id(input.id))
}

export default function activate(orca) {
  let cached
  async function query(input, action, signal) {
    if (!valid(input, action)) return { ok: false, code: 'invalid' }
    const context = () => orca.host.call('workspace.readContext', {})
    const current = await context()
    const id = current?.workspaceId
    if (!id) return { ok: false, code: 'workspace' }
    if (!cached || cached.id !== id || Date.now() >= cached.expires) {
      const { workspaces } = await orca.host.call('workspace.list', {})
      const key = workspaceKey(current, workspaces)
      if (!key) return { ok: false, code: 'scope' }
      cached = { id, key, expires: Date.now() + 15000,
        scope: createHash('sha256').update(key).digest('hex').slice(0, 24) }
    }
    const { key, scope } = cached
    if (signal?.aborted || (input.scope && scope !== input.scope)) return { ok: false, code: 'changed' }
    const profile = process.env.ORCA_USER_DATA_PATH
    if (!profile || !isAbsolute(profile)) return { ok: false, code: 'database' }
    let data
    try {
      data = await readJournal(join(profile, 'agent-session-domain.db'), key, input, action)
    } catch (error) {
      const msg = String(error?.message)
      if (/locked|busy/i.test(msg)) return { ok: false, code: 'busy' }
      if (/unable to open|no such file|cannot open/i.test(msg)) return { ok: false, code: 'database' }
      return { ok: false, code: 'schema' }
    }
    if (signal?.aborted || (await context())?.workspaceId !== id) return { ok: false, code: 'changed' }
    if (!data) return { ok: false, code: 'stale' }
    if (action === 'export') return { ok: true, ...data }
    return { ok: true, scope, workspace: redact(current.displayName), ...data }
  }
  for (const name of ['snapshot', 'detail', 'stats', 'export']) {
    orca.panels.handle(name, async (input, { signal }) => {
      let response
      try { response = await query(input ?? {}, name, signal) }
      catch { response = { ok: false, code: 'scope' } }
      if (response.ok) return response
      const { t } = resolveLocale(input?.locale)
      return { ...response, message: t[response.code] }
    })
  }
}
