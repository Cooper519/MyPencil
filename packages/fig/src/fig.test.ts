import assert from 'node:assert/strict'
import { test } from 'node:test'
import { deflateRawSync, zstdDecompressSync } from 'node:zlib'
import { unzipSync, zipSync } from 'fflate'
import { makeNode, type Scene } from '@mypencil/scene-graph'
import { pack, unpack } from './archive.ts'
import { readFig, readImages, writeFig } from './index.ts'
import { Kiwi, type RecordData } from './kiwi.ts'

function design(): Scene {
  return {
    variables: { 品牌色: '#3377aa' },
    nodes: [
      makeNode({ type: 'component', id: 'c', orderKey: '1', layout: 'row', padding: 10, gap: 12 }),
      makeNode({ type: 'text', id: 't', parentId: 'c', orderKey: '1', text: '标题 🎨', fontSize: 14, fontWeight: 600 }),
      makeNode({ type: 'instance', componentId: 'c', orderKey: '2', overrides: { t: { text: '正文', visible: true } } }),
      makeNode({ type: 'rect', orderKey: '3', fillVariable: '品牌色', x: 12, y: -2, width: 48, height: 90,
        rotation: 35, stroke: '#fe333388', strokeWidth: 1, radius: 6, shadow: { x: -1, y: 3, blur: 5, color: '#03051033' } }),
      makeNode({ type: 'path', orderKey: '4', path: 'M0 0 L30 0 C35 0 35 20 30 20 L0 20 Z' }),
      makeNode({ type: 'boolean', orderKey: '5', operation: 'subtract' })
    ]
  }
}

test('ZIP 里是真实 fig-kiwi、内嵌 schema 和 Zstd；读回局部几何、样式和引用', () => {
  const zipped = writeFig(design())
  const bytes = Buffer.from(unzipSync(zipped)['canvas.fig'])
  assert.equal(bytes.subarray(0, 8).toString(), 'fig-kiwi')
  const start = 16 + bytes.readUInt32LE(12)
  assert.equal(bytes.readUInt32LE(start + 4), 0xfd2fb528)
  const scene = readFig(zipped)
  const by = (name: string) => scene.nodes.find(n => n.type === name)
  assert.equal(by('component')?.layout, 'row')
  assert.equal(by('component')?.padding, 10)
  assert.equal(by('text')?.parentId, by('component')?.id)
  assert.equal(by('text')?.text, '标题 🎨')
  assert.equal(by('text')?.fontWeight, 600)
  assert.equal(by('instance')?.componentId, by('component')?.id)
  assert.equal(by('instance')?.overrides?.[by('text')?.id ?? '']?.text, '正文')
  const rect = by('rect')
  assert.ok(rect)
  assert.ok(Math.abs(rect.x - 12) < 0.00001 && Math.abs(rect.y + 2) < 0.00001 && Math.abs(rect.rotation - 35) < 0.00001)
  assert.equal(rect.fillVariable, '品牌色')
  assert.equal(rect.fill, '#3377aa')
  assert.equal(rect.stroke, '#fe333388')
  assert.deepEqual(rect.shadow, { x: -1, y: 3, blur: 5, color: '#03051033' })
  assert.equal(by('path')?.path, 'M0 0 L30 0 C35 0 35 20 30 20 L0 20 Z')
  assert.equal(by('boolean')?.operation, 'subtract')

  const compressed = deflateRawSync(zstdDecompressSync(bytes.subarray(start + 4)))
  const legacy = Buffer.concat([bytes.subarray(0, start + 4), compressed])
  legacy.writeUInt32LE(compressed.length, start)
  assert.deepEqual(readFig(legacy), scene)
})

