import { compareNodes, makeNode, validateScene, type Scene, type SceneNode } from '@mypencil/scene-graph'
import { blankArchive, pack, unpack, type Archive } from './archive.ts'
import type { RecordData } from './kiwi.ts'
import { readPath, writePath } from './vector.ts'

const none = '#00000000'
const types = {
  rect: 'RECTANGLE', frame: 'FRAME', ellipse: 'ELLIPSE', text: 'TEXT',
  boolean: 'BOOLEAN_OPERATION', path: 'VECTOR', component: 'SYMBOL', instance: 'INSTANCE'
}
const operations = { union: 'UNION', subtract: 'SUBTRACT', intersect: 'INTERSECT', exclude: 'XOR' }
const styles = ['Thin', 'Extra Light', 'Light', 'Regular', 'Medium', 'Semi Bold', 'Bold', 'Extra Bold', 'Black']

function enumKey<T extends string>(map: Record<T, string>, v: unknown): T | undefined {
  return (Object.keys(map) as T[]).find(key => map[key] === v)
}
function record(v: unknown): RecordData {
  return v && typeof v === 'object' ? v as RecordData : {}
}
function records(v: unknown): RecordData[] {
  if (v === undefined) return []
  if (!Array.isArray(v) || !v.every(r => typeof r === 'object' && r !== null)) throw Error('Kiwi 记录数组无效')
  return v
}
function key(v: unknown) {
  const { sessionID, localID } = record(v)
  return typeof sessionID === 'number' && typeof localID === 'number' ? 'fig-' + sessionID + '-' + localID : ''
}
function num(v: unknown, fallback = 0) {
  return typeof v === 'number' ? v : fallback
}
function color(v: unknown, opacity = 1) {
  const { r, g, b, a } = record(v)
  const alpha = num(a, 1) * opacity
  return '#' + [r, g, b, ...(alpha === 1 ? [] : [alpha])].map(c =>
    Math.round(Math.min(1, Math.max(0, num(c))) * 255).toString(16).padStart(2, '0')).join('')
}
function rgba(hex: string) {
  const channel = (offset: number) => parseInt(hex.slice(offset, offset + 2), 16) / 255
  return { r: channel(1), g: channel(3), b: channel(5), a: hex.length === 9 ? channel(7) : 1 }
}
function solid(paints: unknown) {
  return records(paints).find(p => p.type === 'SOLID' && p.visible !== false)
}
function paintColor(p: RecordData | undefined) {
  return p ? color(p.color, num(p.opacity, 1)) : none
}
function paint(hex: string, guid?: unknown) {
  const { r, g, b, a } = rgba(hex)
  return [{
    type: 'SOLID', color: { r, g, b, a: 1 }, opacity: a, visible: true, blendMode: 'NORMAL',
    colorVar: guid ? { dataType: 'ALIAS', resolvedDataType: 'COLOR', value: { alias: { guid } } } : undefined
  }]
}

/** 只传输压缩包内的位图。键名永远不参与文件系统读取或远程请求。 */
function imageAssets(files: Archive['files']) {
  const result = new Map<string, Uint8Array>()
  for (const [path, bytes] of Object.entries(files)) {
    const name = /^images\/([a-zA-Z0-9_.-]{1,128})$/.exec(path)?.[1]
    if (!name || name === '.' || name === '..' || bytes.length < 12) continue
    const header = Buffer.from(bytes.buffer, bytes.byteOffset, 12)
    if (header.toString('hex', 0, 8) === '89504e470d0a1a0a' ||
        header.toString('hex', 0, 3) === 'ffd8ff' ||
        /^GIF8[79]a/.test(header.toString('latin1', 0, 6)) ||
        (header.toString('latin1', 0, 4) === 'RIFF' && header.toString('latin1', 8) === 'WEBP')) {
      result.set(name, bytes)
    }
  }
  return result
}

export function readImages(original: Uint8Array): Map<string, Uint8Array> {
  return imageAssets(unpack(original).files)
}

