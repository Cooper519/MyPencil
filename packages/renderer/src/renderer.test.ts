import assert from 'node:assert/strict'
import test from 'node:test'
import CanvasKitInit from 'canvaskit-wasm'
import { makeNode, type Scene } from '@mypencil/scene-graph'
import { exportBounds, prepare } from './layout.ts'
import { paintScene, PathCache } from './paint.ts'
import { TextCache } from './text.ts'
import { ImageCache } from './images.ts'

test('Taffy 同批排列嵌套画框，跳过隐藏层，不污染原始图稿', () => {
  const scene: Scene = { variables: {}, nodes: [
    makeNode({ type: 'frame', id: 'root', x: -5, layout: 'row', padding: 8, gap: 4 }),
    makeNode({ type: 'frame', id: 'inner', parentId: 'root', orderKey: 'c', layout: 'column', padding: 3 }),
    makeNode({ type: 'rect', parentId: 'root', orderKey: 'a', width: 20 }),
    makeNode({ type: 'ellipse', parentId: 'root', orderKey: 'b', visible: false }),
    makeNode({ type: 'rect', parentId: 'inner', orderKey: 'b' }),
    makeNode({ type: 'rect', parentId: 'inner', orderKey: 'a', height: 15 }),
  ] }
  const view = prepare(scene)
  assert.equal(view.scene.nodes[1].x, 32)
  assert.equal(view.scene.nodes[4].y, 26)
  assert.equal(scene.nodes[1].x, 0)
  assert.equal(scene.nodes[4].y, 0)
  assert.deepEqual(exportBounds(view), { x: -5, y: 0, width: 100, height: 100 })
})

test('导图拒绝空稿与超大范围，不分配无界位图', () => {
  assert.throws(() => exportBounds(prepare({ nodes: [], variables: {} })), /没有可导出/)
  const oversize = makeNode({ type: 'rect', width: 5000, height: 5000 })
  assert.throws(() => exportBounds(prepare({ nodes: [oversize], variables: {} })), /范围过大/)
})

test('导图等待图片解码；相同图片复用，图形裁切、图片适配及渐变按局部坐标生效', async () => {
  const kit = await CanvasKitInit()
  const source = kit.MakeSurface(6, 2)
  const target = kit.MakeSurface(80, 20)
  assert.ok(source && target)
  source.getCanvas().clear(kit.RED)
  const snapshot = source.makeImageSnapshot()
  const bytes = snapshot.encodeToBytes(kit.ImageFormat.PNG)
  snapshot.delete()
  source.dispose()
  assert.ok(bytes)
  let loads = 0, redraws = 0
  const images = new ImageCache(kit, async () => { loads++; return bytes }, () => { redraws++ })
  const text = new TextCache()
  const view = prepare({ variables: {}, nodes: [
    makeNode({ type: 'ellipse', width: 20, height: 20, image: { key: 'photo', fit: 'cover', opacity: 1 } }),
    makeNode({ type: 'rect', x: 20, width: 20, height: 20, image: { key: 'photo', fit: 'contain', opacity: 1 } }),
    makeNode({ type: 'rect', x: 40, width: 20, height: 20, image: { key: 'photo', fit: 'stretch', opacity: 0.5 } }),
    makeNode({ type: 'rect', x: 60, width: 20, height: 20, gradient: {
      start: { x: 0, y: 0 }, end: { x: 1, y: 0 },
      stops: [{ offset: 1, color: '#ffffff' }, { offset: 0, color: '#000000' }]
    } }),
    makeNode({ type: 'rect', visible: false, image: { key: 'hidden', fit: 'cover', opacity: 1 } })
  ] })
  try {
    images.preview('photo')
    const render = images.ready(view.layers, () =>
      paintScene(kit, target, view, { x: 0, y: 0, zoom: 1 }, 1, text, key => images.get(key)))
    assert.equal(loads, 1)
    assert.equal(redraws, 0)
    await render
    assert.equal(redraws, 1)
    assert.equal(loads, 1)
    const pixels = target.getCanvas().readPixels(0, 0, { width: 80, height: 20,
      colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRGB })
    assert.ok(pixels)
    const rgba = (x: number, y: number) => Array.from(pixels.slice((y * 80 + x) * 4, (y * 80 + x + 1) * 4))
    assert.deepEqual(rgba(0, 0), [0, 0, 0, 0])
    assert.deepEqual(rgba(10, 2), [255, 0, 0, 255])
    assert.deepEqual(rgba(30, 1), [0, 0, 0, 0])
    assert.deepEqual(rgba(30, 10), [255, 0, 0, 255])
    assert.deepEqual(rgba(50, 2), [255, 0, 0, 128])
    assert.ok(rgba(60, 10)[0] < 10 && rgba(79, 10)[0] > 245)
  } finally {
    images.dispose()
    text.dispose()
    target.dispose()
  }
})

test('图片损坏或释放后回包不会生成缺图 PNG，也不会在旧画布重绘', async () => {
  const kit = await CanvasKitInit()
  const view = prepare({ variables: {}, nodes: [
    makeNode({ type: 'rect', image: { key: 'asset', fit: 'contain', opacity: 1 } })
  ] })
  let redraws = 0
  const images = new ImageCache(kit, async () => new Uint8Array(), () => { redraws++ })
  const render = images.ready(view.layers, () => assert.fail('不能进入绘制'))
  images.dispose()
  await assert.rejects(render, /画布已释放/)
  assert.equal(redraws, 0)
  const broken = new ImageCache(kit, async () => Uint8Array.of(1, 2, 3), () => {})
  await assert.rejects(broken.ready(view.layers, () => assert.fail('不能进入绘制')), /解码/)
  broken.dispose()
})