test('改图后按原件回写：保留其他画布、未建模字段、附加块和图片，删除只作用于当前图层', () => {
  const archive = unpack(writeFig(design()))
  const rows = archive.message.nodeChanges as RecordData[]
  const text = rows.find(row => row.type === 'TEXT')
  assert.ok(text)
  text.description = '工作流外的字段'
  rows.push({ type: 'CANVAS', guid: { sessionID: 9, localID: 1 }, name: '其他画布', visible: true })
  archive.files['images/test'] = Uint8Array.of(1, 2, 3)
  archive.trailer = Uint8Array.of(1, 0, 0, 0, 9)
  const original = pack(archive)
  const scene = readFig(original)
  const label = scene.nodes.find(n => n.type === 'text')
  assert.ok(label)
  label.text = '更新后的标题'
  scene.variables.品牌色 = '#ff0011'
  scene.nodes = scene.nodes.filter(n => n.type !== 'path')
  scene.nodes.push(makeNode({ type: 'ellipse', name: '新增' }))
  const edited = writeFig(scene, original)
  const output = unpack(edited)
  const next = output.message.nodeChanges as RecordData[]
  assert.equal(next.find(r => r.type === 'TEXT')?.description, text.description)
  assert.ok(next.some(r => r.name === '其他画布'))
  assert.deepEqual([...output.files['images/test']], [1, 2, 3])
  assert.deepEqual([...(output.trailer ?? [])], [...archive.trailer])
  const restored = readFig(edited)
  assert.equal(restored.nodes.find(n => n.id === label.id)?.text, label.text)
  assert.equal(restored.nodes.find(n => n.type === 'rect')?.fill, '#ff0011')
  assert.ok(!restored.nodes.some(n => n.type === 'path') && restored.nodes.some(n => n.name === '新增'))
})

test('颜色变量缺失首模式或 variableData：回写复用原 GUID 和模式，不生成同名变量', () => {
  const archive = unpack(writeFig(design()))
  const row = (archive.message.nodeChanges as RecordData[]).find(r => r.type === 'VARIABLE')
  assert.ok(row)
  const { entries } = row.variableDataValues as { entries: RecordData[] }
  const modeID = entries[0].modeID
  for (const values of [{}, { entries: [] }, { entries: [{ modeID }] }]) {
    row.variableDataValues = values
    const original = pack(archive)
    const scene = readFig(original)
    assert.equal(scene.variables.品牌色, undefined)
    scene.variables.品牌色 = '#996633'
    const output = writeFig(scene, original)
    const rows = unpack(output).message.nodeChanges as RecordData[]
    const colors = rows.filter(r => r.type === 'VARIABLE' && r.name === '品牌色')
    assert.equal(colors.length, 1)
    assert.deepEqual(colors[0].guid, row.guid)
    assert.deepEqual((colors[0].variableDataValues as { entries: RecordData[] }).entries[0].modeID, modeID)
    const restored = readFig(output)
    assert.equal(restored.variables.品牌色, '#996633')
    assert.equal(restored.nodes.find(n => n.type === 'rect')?.fillVariable, '品牌色')
  }
})

test('外部 .fig 中的负间距按零导入，未编辑的布局保留原件值', () => {
  const archive = unpack(writeFig(design()))
  const row = (archive.message.nodeChanges as RecordData[]).find(r => r.type === 'SYMBOL')
  assert.ok(row)
  row.stackSpacing = -6
  const original = pack(archive)
  const scene = readFig(original)
  assert.equal(scene.nodes.find(n => n.type === 'component')?.gap, 0)
  const rows = unpack(writeFig(scene, original)).message.nodeChanges as RecordData[]
  assert.equal(rows.find(r => r.type === 'SYMBOL')?.stackSpacing, -6)
})

test('拒绝非设计文件、截断数据、不安全 ZIP 路径、畸形 schema 和非法路径指令', () => {
  assert.throws(() => readFig(Buffer.from('{"nodes":[]}')), /fig-kiwi/)
  const broken = Buffer.alloc(24)
  broken.write('fig-kiwi')
  broken.writeUInt32LE(0xffffffff, 12)
  assert.throws(() => readFig(broken), /块长度/)
  assert.throws(() => readFig(zipSync({ '../x': Uint8Array.of(0) })), /ZIP/)
  assert.throws(() => new Kiwi(Buffer.from([255, 255, 255, 255, 255])), /Kiwi/)
  assert.throws(() => writeFig({ nodes: [makeNode({ type: 'path', path: 'M0 0 A1 1 1 1 0 1 2' })], variables: {} }), /钢笔/)
})