function imageFill(p: RecordData, assets: Map<string, Uint8Array>): SceneNode['image'] {
  const { hash, name } = record(p.image)
  const hex = hash instanceof Uint8Array && hash.length <= 64 ? Buffer.from(hash).toString('hex') : hash
  const key = typeof hex === 'string' && assets.has(hex) ? hex : name
  if (typeof key !== 'string' || !assets.has(key)) return
  const fit = p.imageScaleMode === 'FIT' ? 'contain' : p.imageScaleMode === 'STRETCH' ? 'stretch' : 'cover'
  return { key, fit, opacity: num(p.opacity, 1) }
}

/** Kiwi 保存的是图层到渐变空间的矩阵，逆变换得到两个相对端点。 */
function linearFill(p: RecordData): SceneNode['gradient'] {
  const source = records(p.stops)
  if (source.length < 2 || source.length > 128) return
  const t = record(p.transform)
  const a = num(t.m00, 1), b = num(t.m01), c = num(t.m10), d = num(t.m11, 1)
  const det = a * d - b * c
  if (Math.abs(det) < 1e-12) return
  const point = (u: number) => {
    const x = u - num(t.m02), y = 0.5 - num(t.m12)
    return { x: (d * x - b * y) / det, y: (a * y - c * x) / det }
  }
  const stops = source.map(s => ({
    offset: Math.max(0, Math.min(1, num(s.position))),
    color: color(s.color, num(p.opacity, 1))
  })).sort((left, right) => left.offset - right.offset)
  return { start: point(0), end: point(1), stops }
}

function linearPaint(gradient: NonNullable<SceneNode['gradient']>, width: number, height: number) {
  const { start, end, stops } = gradient
  const dx = end.x - start.x, dy = end.y - start.y
  const xx = (width || 1) ** 2, yy = (height || 1) ** 2
  const length = dx * dx * xx + dy * dy * yy
  const unit = dx * dx + dy * dy
  if (unit < 1e-12) throw Error('线性渐变端点不能重合')
  const m00 = dx * xx / length, m01 = dy * yy / length, m10 = -dy / unit, m11 = dx / unit
  return {
    type: 'GRADIENT_LINEAR', visible: true, opacity: 1, blendMode: 'NORMAL',
    transform: { m00, m01, m02: -m00 * start.x - m01 * start.y,
      m10, m11, m12: 0.5 - m10 * start.x - m11 * start.y },
    stops: stops.map(stop => ({ position: stop.offset, color: rgba(stop.color) }))
  }
}

