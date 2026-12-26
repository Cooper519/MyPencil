import { computeLayout, LayoutNode } from '@open-pencil/taffy'
import { combine, compareNodes, identity, nodeBounds, resolveScene,
  type Matrix, type Scene, type SceneNode } from '@mypencil/scene-graph'

export type Layers = Map<string | null, SceneNode[]>
export interface PreparedScene { scene: Scene; layers: Layers }

/** 每个布局容器的尺寸固定。将大小独立的容器并排装入同一批次，单次跨越 WASM 边界。 */
export function prepare(input: Scene): PreparedScene {
  const resolved = resolveScene(input)
  const layers: Layers = new Map()
  // resolveScene 已生成显示副本，只在副本上设置布局坐标。
  const nodes = resolved.nodes
  for (const node of nodes) {
    const group = layers.get(node.parentId)
    if (group) group.push(node)
    else layers.set(node.parentId, [node])
  }
  for (const siblings of layers.values()) siblings.sort(compareNodes)
  const batch = new LayoutNode({ width: 0, height: 0 })
  const boxes = new Map<SceneNode, LayoutNode>()
  for (const node of nodes) {
    if (!node.layout) continue
    const { padding: p, width, height, gap } = node
    const group = new LayoutNode({
      position: 'absolute', width, height, flexDirection: node.layout,
      padding: { left: p, top: p, right: p, bottom: p }, rowGap: gap, columnGap: gap
    })
    batch.append(group)
    for (const child of layers.get(node.id) ?? []) {
      if (!child.visible) continue
      const box = new LayoutNode({ width: child.width, height: child.height, flexShrink: 0 })
      group.append(box)
      boxes.set(child, box)
    }
  }
  if (boxes.size) {
    computeLayout(batch)
    for (const [node, { layout }] of boxes) {
      node.x = layout.left
      node.y = layout.top
    }
  }
  return { layers, scene: resolved }
}

/** 不把相机缩放、背景、协作标记或隐藏图层计入导出。阴影预留约三倍标准差。 */
export function exportBounds({ layers }: PreparedScene) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
  function visit(parentId: string | null, parent: Matrix, inset: number) {
    for (const n of layers.get(parentId) ?? []) {
      if (!n.visible || !n.opacity) continue
      const matrix = combine(parent, n)
      const b = nodeBounds(n, matrix)
      const s = n.shadow
      const shadow = inset + (s ? s.blur * 1.5 + Math.hypot(s.x, s.y) : 0)
      const padding = shadow + (n.stroke.endsWith('00') && n.stroke.length === 9 ? 0 : n.strokeWidth / 2)
      left = Math.min(left, b.x - padding)
      top = Math.min(top, b.y - padding)
      right = Math.max(right, b.x + b.width + padding)
      bottom = Math.max(bottom, b.y + b.height + padding)
      if (n.type !== 'boolean' && n.type !== 'frame') visit(n.id, matrix, shadow)
    }
  }
  visit(null, identity, 0)
  if (!Number.isFinite(left)) throw new Error('没有可导出的可见图层')
  const x = Math.floor(left), y = Math.floor(top)
  const width = Math.ceil(right) - x, height = Math.ceil(bottom) - y
  if (width > 8192 || height > 8192 || width * height > 16_777_216) {
    throw new Error('导出范围过大，请将画稿控制在单边 8192 像素、总计 16 兆像素内')
  }
  return { x, y, width, height }
}
