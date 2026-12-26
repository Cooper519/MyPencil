import { pathNetwork, type Point } from '@mypencil/scene-graph'

/** 将顺序连接的网络边还原为开放或闭合轮廓；歧路从新子路径开始。 */
export function readPath(data: Uint8Array, sx: number, sy: number): string {
  const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
  const nv = bytes.readUInt32LE(0), ne = bytes.readUInt32LE(4)
  if (12 + 12 * nv + 28 * ne > bytes.length || nv + ne > 100_000) throw Error('矢量网络超出范围')
  const point = (id: number, handle?: number) => {
    if (id >= nv) throw Error('矢量顶点不存在')
    const coords = [0, 4].map((off, axis) => {
      const v = bytes.readFloatLE(16 + id * 12 + off) + (handle ? bytes.readFloatLE(handle + off) : 0)
      const value = v * (axis ? sy : sx)
      if (!Number.isFinite(value)) throw Error('矢量坐标无效')
      return Number(value.toFixed(4))
    })
    return coords.join(' ')
  }
  const path: string[] = []
  let first = -1, prev = -1
  for (let i = 0; i < ne; i++) {
    const p = 12 + nv * 12 + 28 * i
    const from = bytes.readUInt32LE(p + 4), to = bytes.readUInt32LE(p + 16)
    if (from !== prev) {
      first = from
      path.push('M' + point(from))
    }
    if (bytes.readBigUInt64LE(p + 8) || bytes.readBigUInt64LE(p + 20)) {
      path.push('C' + point(from, p + 8), point(to, p + 20), point(to))
    } else if (to !== first) path.push('L' + point(to))
    if (to === first) path.push('Z')
    prev = to === first ? -1 : to
  }
  return path.join(' ')
}

/** 写入可编辑的 Kiwi vectorNetworkBlob，而非仅存已三角化的绘制缓存。 */
export function writePath(path: string): Uint8Array {
  const { vertices, edges, loops } = pathNetwork(path)
  const regionSize = loops.length ? 8 + loops.reduce((n, loop) => n + (loop.length + 1) * 4, 0) : 0
  const data = Buffer.alloc(12 + vertices.length * 12 + edges.length * 28 + regionSize)
  let offset = 0
  const int = (v: number) => { offset = data.writeUInt32LE(v, offset) }
  const pair = (v: Point) => {
    offset = data.writeFloatLE(v.x, offset)
    offset = data.writeFloatLE(v.y, offset)
  }
  int(vertices.length); int(edges.length); int(loops.length ? 1 : 0)
  for (const v of vertices) { int(0); pair(v) }
  for (const edge of edges) {
    int(0); int(edge.from); pair(edge.a); int(edge.to); pair(edge.b)
  }
  if (loops.length) {
    int(1); int(loops.length)
    for (const loop of loops) { int(loop.length); loop.forEach(int) }
  }
  return data
}