/** 首个可见画布是编辑区。其余画布、未知字段和资源随原件保留，不写入 Y.Doc。 */
function project(archive: Archive) {
  const rows = records(archive.message.nodeChanges)
  const blobs = records(archive.message.blobs)
  const assets = imageAssets(archive.files)
  const page = rows.find(row => row.type === 'CANVAS' && row.internalOnly !== true && row.visible !== false)
  if (!page || !key(page.guid)) throw Error('找不到可编辑画布')
  const raw = new Map<string, RecordData>()
  const children = new Map<string, string[]>()
  const variables: Record<string, string> = Object.create(null)
  const variableRows = new Map<string, RecordData>()
  const emptyColors = new Map<string, RecordData>()
  const variableNames = new Map<string, string>()
  const overrideIds = new Map<string, string>()
  for (const row of rows) {
    const id = key(row.guid)
    if (!id || row.phase === 'REMOVED') continue
    if (raw.has(id)) throw Error('重复的 Kiwi 节点 GUID')
    raw.set(id, row)
    const parent = key(record(row.parentIndex).guid)
    const list = children.get(parent) ?? []
    list.push(id)
    children.set(parent, list)
    if (row.overrideKey) overrideIds.set(key(row.overrideKey), id)
    if (row.type !== 'VARIABLE' || row.variableResolvedType !== 'COLOR' || !row.name) continue
    const mode = records(record(row.variableDataValues).entries)[0]
    const value = record(record(mode?.variableData).value).colorValue
    const name = String(row.name)
    if (name.length > 256 || variableRows.has(name) || /[\x00-\x1f]|^(?:__proto__|constructor|prototype)$/.test(name)) continue
    // 空模式不伪造颜色，也不当作已删除变量；显式设置同名颜色时可修复原引用。
    if (!mode?.variableData) emptyColors.set(name, row)
    if (!value) continue
    variables[name] = color(value)
    variableRows.set(name, row)
    variableNames.set(id, name)
    if (typeof row.key === 'string') variableNames.set('asset:' + row.key, name)
  }

  const selected = new Set(children.get(key(page.guid)) ?? [])
  const library = new Set<string>()
  for (const id of selected) {
    for (const child of children.get(id) ?? []) selected.add(child)
    const symbol = key(record(raw.get(id)?.symbolData).symbolID)
    if (symbol && !selected.has(symbol) && raw.get(symbol)?.type === 'SYMBOL') {
      library.add(symbol)
      selected.add(symbol)
    }
  }
  const nodes: SceneNode[] = []
  let pathBytes = 0
  for (const id of selected) {
    const row = raw.get(id)
    if (!row) continue
    const parent = key(record(row.parentIndex).guid)
    if (selected.has(parent) || parent === key(page.guid)) library.delete(id)
    const size = record(row.size), matrix = record(row.transform)
    const width = num(size.x, num(row.width)), height = num(size.y, num(row.height))
    const rad = Math.atan2(num(matrix.m10), num(matrix.m00, 1))
    const cos = Math.cos(rad), sin = Math.sin(rad)
    const paints = records(row.fillPaints ?? row.backgroundPaints)
    const first = paints.find(p => p.visible !== false)
    const image = first?.type === 'IMAGE' ? imageFill(first, assets) : undefined
    const gradient = first?.type === 'GRADIENT_LINEAR' ? linearFill(first) : undefined
    const fill = image || gradient ? undefined : solid(paints)
    const alias = record(record(record(fill?.colorVar).value).alias)
    const variable = variableNames.get(key(alias.guid) || 'asset:' + String(record(alias.assetRef).key))
    const shadow = records(row.effects).find(e => e.type === 'DROP_SHADOW' && e.visible !== false)
    const style = String(record(row.fontName).style ?? '').replace(/italic|\s/gi, '').toLowerCase()
    const fontWeight = (styles.findIndex(s => s.toLowerCase().replace(' ', '') === style) + 1) * 100 || 400
    const symbol = record(row.symbolData), componentId = key(symbol.symbolID)
    let type = enumKey(types, row.type) ?? (row.type === 'ROUNDED_RECTANGLE' ? 'rect' : 'frame')
    if (type === 'instance' && raw.get(componentId)?.type !== 'SYMBOL') type = 'frame'
    const overrides: NonNullable<SceneNode['overrides']> = {}
    if (type === 'instance') {
      for (const patch of records(symbol.symbolOverrides)) {
        const target = key(records(record(patch.guidPath).guids).at(-1))
        if (!target) continue
        const text = record(patch.textData).characters
        const properties = {
          ...(typeof text === 'string' && { text }),
          ...(Array.isArray(patch.fillPaints) && { fill: paintColor(solid(patch.fillPaints)) }),
          ...(typeof patch.visible === 'boolean' && { visible: patch.visible })
        }
        if (Object.keys(properties).length) overrides[overrideIds.get(target) ?? target] = properties
      }
    }
    let path = ''
    if (type === 'path') {
      const data = record(row.vectorData), normalized = record(data.normalizedSize)
      const blob = blobs[num(data.vectorNetworkBlob, -1)]?.bytes
      if (blob instanceof Uint8Array) {
        pathBytes += blob.length
        if (pathBytes > 32 * 1024 * 1024) throw Error('路径总量过大')
        path = readPath(blob, normalized.x ? width / num(normalized.x) : 1, normalized.y ? height / num(normalized.y) : 1)
      }
    }
    const padding = num(row.stackHorizontalPadding, num(row.stackPadding))
    nodes.push(makeNode({
      id, type, parentId: selected.has(parent) ? parent : null, name: String(row.name ?? type),
      orderKey: String(record(row.parentIndex).position || '!'),
      // Kiwi 变换绕左上角；编辑器存储绕中心旋转前的局部位置。
      x: num(matrix.m02) + ((cos - 1) * width - sin * height) / 2,
      y: num(matrix.m12) + (sin * width + (cos - 1) * height) / 2,
      width, height, rotation: rad * 180 / Math.PI, opacity: num(row.opacity, 1),
      visible: row.visible !== false && !library.has(id), locked: row.locked === true,
      fill: paintColor(fill), stroke: paintColor(solid(row.strokePaints)), strokeWidth: num(row.strokeWeight),
      radius: num(row.cornerRadius, num(row.rectangleTopLeftCornerRadius)),
      text: String(record(row.textData).characters ?? ''), fontSize: num(row.fontSize) || 16, fontWeight,
      padding: Math.max(0, padding), gap: Math.max(0, num(row.stackSpacing, 8)),
      ...(shadow && { shadow: { x: num(record(shadow.offset).x), y: num(record(shadow.offset).y),
        blur: num(shadow.radius), color: color(shadow.color) } }),
      ...(row.stackMode === 'HORIZONTAL' && { layout: 'row' }),
      ...(row.stackMode === 'VERTICAL' && { layout: 'column' }),
      ...(image && { image }),
      ...(gradient && { gradient }),
      ...(variable && { fillVariable: variable }),
      ...(path && { path }),
      ...(type === 'boolean' && { operation: enumKey(operations, row.booleanOperation) ?? 'union' }),
      ...(type === 'instance' && { componentId, overrides })
    }))
  }
  return { scene: validateScene({ nodes, variables }), raw, page, library, variableRows, emptyColors, rows, blobs, assets }
}

