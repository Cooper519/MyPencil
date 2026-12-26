import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import test from 'node:test'
import * as Y from 'yjs'
import { children, type Scene } from '@mypencil/scene-graph'
import { CollabClient, Room } from './index.ts'
import type { Frame } from './protocol.ts'

test('浏览器绑定：编辑、丢包重连、导入清空历史及撤销重做失败不发帧', async t => {
  const room = new Room(new Y.Doc())
  let link: Socket | undefined
  let sent = 0
  // 连接真实 Room，只替换浏览器的网络边界，以便精确丢弃最后一个未确认的更新。
  class Socket {
    static OPEN = 1
    readyState = 1
    onmessage?: (event: { data: ArrayBufferLike | string }) => void
    onopen?: () => void
    onclose?: (event: { code: number }) => void
    drop = false
    session = room.connect('edit', frame => {
      this.onmessage?.({ data: typeof frame === 'string' ? frame : frame.buffer })
    })
    constructor() {
      link = this
      queueMicrotask(() => this.onopen?.())
    }
    send(frame: Frame) {
      if (typeof frame !== 'string' && frame[0] === 1) sent++
      if (!this.drop) this.session.receive(frame)
    }
    close() {
      this.readyState = 3
      this.session.close()
      this.onclose?.({ code: 1006 })
    }
  }
  for (const [key, value] of Object.entries({ WebSocket: Socket, location: { href: 'http://localhost/' } })) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, configurable: true })
    t.after(() => {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    })
  }
  let current: Scene = room.read()
  let status = ''
  let replacements = 0
  const events = new EventEmitter()
  const client = new CollabClient({
    room: 'main', token: 'session',
    onScene: scene => { current = scene },
    onReplace: () => { replacements++ },
    onPeers: () => {},
    onStatus: value => {
      status = value
      events.emit(value)
    },
    render: async () => 'iVBORw0KGgo=',
  })
  t.after(() => { client.close(); room.destroy() })
  await once(events, 'online')
  assert.equal(await room.render(), 'iVBORw0KGgo=')
  client.write([{ kind: 'create', node: { id: 'a', type: 'rect' } }])
  assert.equal(client.canUndo, true)
  assert.deepEqual(current, room.read())
  client.undo()
  assert.equal(room.read().nodes.length, 0)
  assert.equal(client.canRedo, true)
  client.redo()
  assert.equal(room.read().nodes.length, 1)
  assert.ok(link)
  link.drop = true
  client.write([{ kind: 'update', id: 'a', patch: { x: 9 } }])
  assert.equal(room.read().nodes[0].x, 0)
  link.close()
  assert.equal(status, 'offline')
  assert.throws(() => client.write([]), /重连/)
  room.write([{ kind: 'update', id: 'a', patch: { y: 7 } }])
  await once(events, 'online')
  assert.equal(current.nodes[0].x, 9)
  assert.equal(current.nodes[0].y, 7)
  assert.deepEqual(current, room.read())
  room.replace({ nodes: [], variables: {} })
  assert.equal(replacements, 1)
  assert.equal(client.canUndo, false)
  assert.deepEqual(current, room.read())
  client.write([{ kind: 'create', node: { id: 'master', type: 'component' } }])
  // 覆盖先前撤销产生的重建图层，恢复后历史栈仍须能定位同一组件。
  client.write([{ kind: 'delete', id: 'master' }])
  client.undo()
  room.write([{ kind: 'create', node: { id: 'instance', type: 'instance', componentId: 'master' } }])
  const before = current
  const count = sent
  assert.throws(() => client.undo(), /实例必须引用组件/)
  assert.equal(sent, count, '撤销校验失败不能发送增量')
  assert.equal(current, before, '回滚不能发布新场景')
  assert.deepEqual(current, room.read())
  room.write([{ kind: 'update', id: 'master', patch: { y: 21 } }])
  assert.equal(current.nodes.find(node => node.id === 'master')?.y, 21)
  client.write([{ kind: 'update', id: 'master', patch: { x: 34 } }])
  assert.equal(sent, count + 1)
  // Y.Map 各副本的遍历顺序不固定；按场景 orderKey 比较图层与属性。
  assert.deepEqual(children(current, null), children(room.read(), null))
  assert.equal(current.nodes.length, 2)
  client.undo()
  room.write([{ kind: 'delete', id: 'instance' }])
  client.undo()
  assert.equal(room.read().nodes.length, 0, '解除引用后仍能撤销同一组件')
  client.redo()
  assert.equal(room.read().nodes[0].id, 'master')
  assert.deepEqual(current, room.read())

  client.write([{ kind: 'create', node: { id: 'child', type: 'instance', componentId: 'master' } }])
  client.undo()
  room.write([{ kind: 'delete', id: 'master' }])
  const beforeRedo = sent
  assert.throws(() => client.redo(), /实例必须引用组件/)
  assert.equal(sent, beforeRedo, '重做校验失败不能发送增量')
  room.write([{ kind: 'create', node: { id: 'master', type: 'component' } }])
  client.redo()
  assert.equal(room.read().nodes.length, 2)
  assert.deepEqual(children(current, null), children(room.read(), null))
})
