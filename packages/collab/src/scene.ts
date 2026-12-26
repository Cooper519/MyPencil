import * as Y from 'yjs'
import { applyActions, repairTree, validateScene, type Action, type Scene, type SceneNode } from '@mypencil/scene-graph'

type Fields = Y.Map<unknown>
type Tables = { nodes: Y.Map<Fields>; variables: Y.Map<string> }

/** 整稿导入时更换两张子表。旧连接即使重发未确认的操作，也只会写进已删除的子表。 */
export function replaceScene(doc: Y.Doc, scene: Scene) {
  const next = validateScene(scene)
  const data = { nodes: new Y.Map<Fields>(), variables: new Y.Map<string>() }
  doc.transact(() => {
    const root = doc.getMap('scene')
    root.set('nodes', data.nodes)
    root.set('variables', data.variables)
    commit(data, { nodes: [], variables: {} }, next)
  })
}

export function tables(doc: Y.Doc): Tables {
  const root = doc.getMap('scene')
  const nodes = root.get('nodes')
  const variables = root.get('variables')
  if (doc.share.size !== 1 || root.size !== 2 || !(nodes instanceof Y.Map) || !(variables instanceof Y.Map)) {
    throw new Error('无效的场景根节点')
  }
  return { nodes, variables }
}

/** 只在投影时断开并发移动造成的环，避免客户端各自回写“修复”形成新的写冲突。 */
export function readScene(doc: Y.Doc): Scene {
  const { nodes, variables } = tables(doc)
  const list: SceneNode[] = []
  for (const [id, fields] of nodes) {
    if (!(fields instanceof Y.Map)) throw new Error('图层格式错误')
    const move = fields.get('move')
    if (!Array.isArray(move) || move.length !== 2 ||
      (move[0] !== null && typeof move[0] !== 'string') || typeof move[1] !== 'string') {
      throw new Error('图层位置无效')
    }
    const data: Record<string, unknown> = {}
    for (const [key, value] of fields) {
      if (key === 'move') continue
      if (['__proto__', 'id', 'parentId', 'orderKey'].includes(key) || value instanceof Y.AbstractType) {
        throw new Error('图层属性无效')
      }
      data[key] = value
    }
    // 图层的其他字段交给场景层统一校验，修复只读取已检查的位置与标识。
    list.push({ ...data, id, parentId: move[0], orderKey: move[1] } as SceneNode)
  }
  return validateScene({ nodes: repairTree(list), variables: Object.fromEntries(variables) })
}

/** 位置是一个不可拆分的寄存器，不能合成来自两个并发移动的父节点和顺序键。 */
function setFields(fields: Fields, node: SceneNode, old?: SceneNode) {
  const { id, parentId, orderKey, ...props } = node
  if (old?.parentId !== parentId || old.orderKey !== orderKey) fields.set('move', [parentId, orderKey])
  for (const [key, value] of Object.entries(props)) {
    const previous = fields.get(key)
    if (value === undefined || value === previous) continue
    if (typeof value === 'object' && JSON.stringify(value) === JSON.stringify(previous)) continue
    fields.set(key, typeof value === 'object' ? structuredClone(value) : value)
  }
  if (old) {
    for (const key of fields.keys()) {
      if (key !== 'move' && props[key as keyof typeof props] === undefined) fields.delete(key)
    }
  }
}

function commit({ nodes, variables }: Tables, previous: Scene, next: Scene, edited?: Set<string>) {
  const before = new Map(previous.nodes.map(node => [node.id, node]))
  for (const node of next.nodes) {
    const old = before.get(node.id)
    before.delete(node.id)
    // 场景校验会复制对象；仅比较命令触及的已有节点，避免每次拖动重扫整张图的属性。
    if (old && !edited?.has(node.id)) continue
    const fields = nodes.get(node.id) ?? new Y.Map<unknown>()
    if (!old) nodes.set(node.id, fields)
    setFields(fields, node, old)
  }
  for (const id of before.keys()) nodes.delete(id)
  for (const [key, value] of Object.entries(next.variables)) {
    if (variables.get(key) !== value) variables.set(key, value)
  }
  for (const key of variables.keys()) {
    if (!Object.hasOwn(next.variables, key)) variables.delete(key)
  }
}

export const local = Symbol('本地编辑')

/** 先在纯场景上运行完整批次，再原子提交。Yjs 事务本身不会回滚抛错前的写入。 */
export function writeScene(doc: Y.Doc, actions: Action[]) {
  const current = readScene(doc)
  const next = applyActions(current, actions)
  const edited = new Set<string>()
  for (const action of actions) {
    if (action.kind === 'update') edited.add(action.id)
    if (action.kind === 'create' && action.node.id) edited.add(action.node.id)
  }
  doc.transact(() => commit(tables(doc), current, next, edited), local)
  return next
}
