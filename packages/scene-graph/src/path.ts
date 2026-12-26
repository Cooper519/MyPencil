import type { Point, SceneNode } from './types.ts'

type Edge = { from: number; to: number; a: Point; b: Point }

/** 写入和导出使用同一套语法；先拒绝无法显示或无法回写的路径，再提交到协作文档。 */
export function pathNetwork(path: string) {
  const tokens = path.match(/[A-Za-z]|[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:[eE][-+]?\d+)?|[^,\s]/g) ?? []
  const vertices: Point[] = [], edges: Edge[] = [], loops: number[][] = []
  const zero = { x: 0, y: 0 }
  let cursor = 0, current = -1, start = -1, edgeStart = 0
  let command = ''
  const coordinate = () => {
    const v = Number(tokens[cursor++])
    if (!Number.isFinite(Math.fround(v))) throw Error('钢笔路径坐标无效')
    return v
  }
  while (cursor < tokens.length) {
    if (vertices.length + edges.length >= 100_000) throw Error('钢笔路径过长')
    if (/^[a-z]$/i.test(tokens[cursor])) command = tokens[cursor++]
    const cmd = command.toUpperCase()
    const prev = vertices[current] ?? zero
    const base = cmd === command ? zero : prev
    const point = () => ({ x: base.x + coordinate(), y: base.y + coordinate() })
    if (cmd === 'M') {
      start = current = vertices.push(point()) - 1
      edgeStart = edges.length
      command = command === 'm' ? 'l' : 'L'
      continue
    }
    if (current < 0 || !['L','H','V','C','Q','Z'].includes(cmd)) {
      throw Error('钢笔路径支持 M、L、H、V、C、Q、Z')
    }
    if (cmd === 'Z') {
      if (current !== start) edges.push({ from: current, to: start, a: zero, b: zero })
      if (edgeStart !== edges.length) loops.push(Array.from({ length: edges.length - edgeStart }, (_, i) => edgeStart + i))
      edgeStart = edges.length
      current = start
      command = ''
      continue
    }
    const c1 = cmd === 'C' || cmd === 'Q' ? point() : undefined
    const c2 = cmd === 'C' ? point() : c1
    const end = cmd === 'H' ? { x: base.x + coordinate(), y: prev.y }
      : cmd === 'V' ? { x: prev.x, y: base.y + coordinate() } : point()
    const k = cmd === 'Q' ? 2 / 3 : 1
    const a = c1 ? { x: (c1.x - prev.x) * k, y: (c1.y - prev.y) * k } : zero
    const b = c2 ? { x: (c2.x - end.x) * k, y: (c2.y - end.y) * k } : zero
    const close = end.x === vertices[start].x && end.y === vertices[start].y && /^z$/i.test(tokens[cursor])
    const to = close ? start : vertices.push(end) - 1
    edges.push({ from: current, to, a, b })
    current = to
  }
  if (!edges.length) throw Error('钢笔路径缺少线段')
  return { vertices, edges, loops }
}

/** M/L/C 都是成对的绝对坐标，控制点与端点同倍率缩放。其他命令原样保留。 */
export function resizePath(n: SceneNode, patch: Partial<SceneNode>) {
  if (!n.path || /[^MLCZ0-9.,\s+-]/.test(n.path) || !n.width || !n.height) return
  const sx = (patch.width ?? n.width) / n.width
  const sy = (patch.height ?? n.height) / n.height
  const format = (value:number) => Math.round(value*100)/100
  let i = 0
  patch.path = n.path.replace(/[+-]?(?:\d+\.?\d*|\.\d+)/g, value =>
    String(format(Number(value) * (i++ % 2 ? sy : sx))))
}
