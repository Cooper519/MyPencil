import assert from 'node:assert/strict'
import test from 'node:test'
import * as Y from 'yjs'
import { children, makeNode, type Action, type Role } from '@mypencil/scene-graph'
import { packet, type Frame } from './protocol.ts'
import { local, readScene, tables, writeScene } from './scene.ts'
import { Room } from './index.ts'

/** 手动开关每个方向的帧投递，验证并发和重连，而非只检查同一对象内存。 */
function join(room: Room, role: Role, doc = new Y.Doc()) {
  const frames: Frame[] = []
  const connection = room.connect(role, message => frames.push(message))
  connection.receive(packet(0, Y.encodeStateVector(doc)))
  function sync() {
    for (const frame of frames.splice(0)) {
      if (typeof frame !== 'string') Y.applyUpdateV2(doc, frame.subarray(1))
    }
    return readScene(doc)
  }
  function change(...actions: Action[]) {
    const vector = Y.encodeStateVector(doc)
    writeScene(doc, actions)
    return packet(1, Y.encodeStateAsUpdateV2(doc, vector))
  }
  sync()
  return { doc, frames, sync, change, ...connection }
}

const initial = {
  nodes: ['a', 'b'].map(id => makeNode({ id, type: 'frame', orderKey: '0' })),
  variables: { 品牌: '#abcdef' },
}

test('一次变更触发两个事务时，持久化和广播各一次且保留两段增量', () => {
  const saved = new Y.Doc()
  let commits = 0
  const room = new Room(new Y.Doc(), (delta, candidate) => {
    Y.applyUpdateV2(saved, delta)
    // 空房间初始化完成后，让下一次写入的观察者追加一个独立事务。
    if (++commits === 1) candidate.once('afterTransaction', () => tables(candidate).variables.set('辅色', '#445566'))
  })
  const viewer = join(room, 'view')
  room.write([{ kind: 'variable', name: '主色', value: '#112233' }])
  const expected = { 主色: '#112233', 辅色: '#445566' }
  assert.equal(commits, 2) // 初始化一次，写入一次。
  assert.deepEqual(readScene(saved).variables, expected)
  assert.deepEqual(room.read().variables, expected)
  assert.equal(viewer.frames.length, 1)
  assert.deepEqual(viewer.sync().variables, expected)
})

test('V2 双向增量：不同字段合并，互为父级时确定断边；撤销不覆盖他人的变更', () => {
  const room = new Room(new Y.Doc())
  room.replace(initial)
  const a = join(room, 'edit')
  const b = join(room, 'edit')
  const v = join(room, 'view')
  const undo = new Y.UndoManager(a.doc.getMap('scene'), { trackedOrigins: new Set([local]) })
  const first = a.change({ kind: 'update', id: 'a', patch: { parentId: 'b', x: 44 } })
  const second = b.change(
    { kind: 'update', id: 'b', patch: { parentId: 'a' } },
    { kind: 'update', id: 'a', patch: { y: 55 } },
  )
  b.receive(second)
  a.receive(first)
  const scene = room.read()
  assert.deepEqual(a.sync(), scene)
  assert.deepEqual(b.sync(), scene)
  assert.deepEqual(v.sync(), scene)
  assert.deepEqual(scene.nodes.map(n => [n.id, n.parentId]), [['a', null], ['b', 'a']])
  assert.equal(scene.nodes[0].x, 44)
  assert.equal(scene.nodes[0].y, 55)
  const vector = Y.encodeStateVector(a.doc)
  undo.undo()
  a.receive(packet(1, Y.encodeStateAsUpdateV2(a.doc, vector)))
  assert.equal(b.sync().nodes[0].x, 0)
  assert.equal(room.read().nodes[0].y, 55)
})

test('并发重排的位置寄存器不会混合父级和顺序键，同键按标识排序', () => {
  const room = new Room(new Y.Doc())
  room.replace(initial)
  assert.deepEqual(children(room.read(), null).map(n => n.id), ['a', 'b'])
  const a = join(room, 'edit')
  const b = join(room, 'edit')
  a.receive(a.change({ kind: 'update', id: 'a', patch: { parentId: 'b' } }))
  b.receive(b.change({ kind: 'update', id: 'a', patch: { orderKey: '1' } }))
  const result = a.sync().nodes[0]
  assert.ok((result.parentId === 'b' && result.orderKey === '0') || (result.parentId === null && result.orderKey === '1'))
  assert.deepEqual(readScene(a.doc), b.sync())
})

