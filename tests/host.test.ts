import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as worker from '../src/worker.mjs'

test('只接受当前工作区的精确标识，拒绝远程、重复和无归属的身份', () => {
  const entry = { id: 'identity:host-key', kind: 'worktree', projectId: 'p', path: '/repo', hostId: 'local' }
  const context = { workspaceId: entry.id }
  assert.equal(worker.workspaceKey(context, [entry]), 'p::/repo')
  assert.equal(worker.workspaceKey(context, [entry, entry]), null)
  assert.equal(worker.workspaceKey(context, [{ ...entry, hostId: 'ssh:elsewhere' }]), null)
  assert.equal(worker.workspaceKey({workspaceId:'wrong'}, [entry]), null)
  assert.equal(worker.workspaceKey(context, [{ ...entry, projectId: null }]), null)
  assert.equal(worker.workspaceKey({ workspaceId: 'folder:1' }, [
    {id:'folder:1', kind:'folder', hostId:null}
  ]), 'folder:1')
})

test('没有工作区时拒绝查询，不能把面板传来的路径当作工作区', async () => {
  const host = mockHost({ capabilities: ['workspace:read'], results: { 'workspace.readContext': null } })
  const w = await mountWorker(worker, { host })
  const r = await w.request('snapshot', { path: '/other', workspace: 'other' })
  assert(r && typeof r === 'object' && 'code' in r)
  assert.equal(r.code, 'workspace')
  assert.equal(host.callsOf('workspace.list').length, 0)
  assert.equal(w.refusals.length, 0)
  await w.deactivate()
})

test('详情必须绑定到会话和日志代际，分页游标必须是三个非负整数', async () => {
  const host = mockHost({ capabilities: ['workspace:read'] })
  const w = await mountWorker(worker, { host })
  const inputs: Record<string, string | number[]>[] = [{ session: 'elsewhere' }, { before: [1, 2, 3] }, { before: [-1, 1, 1] }]
  for (const payload of inputs) {
    const r = await w.request('snapshot', payload)
    assert(r && typeof r === 'object' && 'code' in r)
    assert.equal(r.code, 'invalid')
  }
  const d = await w.request('detail', { id: 'item', session: '1', scope: 'x' })
  assert(d && typeof d === 'object' && 'code' in d)
  assert.equal(d.code, 'invalid')
  const ref = { session: '1', epoch: 'a', scope: 'here' }
  for (const input of [ref, { ...ref, cleared: 0, before: [1, 2, 3] }, { cleared: 0 }]) {
    const stats = await w.request('stats', input)
    assert(stats && typeof stats === 'object' && 'code' in stats)
    assert.equal(stats.code, 'invalid')
  }
  assert.equal(host.calls.length, 0)
  await w.deactivate()
})

test('工作区切换后拒绝旧请求，且不调用写入方法', async () => {
  const host = mockHost({ capabilities: ['workspace:read'], results: {
    'workspace.readContext': { workspaceId: 'identity:other', displayName: 'other', branch: 'main', terminals: [] },
    'workspace.list': { truncated: false, workspaces: [
      { id: 'identity:other', kind: 'worktree', projectId: 'p', path: '/project', name: 'project', branch: 'main', hostId: 'local' }
    ] }
  } })
  const w = await mountWorker(worker, { host })
  const r = await w.request('detail', { id: 'id', session: '1', epoch: 'abc', scope: 'old' })
  assert(r && typeof r === 'object' && 'code' in r)
  assert.equal(r.code, 'changed')
  assert.deepEqual(host.calls.map(c => c.method), ['workspace.readContext', 'workspace.list'])
  const ref = { session: '1', scope: 'old', epoch: 'abc', locale: 'zh-CN', cleared: 0, details: true }
  for (const input of [ref, { ...ref, after: [1, 0, 1], revision: 2 }]) {
    const page = await w.request('export', input)
    assert(!page.ok)
    assert.equal(page.code, 'changed')
  }
  assert.equal(host.callsOf('workspace.list').length, 1)
  await w.deactivate()
})

test('Each panel gets its own language for worker errors, with English as the fallback', async () => {
  const host = mockHost({ capabilities: ['workspace:read'], results: { 'workspace.readContext': null } })
  const w = await mountWorker(worker, { host })
  try {
    const messages = await Promise.all(['zh', 'zh-Hant', 'de-DE'].map(async locale => {
      const r = await w.request('snapshot', { locale })
      assert(r && typeof r === 'object' && 'message' in r && 'code' in r)
      assert.equal(r.code, 'workspace')
      return r.message
    }))
    assert.deepEqual(messages, [
      '请先打开一个本机工作区。',
      '請先開啟本機工作區。',
      'Open a local workspace first.'
    ])
  } finally {
    await w.deactivate()
  }
})
