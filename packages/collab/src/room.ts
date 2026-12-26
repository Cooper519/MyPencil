import * as Y from 'yjs'
import { parse } from 'valibot'
import type { Action, Role, Scene } from '@mypencil/scene-graph'
import { fromClient, packet, type Control, type Frame, type Peer } from './protocol.ts'
import { readScene, replaceScene, tables, writeScene } from './scene.ts'

interface Session {
  id: string
  role: Role
  send: (frame: Frame) => void
  synced: boolean
  renderer: boolean
  peer?: Peer
}

type RenderTask = { target: Session; finish: (png: string | null) => void }
type Persist = (update: Uint8Array, candidate: Y.Doc, original?: Uint8Array) => void

/** 每个认证房间只有一个权威 Y.Doc。持久化钩子必须同步提交，失败则抛错。 */
export class Room {
  private readonly doc: Y.Doc
  private readonly persist?: Persist
  private readonly connections = new Set<Session>()
  private readonly renders = new Map<string, RenderTask>()
  private shadow?: Y.Doc

  constructor(doc: Y.Doc, persist?: Persist) {
    this.doc = doc
    this.persist = persist
    if (doc.getMap('scene').size === 0) this.replace({ nodes: [], variables: {} })
    else if (persist) {
      // 旧库允许负间距。仅回放时补一条字段增量，保留时钟；新提交仍须通过非负校验。
      const legacy: string[] = []
      for (const [id, fields] of tables(doc).nodes) {
        const gap = fields.get('gap')
        if (typeof gap === 'number' && gap >= -1e8 && gap < 0) legacy.push(id)
      }
      if (legacy.length) this.change(next => {
        const { nodes } = tables(next)
        next.transact(() => { for (const id of legacy) nodes.get(id)?.set('gap', 0) })
        readScene(next)
      })
    }
    doc.on('updateV2', this.broadcast)
  }

  read() { return readScene(this.doc) }
  get connected() { return this.connections.size > 0 }
  write(actions: Action[]) { return this.change(doc => writeScene(doc, actions)) }
  replace(scene: Scene, original?: Uint8Array) {
    this.change(doc => replaceScene(doc, scene), undefined, original)
  }

  private broadcast = (update: Uint8Array, origin: unknown) => {
    if (this.shadow && origin !== this && !this.connections.has(origin as Session)) Y.applyUpdateV2(this.shadow, update)
    const frame = packet(1, update)
    for (const client of this.connections) {
      if (client.synced && origin !== client) client.send(frame)
    }
  }

  /** Yjs 不会回滚事务。先在校验副本上执行变更，再把所有事务的差量一次提交。 */
  private change<T>(run: (doc: Y.Doc) => T, client?: Session, original?: Uint8Array) {
    if (!this.persist && !client) return run(this.doc)
    if (!this.shadow) {
      this.shadow = new Y.Doc()
      Y.applyUpdateV2(this.shadow, Y.encodeStateAsUpdateV2(this.doc))
    }
    const candidate = this.shadow
    const deltas: Uint8Array[] = []
    const capture = (update: Uint8Array) => { deltas.push(update) }
    candidate.on('updateV2', capture)
    try {
      const result = run(candidate)
      if (deltas.length) {
        const delta = deltas.length === 1 ? deltas[0] : Y.mergeUpdatesV2(deltas)
        this.persist?.(delta, candidate, original)
        Y.applyUpdateV2(this.doc, delta, client ?? this)
      }
      return result
    } catch (error) {
      this.dropShadow()
      throw error
    } finally {
      candidate.off('updateV2', capture)
    }
  }

  private apply(client: Session, update: Uint8Array) {
    this.change(doc => {
      const previous = tables(doc)
      Y.applyUpdateV2(doc, update)
      const next = tables(doc)
      const { pendingStructs, pendingDs } = doc.store
      if (pendingStructs || pendingDs || next.nodes !== previous.nodes || next.variables !== previous.variables) {
        throw new Error('更新不完整或尝试更换文档')
      }
      readScene(doc)
    }, client)
  }

  private dropShadow() {
    this.shadow?.destroy()
    this.shadow = undefined
  }

  private announce(source: Session, control: Control) {
    const message = JSON.stringify(control)
    for (const other of this.connections) {
      if (other.synced && other !== source) other.send(message)
    }
  }

  private receive(client: Session, frame: Frame) {
    if (!this.connections.has(client)) throw new Error('协作会话已关闭')
    if (frame.length > 16 * 1024 * 1024) throw new Error('消息过大')
    if (!client.synced) {
      if (typeof frame === 'string' || frame[0] !== 0 || frame.length > 1024 * 1024) {
        throw new Error('需要状态向量握手')
      }
      client.send(packet(1, Y.encodeStateAsUpdateV2(this.doc, frame.subarray(1))))
      client.synced = true
      client.send(JSON.stringify({ type: 'ready', role: client.role }))
      for (const other of this.connections) {
        if (other !== client && other.peer) client.send(JSON.stringify({ type: 'enter', peer: other.peer }))
      }
      return
    }
    if (typeof frame !== 'string') {
      if (client.role !== 'edit') throw new Error('只读用户不能修改画布')
      if (frame[0] !== 1) throw new Error('未知的同步消息')
      this.apply(client, frame.subarray(1))
      client.send(JSON.stringify({ type: 'ack' }))
      return
    }
    const message = parse(fromClient, JSON.parse(frame))
    if (message.type === 'presence') {
      client.peer = { ...message.state, id: client.id, role: client.role }
      this.announce(client, { type: 'enter', peer: client.peer })
      return
    }
    if (client.role !== 'edit') throw new Error('只读用户不能接收渲染委托')
    if (message.type === 'renderer') {
      client.renderer = true
      return
    }
    const task = this.renders.get(message.id)
    if (task?.target === client) task.finish(message.png)
  }

  /** role 必须来自服务端鉴权；每个连接单独分配临时标识。 */
  connect(role: Role, send: (frame: Frame) => void) {
    const session: Session = { id: crypto.randomUUID(), role, send, renderer: false, synced: false }
    this.connections.add(session)
    return {
      receive: (frame: Frame) => this.receive(session, frame),
      close: () => {
        if (!this.connections.delete(session)) return
        if (session.peer) this.announce(session, { type: 'leave', id: session.id })
        for (const task of this.renders.values()) if (task.target === session) task.finish(null)
        if (![...this.connections].some(peer => peer.role === 'edit')) this.dropShadow()
      },
    }
  }

  render(): Promise<string> {
    const target = [...this.connections].find(client => client.renderer)
    if (!target) return Promise.reject(new Error('没有可用的在线编辑端，请打开画布后再导出'))
    return new Promise((resolve, reject) => {
      const id = crypto.randomUUID()
      const timer = setTimeout(() => finish(null), 15_000)
      const finish = (png: string | null) => {
        clearTimeout(timer)
        this.renders.delete(id)
        if (png) resolve(png)
        else reject(new Error('画布渲染失败或超时'))
      }
      this.renders.set(id, { target, finish })
      target.send(JSON.stringify({ type: 'render', id }))
    })
  }

  destroy() {
    this.doc.off('updateV2', this.broadcast)
    for (const task of this.renders.values()) task.finish(null)
    this.connections.clear()
    this.dropShadow()
  }
}