test('首层图片只绑定当前原件内的位图，换稿或改为纯色后不沿用旧引用', () => {
  const archive = unpack(writeFig({ nodes: [makeNode({ type: 'rect' })], variables: {} }))
  const row = (archive.message.nodeChanges as RecordData[]).find(r => r.type === 'RECTANGLE')
  assert.ok(row)
  const key = 'ab'.repeat(20)
  const bitmap = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/a9sAAAAASUVORK5CYII=', 'base64')
  archive.files['images/' + key] = bitmap
  archive.files['images/other/nested'] = bitmap
  archive.files['images/bad.svg'] = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')
  archive.files['not-images/secret'] = bitmap
  row.fillPaints = [
    { type: 'SOLID', visible: false },
    { type: 'IMAGE', image: { hash: Buffer.from(key, 'hex') }, imageScaleMode: 'FIT', opacity: 0.5, rotation: 20 },
    { type: 'SOLID', visible: true }
  ]
  const original = pack(archive)
  const assets = readImages(original)
  assert.deepEqual([...assets.keys()], [key])
  assert.deepEqual(Buffer.from(assets.get(key) ?? []), bitmap)
  const scene = readFig(original)
  assert.deepEqual(scene.nodes[0].image, { key, fit: 'contain', opacity: 0.5 })
  scene.nodes[0].x = 44
  const output = unpack(writeFig(scene, original))
  const restored = (output.message.nodeChanges as RecordData[]).find(r => r.type === 'RECTANGLE')
  assert.equal((restored?.fillPaints as RecordData[])[1].rotation, 20)
  delete archive.files['images/' + key]
  const replacement = pack(archive)
  assert.equal(readImages(replacement).size, 0)
  assert.equal(readFig(replacement).nodes[0].image, undefined)
  assert.throws(() => writeFig(scene, replacement), /原件缺少图片/)
  delete scene.nodes[0].image
  scene.nodes[0].fill = '#123456'
  const solid = readFig(writeFig(scene, original)).nodes[0]
  assert.equal(solid.image, undefined)
  assert.equal(solid.fill, '#123456')
})

test('Kiwi 线性渐变：逆矩阵还原垂直端点，色标合并透明度，修改后可导出', () => {
  const archive = unpack(writeFig({ nodes: [makeNode({ type: 'rect', width: 200, height: 100 })], variables: {} }))
  const row = (archive.message.nodeChanges as RecordData[]).find(r => r.type === 'RECTANGLE')
  assert.ok(row)
  row.fillPaints = [{
    type: 'GRADIENT_LINEAR', opacity: 0.5,
    transform: { m00: 0, m01: 1, m02: 0, m10: -1, m11: 0, m12: 1 },
    stops: [{ position: 1, color: { r: 0, g: 0, b: 1, a: 0.5 } }, { position: 0, color: { r: 1, g: 0, b: 0, a: 1 } }]
  }]
  const original = pack(archive)
  const scene = readFig(original)
  const gradient = scene.nodes[0].gradient
  assert.ok(gradient)
  assert.deepEqual(gradient.start, { x: 0.5, y: 0 })
  assert.deepEqual(gradient.end, { x: 0.5, y: 1 })
  assert.deepEqual(gradient.stops, [{ offset: 0, color: '#ff000080' }, { offset: 1, color: '#0000ff40' }])
  gradient.start = { x: -0.2, y: 0.5 }
  gradient.end = { x: 1.2, y: 0.8 }
  const fresh = readFig(writeFig(scene)).nodes[0].gradient
  assert.ok(fresh)
  assert.deepEqual(fresh.stops, gradient.stops)
  assert.ok(Math.abs(fresh.start.x + 0.2) < 0.000001 && Math.abs(fresh.end.y - 0.8) < 0.000001)
  delete scene.nodes[0].gradient
  assert.equal(readFig(writeFig(scene, original)).nodes[0].gradient, undefined)
})