test('只读可共享光标和视口，但不能写、冒充编辑者、参与渲染或复用断开的连接', () => {
  const room = new Room(new Y.Doc())
  room.replace(initial)
  const editor = join(room, 'edit')
  const viewer = join(room, 'view')
  const update = viewer.change({ kind: 'delete', id: 'a' })
  assert.throws(() => viewer.receive(update), /只读/)
  assert.throws(() => viewer.receive('{"type":"renderer"}'), /只读/)
  const state = { cursor: { x: 1, y: 2 }, selection: ['b'], viewport: { x: 5, y: 6, zoom: 2 }, name: '读者', color: '#af081b' }
  assert.throws(() => viewer.receive(JSON.stringify({ type: 'presence', state: { ...state, role: 'edit' } })))
  viewer.receive(JSON.stringify({ type: 'presence', state }))
  assert.match(String(editor.frames[0]), /"role":"view"/)
  viewer.close()
  assert.match(String(editor.frames[1]), /leave/)
  assert.throws(() => viewer.receive(update), /关闭/)
  assert.deepEqual(room.read(), initial)
})

test('拒绝损坏、非法字段、缺少前置时钟和更换根表的更新，合法事务仍能提交', () => {
  const doc = new Y.Doc()
  const room = new Room(doc)
  room.replace(initial)
  const client = join(room, 'edit')
  const snapshot = Y.encodeStateVector(doc)
  assert.throws(() => client.receive(new Uint8Array([1, 3, 4])))
  const fields = tables(client.doc).nodes.get('a')
  assert.ok(fields)
  fields.set('width', -1)
  assert.throws(() => client.receive(packet(1, Y.encodeStateAsUpdateV2(client.doc, snapshot))))
  fields.set('width', 50)
  const missing = Y.encodeStateVector(client.doc)
  fields.set('width', 60)
  assert.throws(() => client.receive(packet(1, Y.encodeStateAsUpdateV2(client.doc, missing))), /完整/)
  client.doc.getMap('scene').set('nodes', new Y.Map())
  assert.throws(() => client.receive(packet(1, Y.encodeStateAsUpdateV2(client.doc, snapshot))), /更换/)
  assert.deepEqual(Y.encodeStateVector(doc), snapshot)
  const ok = join(room, 'edit')
  ok.receive(ok.change({ kind: 'update', id: 'b', patch: { radius: 8 } }))
  assert.equal(room.read().nodes[1].radius, 8)
})

test('断线重连按时钟补齐，整稿替换后旧操作不会复活旧图层', () => {
  const room = new Room(new Y.Doc())
  room.replace(initial)
  const client = join(room, 'edit')
  const unconfirmed = client.change({ kind: 'create', node: { id: 'late', type: 'rect' } })
  client.close()
  room.write([{ kind: 'variable', name: '品牌', value: '#edfabc' }])
  const reopened = join(room, 'edit', client.doc)
  assert.equal(reopened.sync().variables.品牌, '#edfabc')
  reopened.receive(unconfirmed)
  reopened.receive(unconfirmed)
  assert.equal(room.read().nodes.length, 3)
  const after = reopened.change({ kind: 'create', node: { id: 'obsolete', type: 'rect' } })
  room.replace(initial)
  reopened.receive(after)
  assert.deepEqual(reopened.sync(), initial)
  assert.deepEqual(room.read(), initial)
})

test('图片只接收指定渲染端的响应，掉线时拒绝挂起的任务', async () => {
  const room = new Room(new Y.Doc())
  await assert.rejects(room.render(), /没有可用/)
  const editor = join(room, 'edit')
  editor.receive('{"type":"renderer"}')
  const result = room.render()
  const request = JSON.parse(String(editor.frames[0]))
  assert.equal(request.type, 'render')
  const png = 'iVBORw0KGgo='
  const other = join(room, 'edit')
  other.receive(JSON.stringify({ type: 'rendered', id: request.id, png: null }))
  editor.receive(JSON.stringify({ type: 'rendered', id: request.id, png }))
  assert.equal(await result, png)
  const pending = room.render()
  editor.close()
  await assert.rejects(pending, /失败/)
})
