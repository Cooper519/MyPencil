import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyActions, bounds, makeNode, type Scene, type SceneNode } from '@mypencil/scene-graph'
import { handleMcp, type McpContext } from './index.ts'

const url = 'http://localhost/mcp'
const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }
const rect = { id: 'a', type: 'rect' as const, x: 20, y: 10, width: 30, height: 40 }

function room(nodes: SceneNode[] = []) {
  let scene: Scene = { nodes, variables: {} }
  const ctx: McpContext = {
    role: 'edit',
    read: () => scene,
    write: actions => scene = applyActions(scene, actions),
    render: async () => { throw new Error('渲染端不在线') },
  }
  return ctx
}

function request(method: string, params: object, id: number | undefined, extra: Record<string, string> = {}) {
  return new Request(url, {
    method: 'POST', headers: { ...headers, ...extra }, body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  })
}

async function call(ctx: McpContext, name: string, args: object = {}) {
  const response = await handleMcp(request('tools/call', { name, arguments: args }, 7), ctx)
  assert.equal(response.status, 200)
  const data: { id: number; result?: { isError?: boolean; content: { text: string }[] }; error?: { message: string } } = await response.json()
  assert.equal(data.id, 7)
  if (data.error || !data.result || data.result.isError) {
    throw new Error(data.error?.message ?? data.result?.content[0].text ?? '缺少工具响应')
  }
  return JSON.parse(data.result.content[0].text) as unknown
}

test('Streamable HTTP 握手、通知、工具结构与跨域拒绝', async () => {
  const ctx = room()
  const hello = request('initialize', {
    protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' },
  }, 1)
  const response = await handleMcp(hello, ctx)
  const init: { result: { protocolVersion: string } } = await response.json()
  assert.equal(init.result.protocolVersion, '2025-11-25')
  const notified = await handleMcp(request('notifications/initialized', {}, undefined), ctx)
  assert.equal(notified.status, 202)
  assert.equal(await notified.text(), '')
  const listed = await handleMcp(request('tools/list', {}, 2), ctx)
  const data: { result?: { tools: { name: string; inputSchema: { type: string } }[] } } = await listed.json()
  assert.ok(data.result, JSON.stringify(data))
  assert.equal(new Set(data.result.tools.map(tool => tool.name)).size, 18)
  assert.ok(data.result.tools.every(tool => tool.inputSchema.type === 'object'))
  assert.equal((await handleMcp(request('tools/list', {}, 3, { origin: 'https://outside.example' }), ctx)).status, 403)
  assert.equal((await handleMcp(new Request(url), ctx)).status, 405)
})

test('新版协议以信封和请求头读取同一份图稿', async () => {
  const ctx = room([makeNode(rect)])
  const version = '2026-07-28'
  const response = await handleMcp(request('tools/call', {
    name: 'get_document', arguments: {},
    _meta: { 'io.modelcontextprotocol/protocolVersion': version, 'io.modelcontextprotocol/clientCapabilities': {} },
  }, 8, { 'MCP-Protocol-Version': version, 'MCP-Method': 'tools/call', 'MCP-Name': 'get_document' }), ctx)
  const body = await response.text()
  assert.equal(response.status, 200, body)
  assert.match(body, /nodeCount/)
})

test('无渲染端的增改查删、只读权限与无效批次回滚', async () => {
  const ctx = room()
  const viewer: McpContext = { ...ctx, role: 'view' }
  assert.deepEqual(await call(ctx, 'create_node', { node: rect }), makeNode({ ...rect, orderKey: ctx.read().nodes[0].orderKey }))
  const original = ctx.read()
  await assert.rejects(call(viewer, 'update_node', { id: 'a', patch: { x: 25 } }), /只允许查看/)
  await assert.rejects(call(ctx, 'update_node', { id: 'a', patch: { width: -1 } }))
  await assert.rejects(call(ctx, 'batch_edit', { actions: [
    { kind: 'update', id: 'a', patch: { x: 40 } }, { kind: 'delete', id: 'missing' },
  ] }), /找不到图层/)
  assert.equal(ctx.read(), original)
  await call(ctx, 'update_node', { id: 'a', patch: { x: 25 } })
  assert.deepEqual(await call(viewer, 'get_nodes', { ids: ['a'] }), [{ ...original.nodes[0], x: 25 }])
  await assert.rejects(call(viewer, 'export_png'), /渲染端不在线/)
  await call(ctx, 'delete_nodes', { ids: ['a'] })
  assert.equal(ctx.read().nodes.length, 0)
})

test('分组保持旋转图层原位置，复制整棵树并保留内部引用', async () => {
  const ctx = room([
    makeNode({ ...rect, rotation: 90, orderKey: '1' }),
    makeNode({ id: 'b', type: 'ellipse', x: 80, y: 50, orderKey: '2' }),
  ])
  const before = bounds(ctx.read(), 'a')
  await call(ctx, 'wrap_nodes', { ids: ['a', 'b'], name: '组件', type: 'component' })
  assert.deepEqual(bounds(ctx.read(), 'a'), before)
  const component = ctx.read().nodes[2]
  await call(ctx, 'create_node', { node: { id: 'i', type: 'instance', componentId: component.id, overrides: { a: { visible: false } } } })
  await call(ctx, 'wrap_nodes', { ids: [component.id, 'i'], name: '画框', type: 'frame' })
  await call(ctx, 'duplicate_subtree', { id: ctx.read().nodes[4].id })
  const copies = ctx.read().nodes.slice(5)
  assert.equal(copies.length, 5)
  const instance = copies.find(n => n.type === 'instance')
  const child = copies.find(n => n.type === 'rect')
  assert.ok(instance && child)
  assert.equal(instance.componentId, child.parentId)
  assert.deepEqual(instance.overrides, { [child.id]: { visible: false } })
})

test('变量、属性检查、间距与图层排序共用同一几何数据', async () => {
  const ctx = room([
    makeNode({ ...rect, name: '标题框', orderKey: '1', fillVariable: '主色' }),
    makeNode({ id: 'b', type: 'ellipse', x: 80, y: 50, orderKey: '2' }),
  ])
  await call(ctx, 'set_variable', { name: '主色', value: '#09ab67' })
  assert.deepEqual(await call(ctx, 'list_variables'), { 主色: '#09ab67' })
  const css = await call(ctx, 'inspect_css', { ids: ['a'] })
  assert.match(JSON.stringify(css), /#09ab67/)
  const a = { id: 'a', name: '标题框', parentId: null, visible: true, type: 'rect' }
  assert.deepEqual(await call(ctx, 'find_nodes', { fillVariable: '主色', query: '标题' }), { total: 1, nodes: [a] })
  await call(ctx, 'reorder_node', { id: 'a', direction: 'forward' })
  assert.deepEqual(await call(ctx, 'list_children', { offset: 1 }), { total: 2, nodes: [a] })
  await call(ctx, 'align_nodes', { ids: ['a', 'b'], mode: 'top' })
  await call(ctx, 'move_nodes', { ids: ['a', 'b'], dx: -10, dy: 20 })
  assert.deepEqual(await call(ctx, 'measure', { id: 'a', otherId: 'b' }), {
    a: { x: 10, y: 30, width: 30, height: 40 }, b: { x: 70, y: 30, width: 100, height: 100 },
    gapX: 30, gapY: 0,
  })
})
