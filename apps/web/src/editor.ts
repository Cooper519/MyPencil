import { bounds, boundsMap, children, makeNode } from '@mypencil/scene-graph'
import type { Action, Bounds, NodeType, Point, Scene, SceneNode } from '@mypencil/scene-graph'

export const label: Record<NodeType, string> = {
  frame: '画板', rect: '矩形', ellipse: '椭圆', text: '文字', path: '路径',
  component: '组件', instance: '实例', boolean: '布尔组',
}
export const operations = { union: '联合', subtract: '减去顶层', intersect: '相交', exclude: '排除重叠' }
export const tools = {
  select: '选择 V', hand: '抓手 H', frame: '画板 F', rect: '矩形 R',
  ellipse: '椭圆 O', path: '钢笔 P', text: '文字 T', ruler: '测量 M',
}
export type Tool = keyof typeof tools
export type Change = (actions: Action[], select?: string[]) => void
export const format = (n: number) => Math.round(n * 100) / 100
export function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}
export function update(id: string, patch: Partial<SceneNode>): Action {
  return { kind: 'update', id, patch }
}

/** 框选、视口居中和布尔分组共用同一包围盒。 */
export function envelope(items: Bounds[]): Bounds {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
  for (const b of items) {
    left = Math.min(left, b.x)
    top = Math.min(top, b.y)
    right = Math.max(right, b.x + b.width)
    bottom = Math.max(bottom, b.y + b.height)
  }
  return { x: left, y: top, width: right - left, height: bottom - top }
}
export function box(scene: Scene, nodes: SceneNode[]) {
  if (nodes.length === 1) return bounds(scene,nodes[0].id)
  const boxes = boundsMap(scene)
  return envelope(nodes.flatMap(n => boxes.get(n.id) ?? []))
}
export function rect(a: Point, b: Point): Bounds {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) }
}
export function ancestors(scene: Scene, id: string) {
  const trail: SceneNode[] = []
  let current = scene.nodes.find(n => n.id === id)
  while (current) {
    trail.push(current)
    const parent = current.parentId
    current = scene.nodes.find(n => n.id === parent)
  }
  return trail
}

/** 只移动选区内的根节点，父子同时命中时避免重复变换。 */
export function roots(scene: Scene, ids: string[]) {
  const selected = new Set(ids)
  const parents = new Map(scene.nodes.map(n => [n.id,n.parentId]))
  return scene.nodes.filter(n => {
    if (!selected.has(n.id)) return false
    for (let parent = n.parentId; parent; parent = parents.get(parent) ?? null)
      if (selected.has(parent)) return false
    return true
  })
}

export function duplicate(scene: Scene, selected: SceneNode[], commit: Change) {
  const actions: Action[] = []
  function copy(source: SceneNode, parentId: string | null, root: boolean): string {
    const id = crypto.randomUUID()
    const clone = makeNode({
      ...source, id, parentId,
      orderKey: root ? Date.now() + '-' + id : source.orderKey,
      x: source.x + (root ? 20 : 0), y: source.y + (root ? 20 : 0),
    })
    actions.push({ kind: 'create', node: clone })
    for (const child of children(scene, source.id)) copy(child, clone.id, false)
    return clone.id
  }
  commit(actions, selected.map(n => copy(n, n.parentId, true)))
}

/** 拖出的是出射控制点，入射控制点取关于锚点的镜像。 */
export type Anchor = Point & { handle?: Point }
export function incoming(p: Anchor): Point {
  return p.handle ? { x:2*p.x-p.handle.x, y:2*p.y-p.handle.y } : p
}

/** 根据三次贝塞尔导数求曲线的真实极值，避免把控制柄也算进选框。 */
function extrema(p: number, a: number, b: number, q: number) {
  const A = -p + 3*a - 3*b + q, B = 2*(p-2*a+b), C = a-p
  const d = Math.sqrt(B*B-4*A*C)
  const roots = Math.abs(A) < 1e-9 ? [-C/B] : [(-B+d)/(2*A),(-B-d)/(2*A)]
  return roots.filter(t=>t>0 && t<1).map(t=>{
    const s = 1-t
    return p*s*s*s + 3*a*s*s*t + 3*b*s*t*t + q*t*t*t
  })
}

/** 预览和落盘共用 M/L/C/Z，闭合段也保留首尾两端控制柄。 */
export function penGeometry(points: Anchor[], closed: boolean) {
  const first = points[0]
  if (!first) throw new Error('路径至少需要一个锚点')
  let x=first.x, y=first.y, right=x, bottom=y
  const segments = [{ command:'M', coords:[first as Point] }]
  for (let i=1; i<points.length + Number(closed); i++) {
    const prev = points[i-1], next = points[i] ?? first
    const a = prev.handle ?? prev, b = incoming(next)
    const curve = Boolean(prev.handle || next.handle)
    if (curve) segments.push({ command:'C', coords:[a,b,next] })
    else if (i<points.length) segments.push({ command:'L', coords:[next] })
    const xs = curve ? extrema(prev.x,a.x,b.x,next.x) : []
    const ys = curve ? extrema(prev.y,a.y,b.y,next.y) : []
    x = Math.min(x,next.x,...xs)
    y = Math.min(y,next.y,...ys)
    right = Math.max(right,next.x,...xs)
    bottom = Math.max(bottom,next.y,...ys)
  }
  const path = segments.map(s => s.command + s.coords.map(p =>
    format(p.x-x)+' '+format(p.y-y)).join(' ')).join(' ') + (closed ? ' Z' : '')
  return { x, y, width:right-x || 1, height:bottom-y || 1, path }
}

export { resizePath } from '@mypencil/scene-graph'

/** 以第一个选中图形的样式作为布尔组样式，保持原有子节点堆叠顺序。 */
export function combine(selected: SceneNode[], operation: keyof typeof operations, commit: Change) {
  const first = selected[0]
  const group = makeNode({
    type: 'boolean', name: operations[operation], operation, fill: first.fill,
    parentId: first.parentId, ...envelope(selected),
  })
  commit([{ kind: 'create', node: group }, ...selected.map(n =>
    update(n.id, { parentId: group.id, x: n.x - group.x, y: n.y - group.y })
  )], [group.id])
}
