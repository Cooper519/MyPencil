import * as Y from 'yjs'
import { parse } from 'valibot'
import type { Action, Role, Scene } from '@mypencil/scene-graph'
import { fromRoom, packet, type Peer, type Presence } from './protocol.ts'
import { local, readScene, writeScene } from './scene.ts'

export interface ClientOptions {
  room: string
  token: string
  onStatus: (status: 'connecting' | 'online' | 'offline' | 'denied', role: Role) => void
  onScene: (scene: Scene) => void
  onReplace?: () => void
  onPeers: (peers: Peer[]) => void
  onError?: (message: string) => void
  render?: () => Promise<string>
}

/** 每个标签页持有一份本地副本。重连只交换缺失时钟并重发未确认帧，绝不把旧快照覆盖回服务端。 */
export class CollabClient {
  private readonly options: ClientOptions
  private doc = new Y.Doc()
  private history = this.trackHistory()
  private readonly peers = new Map<string, Peer>()
  private readonly pending: Uint8Array<ArrayBuffer>[] = []
  private historyUpdates?: Uint8Array[]
  private socket?: WebSocket
  private retry?: ReturnType<typeof setTimeout>
  private timer?: ReturnType<typeof setTimeout>
  private delay = 300
  private role: Role = 'view'
  private online = false
  private state?: string

  constructor(options: ClientOptions) {
    this.options = options
    this.options.onStatus('connecting', this.role)
    this.connect()
  }

  private get root() { return this.doc.getMap('scene') }

  private trackHistory() {
    const history = new Y.UndoManager(this.root, { trackedOrigins: new Set([local]), captureTimeout: 0 })
    this.doc.on('updateV2', (data: Uint8Array, origin: unknown) => {
      if (origin === local) this.submit(data)
      if (origin === history) this.historyUpdates?.push(data)
    })
    return history
  }

  private submit(update: Uint8Array) {
    const frame = packet(1, update)
    this.pending.push(frame)
    this.socket?.send(frame)
  }

  private connect() {
    const url = new URL('/ws', location.href)
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    url.searchParams.set('room', this.options.room)
    const socket = new WebSocket(url, ['mypencil', this.options.token])
    this.socket = socket
    socket.binaryType = 'arraybuffer'
    socket.onopen = () => socket.send(packet(0, Y.encodeStateVector(this.doc)))
    socket.onmessage = event => {
      if (socket !== this.socket) return
      try {
        this.receive(socket, event.data)
      } catch (error) {
        this.options.onError?.(error instanceof Error ? error.message : '同步错误')
        socket.close(4002, '文档同步失败')
      }
    }
    socket.onclose = event => {
      if (socket !== this.socket) return
      this.online = false
      this.peers.clear()
      this.options.onPeers([])
      if ([1008, 4002, 4401, 4403].includes(event.code)) {
        this.options.onStatus('denied', 'view')
        this.options.onError?.(event.reason || '当前连接无权访问文档')
        return
      }
      this.options.onStatus('offline', this.role)
      console.warn(new Date().toISOString(), '协作连接已断开，重连等待（毫秒）', this.delay)
      this.retry = setTimeout(() => this.connect(), this.delay)
      this.delay = Math.min(10_000, this.delay * 2)
    }
  }

  private receive(socket: WebSocket, data: unknown) {
    if (data instanceof ArrayBuffer) {
      const bytes = new Uint8Array(data)
      if (bytes[0] !== 1) throw new Error('未知的增量消息')
      const previous = this.root.get('nodes')
      Y.applyUpdateV2(this.doc, bytes.subarray(1), socket)
      if (previous !== this.root.get('nodes')) {
        this.history.clear()
        if (previous !== undefined) this.options.onReplace?.()
      }
      if (this.online) this.options.onScene(readScene(this.doc))
      return
    }
    if (typeof data !== 'string') throw new Error('未知的协作消息')
    const message = parse(fromRoom, JSON.parse(data))
    switch (message.type) {
      case 'ready': {
        this.role = message.role
        if (this.role === 'edit') {
          for (const frame of this.pending) socket.send(frame)
          if (this.options.render) socket.send(JSON.stringify({ type: 'renderer' }))
        } else if (this.pending.length) {
          throw new Error('编辑权限已变更，请重新载入画布')
        }
        this.delay = 300
        this.online = true
        this.options.onStatus('online', this.role)
        this.options.onScene(readScene(this.doc))
        if (this.state) socket.send(this.state)
        return
      }
      case 'ack':
        this.pending.shift()
        return
      case 'enter':
        this.peers.set(message.peer.id, message.peer)
        break
      case 'leave':
        this.peers.delete(message.id)
        break
      case 'render':
        if (this.role === 'edit' && this.options.render) void this.render(socket, message.id, this.options.render)
        return
    }
    this.options.onPeers([...this.peers.values()])
  }