export function readFig(data: Uint8Array): Scene {
  const scene = project(unpack(data)).scene
  console.info(new Date().toISOString(), '读取 .fig', data.length, '字节，图层', scene.nodes.length)
  return scene
}

/** 新变量放在隐藏画布的单模式集合；现有变量只改已投影的模式。 */
function writeVariables(scene: Scene, source: ReturnType<typeof project>, allocate: () => RecordData) {
  const { variableRows, rows, page } = source
  const ids = new Map<string, unknown>()
  let collection: { canvas: unknown; set: unknown; mode: unknown } | undefined
  for (const [name, hex] of Object.entries(scene.variables)) {
    const row = variableRows.get(name) ?? source.emptyColors.get(name)
    const value = { colorValue: rgba(hex) }
    const variableData = { value, dataType: 'COLOR', resolvedDataType: 'COLOR' }
    if (row) {
      const entries = records(record(row.variableDataValues).entries)
      const entry = entries[0]
      if (entry?.variableData) {
        if (source.scene.variables[name] !== hex) record(entry.variableData).value = value
        ids.set(name, row.guid)
        continue
      }
      // 优先保留原模式；连集合模式也缺失时不臆造 GUID，沿用下方新增变量路径。
      const set = source.raw.get(key(record(row.variableSetID).guid))
      const modeID = entry?.modeID ?? records(set?.variableSetModes)[0]?.id
      if (key(modeID)) {
        entries[0] = { ...entry, modeID, variableData }
        row.variableDataValues = { ...record(row.variableDataValues), entries }
        ids.set(name, row.guid)
        continue
      }
    }
    if (!collection) {
      const internal = rows.find(r => r.type === 'CANVAS' && r.internalOnly === true)
      const canvas = internal?.guid ?? allocate()
      const set = allocate(), mode = allocate()
      if (!internal) rows.push({
        type: 'CANVAS', name: '内部资源', guid: canvas, phase: 'CREATED', visible: false, internalOnly: true,
        parentIndex: { guid: record(page.parentIndex).guid, position: '~' }
      })
      rows.push({
        type: 'VARIABLE_SET', name: 'MyPencil', guid: set, phase: 'CREATED',
        parentIndex: { guid: canvas, position: '!' }, variableSetModes: [{ id: mode, name: '默认', sortPosition: '!' }]
      })
      collection = { canvas, set, mode }
    }
    const guid = allocate()
    ids.set(name, guid)
    const position = 'V' + String(ids.size).padStart(6, '0')
    rows.push({
      type: 'VARIABLE', name, guid, phase: 'CREATED', parentIndex: { guid: collection.canvas, position },
      variableSetID: { guid: collection.set }, sortPosition: position, variableResolvedType: 'COLOR',
      variableDataValues: { entries: [{ modeID: collection.mode, variableData }] }
    })
  }
  return ids
}

