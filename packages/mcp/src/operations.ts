/** 组合编辑只构造动作，整批交给房间一次校验和提交。 */
import { bounds, compareNodes, makeNode, type Action, type Scene, type SceneNode } from '@mypencil/scene-graph'

export function select(scene: Scene, ids: string[]) {
  const lookup = new Map(scene.nodes.map(node => [node.id, node]))
  if (new Set(ids).size !== ids.length) throw new Error('节点列表不能包含重复 ID')
  return ids.map(id => {
    const node = lookup.get(id)
    if (!node) throw new Error(`找不到节点：${id}`)
    return node
  })
}

export function summary({ id, type, name, parentId, visible }: SceneNode) {
  return { id, type, name, parentId, visible }
}

export function patch(node: SceneNode, changes: Partial<SceneNode>): Action {
  return { kind: 'update', id: node.id, patch: changes }
}

/** 用共同父级的局部轴对齐包围盒排版，不能直接拿画布坐标修改旋转容器内的子节点。 */
function selection(scene: Scene, ids: string[]) {
  const nodes = select(scene, ids).sort(compareNodes)
  const parentId = nodes[0].parentId
  if (nodes.some(node => node.parentId !== parentId)) throw new Error('请选择同一父级内的图层')
  if (scene.nodes.find(node => node.id === parentId)?.layout) throw new Error('自动布局中的图层位置由布局计算')
  const items = nodes.map(node => ({
    node, box: bounds({ nodes: [{ ...node, parentId: null }], variables: scene.variables }, node.id),
  }))
  const x = Math.min(...items.map(({ box }) => box.x))
  const y = Math.min(...items.map(({ box }) => box.y))
  const width = Math.max(...items.map(({ box }) => box.x + box.width)) - x
  const height = Math.max(...items.map(({ box }) => box.y + box.height)) - y
  return { items, parentId, x, y, width, height }
}

export const alignment = ['left', 'center', 'right', 'top', 'middle', 'bottom'] as const
export function align(scene: Scene, ids: string[], mode: typeof alignment[number]) {
  const { items, x, y, width, height } = selection(scene, ids)
  return items.map(({ node, box }) => {
    switch (mode) {
      case 'left': return patch(node, { x: node.x + x - box.x })
      case 'center': return patch(node, { x: node.x + x - box.x + (width - box.width) / 2 })
      case 'right': return patch(node, { x: node.x + x - box.x + width - box.width })
      case 'top': return patch(node, { y: node.y + y - box.y })
      case 'middle': return patch(node, { y: node.y + y - box.y + (height - box.height) / 2 })
      case 'bottom': return patch(node, { y: node.y + y - box.y + height - box.height })
    }
  })
}

export function wrap(scene: Scene, ids: string[], name: string, type: 'frame' | 'component') {
  const { items, ...geometry } = selection(scene, ids)
  const wrapper = makeNode({ ...geometry, type, name, fill: '#00000000', orderKey: items[0].node.orderKey })
  const actions: Action[] = [{ kind: 'create', node: wrapper }]
  for (const { node } of items) {
    actions.push(patch(node, { parentId: wrapper.id, x: node.x - wrapper.x, y: node.y - wrapper.y }))
  }
  return { id: wrapper.id, actions }
}

/** 整棵子树先分配新 ID；外部组件引用保留，内部组件与实例覆盖键指向副本。 */
export function duplicate(scene: Scene, id: string, dx: number, dy: number) {
  const queue = select(scene, [id])
  const children = new Map<string | null, SceneNode[]>()
  for (const node of scene.nodes) {
    const siblings = children.get(node.parentId)
    if (siblings) siblings.push(node)
    else children.set(node.parentId, [node])
  }
  for (const node of queue) {
    for (const child of children.get(node.id) ?? []) {
      if (queue.length >= 500) throw new Error('一次最多复制 500 个节点')
      queue.push(child)
    }
  }
  const mapping = new Map(queue.map(node => [node.id, crypto.randomUUID()]))
  const mapped = (key: string) => mapping.get(key) ?? key
  const actions = queue.map((source): Action => {
    const copy = { ...source, id: mapped(source.id) }
    if (source.id === id) {
      copy.name += ' 副本'
      copy.x += dx
      copy.y += dy
      copy.orderKey = makeNode({ type: source.type, id: copy.id }).orderKey
    } else if (source.parentId) {
      copy.parentId = mapped(source.parentId)
    }
    if (source.componentId) copy.componentId = mapped(source.componentId)
    if (source.overrides) {
      copy.overrides = Object.fromEntries(Object.entries(source.overrides).map(([key, value]) => [mapped(key), value]))
    }
    return { kind: 'create', node: copy }
  })
  return { id: mapped(id), actions }
}