  private async render(socket: WebSocket, id: string, draw: () => Promise<string>) {
    let png: string | null = null
    try {
      const result = await draw()
      if (result.length > 16 * 1024 * 1024 - 128) throw new Error('导出图片过大，请减小画布或图片尺寸')
      png = result
    } catch (error) {
      this.options.onError?.(error instanceof Error ? error.message : '无法渲染画布')
    }
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'rendered', id, png }))
  }

  /** 高频指针事件合并到约 30 帧/秒；跟随时避免相同视口在同伴之间循环广播。 */
  presence(state: Presence) {
    const message = JSON.stringify({ type: 'presence', state: { ...state, selection: state.selection.slice(0, 512) } })
    if (this.state === message) return
    this.state = message
    if (this.timer || !this.online) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      if (this.online && this.state) this.socket?.send(this.state)
    }, 32)
  }

  private checkEdit() {
    if (!this.online || this.socket?.readyState !== WebSocket.OPEN) throw new Error('正在重连，暂时无法编辑')
    if (this.role !== 'edit') throw new Error('当前用户只可看稿')
  }

  write(actions: Action[]) {
    this.checkEdit()
    const scene = writeScene(this.doc, actions)
    this.options.onScene(scene)
    return scene
  }

  get canUndo() { return this.online && this.role === 'edit' && this.history.canUndo() }
  get canRedo() { return this.online && this.role === 'edit' && this.history.canRedo() }
  undo() { this.step('undo') }
  redo() { this.step('redo') }

  /** 快照不编码本地历史的重建指针。只保留快照时钟内的指向，避免引用本次失败产生的标识。 */
  private restore(checkpoint: Y.Snapshot) {
    const restored = Y.createDocFromSnapshot(this.doc, checkpoint, new Y.Doc({ gc: false }))
    restored.transact(transaction => {
      Y.iterateDeletedStructs(transaction, checkpoint.ds, item => {
        if (!(item instanceof Y.Item)) return
        const previous = Y.getItem(this.doc.store, item.id)
        const target = previous.redone
        if (target && target.clock < (checkpoint.sv.get(target.client) ?? 0)) item.redone = target
        item.keep = previous.keep
      })
    })
    this.history.destroy()
    this.doc.destroy()
    this.doc = restored
    this.history = this.trackHistory()
  }

  /** 反向撤销会分配新标识，丢弃增量后将与远端失联。只记时钟和删除集，校验失败才重建副本。 */
  private step(direction: 'undo' | 'redo') {
    this.checkEdit()
    const checkpoint = Y.snapshot(this.doc)
    const undo = this.history.undoStack.slice()
    const redo = this.history.redoStack.slice()
    const updates: Uint8Array[] = []
    this.historyUpdates = updates
    let scene: Scene
    this.doc.gc = false
    try {
      this.history[direction]()
      scene = readScene(this.doc)
    } catch (error) {
      this.restore(checkpoint)
      this.history.undoStack = undo
      this.history.redoStack = redo
      throw error
    } finally {
      this.doc.gc = true
      this.historyUpdates = undefined
    }
    if (updates.length) this.submit(updates.length === 1 ? updates[0] : Y.mergeUpdatesV2(updates))
    this.options.onScene(scene)
  }

  close() {
    this.online = false
    clearTimeout(this.retry)
    clearTimeout(this.timer)
    const socket = this.socket
    this.socket = undefined
    socket?.close()
    this.history.destroy()
    this.doc.destroy()
  }
}