function transform(node: SceneNode) {
  const { x, y, rotation, width, height } = node
  const rad = rotation * Math.PI / 180
  const cos = Math.cos(rad), sin = Math.sin(rad)
  return {
    m00: cos, m01: -sin, m02: x - ((cos - 1) * width - sin * height) / 2,
    m10: sin, m11: cos, m12: y - (sin * width + (cos - 1) * height) / 2
  }
}

/** 对原件进行字段级修改。其余页面、资源、富文本和未建模的字段不由简化模型重建。 */
export function writeFig(input: Scene, original?: Uint8Array): Uint8Array {
  const scene = validateScene(input)
  const archive = original ? unpack(original) : blankArchive()
  const source = project(archive)
  const { rows, raw, page, blobs, library } = source
  const before = new Map(source.scene.nodes.map(n => [n.id, n]))
  const sessions = new Set(rows.map(row => record(row.guid).sessionID))
  let sessionID = 1, localID = 0
  while (sessions.has(sessionID)) sessionID++
  const allocate = () => ({ sessionID, localID: ++localID })
  const ids = new Map(scene.nodes.map(n => [n.id, before.has(n.id) ? raw.get(n.id)?.guid : allocate()]))
  const vars = writeVariables(scene, source, allocate)
  const removed = new Set([...before.keys()].filter(id => !ids.has(id)))
  for (const [name, row] of source.variableRows) if (!vars.has(name)) removed.add(key(row.guid))
  const sorted = scene.nodes.slice().sort(compareNodes)
  const reindex = new Set<string | null>()
  const prevKey = new Map<string | null, string>()
  for (const n of sorted) {
    if (prevKey.get(n.parentId) === n.orderKey || /[^ -~]/.test(n.orderKey)) reindex.add(n.parentId)
    prevKey.set(n.parentId, n.orderKey)
  }
  for (const [idx, n] of sorted.entries()) {
    const old = before.get(n.id)
    const row: RecordData = old ? { ...raw.get(n.id) } : { guid: ids.get(n.id), phase: 'CREATED' }
    const changed = (...keys: (keyof SceneNode)[]) => !old || keys.some(k => n[k] !== old[k])
    if (changed('type')) row.type = types[n.type]
    if (!library.has(n.id) || n.parentId !== null) {
      const position = reindex.has(n.parentId) ? String(idx).padStart(6, '0') : n.orderKey
      row.parentIndex = { guid: n.parentId ? ids.get(n.parentId) : page.guid, position }
    }
    for (const prop of ['name', 'visible', 'locked', 'opacity'] as const) if (changed(prop)) row[prop] = n[prop]
    if (changed('x', 'y', 'width', 'height', 'rotation')) row.transform = transform(n)
    if (changed('width', 'height')) {
      row.size = { x: n.width, y: n.height }
      if ('width' in row) row.width = n.width
      if ('height' in row) row.height = n.height
      delete row.derivedLayoutData
    }
    const mediaChanged = JSON.stringify(n.image) !== JSON.stringify(old?.image) ||
      JSON.stringify(n.gradient) !== JSON.stringify(old?.gradient)
    if (mediaChanged || changed('fill', 'fillVariable') || (n.fillVariable && source.scene.variables[n.fillVariable] !== scene.variables[n.fillVariable])) {
      const ref = n.fillVariable ? vars.get(n.fillVariable) : undefined
      if (n.image) {
        const { key, opacity, fit } = n.image
        if (!source.assets.has(key)) throw Error('原件缺少图片：' + key)
        const image = /^(?:[a-f0-9]{2})+$/.test(key) ? { hash: Buffer.from(key, 'hex') } : { name: key }
        const imageScaleMode = { cover: 'FILL', contain: 'FIT', stretch: 'STRETCH' }[fit]
        row.fillPaints = [{ type: 'IMAGE', visible: true, opacity, blendMode: 'NORMAL', image, imageScaleMode }]
      } else if (n.gradient) row.fillPaints = [linearPaint(n.gradient, n.width, n.height)]
      else row.fillPaints = paint(n.fillVariable ? scene.variables[n.fillVariable] ?? n.fill : n.fill, ref)
      delete row.backgroundPaints
      delete row.styleIdForFill
    }
    if (changed('stroke')) row.strokePaints = paint(n.stroke)
    if (changed('strokeWidth')) row.strokeWeight = n.strokeWidth
    if (changed('radius')) {
      row.cornerRadius = n.radius
      if (row.rectangleCornerRadiiIndependent) row.rectangleCornerRadiiIndependent = false
    }
    if (JSON.stringify(n.shadow) !== JSON.stringify(old?.shadow)) {
      const effects = records(row.effects).filter(e => e.type !== 'DROP_SHADOW' || e.visible === false)
      if (n.shadow) {
        const { x, y, blur, color: hex } = n.shadow
        effects.push({ type: 'DROP_SHADOW', offset: { x, y }, radius: blur, color: rgba(hex), visible: true, blendMode: 'NORMAL' })
      }
      row.effects = effects
    }
    if (n.type === 'text') {
      if (changed('text', 'width', 'height', 'fontSize', 'fontWeight')) delete row.derivedTextData
      if (changed('text')) row.textData = { characters: n.text }
      if (changed('fontSize')) row.fontSize = n.fontSize
      if (changed('fontWeight')) {
        const style = styles[Math.min(8, Math.max(0, Math.round(n.fontWeight / 100) - 1))]
        row.fontName = { family: record(row.fontName).family ?? 'Inter', style, postscript: '' }
      }
    }
    if (n.type === 'path' && changed('path')) {
      if (!n.path) throw Error('没有可导出的钢笔路径：' + n.name)
      const vectorNetworkBlob = blobs.push({ bytes: writePath(n.path) }) - 1
      row.vectorData = { vectorNetworkBlob, normalizedSize: row.size }
      delete row.fillGeometry
      delete row.strokeGeometry
    }
    if (n.type === 'boolean' && changed('operation')) row.booleanOperation = operations[n.operation ?? 'union']
    if ((n.layout || old?.layout) && changed('layout', 'gap', 'padding')) {
      row.stackMode = n.layout === 'row' ? 'HORIZONTAL' : n.layout ? 'VERTICAL' : 'NONE'
      row.stackSpacing = n.gap
      row.stackHorizontalPadding = row.stackVerticalPadding = row.stackPaddingRight = row.stackPaddingBottom = n.padding
      row.stackPrimarySizing = row.stackCounterSizing = 'FIXED'
    }
    if (n.type === 'instance' && (changed('componentId') || JSON.stringify(old?.overrides) !== JSON.stringify(n.overrides))) {
      const patches = Object.entries(n.overrides ?? {}).map(([id, v]) => {
        const target = raw.get(id)?.overrideKey ?? ids.get(id)
        if (!target) throw Error('组件覆盖指向未知节点：' + id)
        return {
          guidPath: { guids: [target] }, visible: v.visible, fillPaints: v.fill ? paint(v.fill) : undefined,
          textData: v.text === undefined ? undefined : { characters: v.text }
        }
      })
      row.symbolData = { symbolID: ids.get(n.componentId ?? ''), symbolOverrides: patches, uniformScaleFactor: 1 }
      delete row.derivedSymbolData
    }
    if (old) raw.set(n.id, row)
    else rows.push(row)
  }
  archive.message.blobs = blobs
  archive.message.nodeChanges = rows.filter(row => !removed.has(key(row.guid))).map(row => {
    const id = key(row.guid)
    return before.has(id) ? raw.get(id) : row
  })
  delete archive.message.encodedOffsetsIndex
  const result = pack(archive)
  console.info(new Date().toISOString(), '写入 .fig', result.length, '字节，图层', scene.nodes.length)
  return result
}