test('SVG 路径按几何复用，替换、LRU 淘汰和销毁均释放 Skia 对象', async () => {
  const kit = await CanvasKitInit()
  const paths = new PathCache()
  const svg = makeNode({ type: 'path', id: 'icon', path: 'M0 0H10V10Z' })
  const layers = prepare({ nodes: [svg], variables: {} }).layers
  const first = paths.get(kit, svg, layers)
  assert.equal(paths.get(kit, { ...svg, x: 20, rotation: 90, fill: '#ff0000' }, layers), first)
  const changed = { ...svg, path: 'M0 0H20V20Z' }
  const current = paths.get(kit, changed, layers)
  assert.ok(first.isDeleted())
  const oldest = paths.get(kit, { ...svg, id: 'old' }, layers)
  for (let i = 0; i < 254; i++) paths.get(kit, { ...svg, id: String(i) }, layers)
  assert.equal(paths.get(kit, changed, layers), current)
  paths.get(kit, { ...svg, id: 'new' }, layers)
  assert.ok(oldest.isDeleted())
  assert.equal(current.isDeleted(), false)
  paths.dispose()
  assert.ok(current.isDeleted())
})

test('布尔缓存对嵌套路径、变换、显隐、顺序及运算类型的修改立即失效', async () => {
  const kit = await CanvasKitInit()
  const paths = new PathCache()
  const root = makeNode({ type: 'boolean', id: 'root', operation: 'subtract' })
  const box = makeNode({ type: 'rect', parentId: 'root', orderKey: 'a', width: 20, height: 20 })
  const nested = makeNode({ type: 'boolean', id: 'nested', parentId: 'root', orderKey: 'b' })
  const svg = makeNode({ type: 'path', parentId: 'nested', path: 'M0 0H8V8H0Z' })
  const read = () => paths.get(kit, root, prepare({ nodes: [root, box, nested, svg], variables: {} }).layers)
  const first = read()
  assert.equal(read(), first)
  assert.equal(first.contains(3, 3), false)
  svg.path = 'M0 0H2V2H0Z'
  assert.ok(read().contains(3, 3))
  assert.ok(first.isDeleted())
  nested.x = 2
  assert.equal(read().contains(3, 1), false)
  nested.visible = false
  assert.ok(read().contains(3, 1))
  nested.visible = true
  nested.orderKey = '0'
  assert.ok(read().isEmpty())
  root.operation = 'union'
  assert.ok(read().contains(3, 1))
  paths.dispose()
})

test('Skia 实际像素：透明背景、变量填充、布尔挖孔、旋转、画框裁剪、阴影和 SVG 路径', async () => {
  const kit = await CanvasKitInit()
  const surface = kit.MakeSurface(80, 64)
  assert.ok(surface)
  const cache = new TextCache()
  const paths = new PathCache()
  try {
    const view = prepare({ variables: { 主色: '#ff0000' }, nodes: [
      makeNode({ type: 'boolean', id: 'mask', x: 2, y: 2, width: 24, height: 24,
        operation: 'subtract', fillVariable: '主色' }),
      makeNode({ type: 'rect', parentId: 'mask', orderKey: 'a', width: 24, height: 24 }),
      makeNode({ type: 'ellipse', parentId: 'mask', orderKey: 'b', x: 6, y: 6, width: 12, height: 12 }),
      makeNode({ type: 'frame', id: 'frame', x: 38, width: 20, height: 20, fill: '#00000000' }),
      makeNode({ type: 'path', parentId: 'frame', path: 'M0 0 H30 V30 H0 Z', fill: '#00ff00' }),
      makeNode({ type: 'rect', x: 10, y: 40, width: 20, height: 10, rotation: 90, fill: '#0000ff',
        shadow: { x: 0, y: -10, blur: 0, color: '#000000' } }),
    ] })
    paintScene(kit, surface, view, { x: 4, y: 5, zoom: 1.5 }, 1, cache, undefined, paths)
    paintScene(kit, surface, view, { x: 0, y: 0, zoom: 1 }, 1, cache, undefined, paths)
    const canvas = surface.getCanvas()
    assert.equal(canvas.getSaveCount(), 1)
    const pixels = canvas.readPixels(0, 0, { width: 80, height: 64,
      colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRGB })
    assert.ok(pixels)
    function sample(x: number, y: number) {
      const offset = (y * 80 + x) * 4
      return Array.from(pixels?.slice(offset, offset + 4) ?? [])
    }
    assert.deepEqual(sample(5, 5), [255, 0, 0, 255])
    assert.deepEqual(sample(14, 14), [0, 0, 0, 0])
    assert.deepEqual(sample(44, 4), [0, 255, 0, 255])
    assert.deepEqual(sample(62, 4), [0, 0, 0, 0])
    assert.deepEqual(sample(20, 53), [0, 0, 255, 255])
    assert.deepEqual(sample(30, 45), [0, 0, 0, 255])
    const image = surface.makeImageSnapshot()
    try {
      assert.deepEqual(image.encodeToBytes(kit.ImageFormat.PNG)?.slice(0, 4), Uint8Array.of(137, 80, 78, 71))
    } finally {
      image.delete()
    }
  } finally {
    cache.dispose()
    paths.dispose()
    surface.dispose()
  }
})
