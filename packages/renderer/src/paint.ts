import type { CanvasKit, Canvas, Image, Path, Surface } from 'canvaskit-wasm'
import type { SceneNode, Viewport } from '@mypencil/scene-graph'
import type { Layers, PreparedScene } from './layout.ts'
import type { TextCache } from './text.ts'

/** 摘要只含局部轮廓。布尔子层按绘制顺序记录变换及嵌套操作，隐藏层不参与。 */
function booleanShape(n: SceneNode, layers: Layers): unknown[] {
  return [n.operation ?? 'union', (layers.get(n.id) ?? []).filter(c => c.visible).map(c => [
    c.type, c.x, c.y, c.rotation, c.width, c.height, c.radius,
    c.type === 'boolean' ? booleanShape(c, layers) : c.path
  ])]
}

/** 每个节点仅保留一份最终路径，操作数仍由 geometry 临时创建并释放。调用方只借用。 */
export class PathCache {
  private paths = new Map<string, { key: string; path: Path }>()

  get(kit: CanvasKit, n: SceneNode, layers: Layers) {
    const key = n.type === 'path' ? 'svg:' + (n.path ?? '') : JSON.stringify(booleanShape(n, layers))
    const old = this.paths.get(n.id)
    this.paths.delete(n.id)
    if (old?.key === key) {
      this.paths.set(n.id, old)
      return old.path
    }
    old?.path.delete()
    const path = geometry(kit, n, layers)
    this.paths.set(n.id, { key, path })
    if (this.paths.size > 256) {
      const first = this.paths.entries().next().value
      if (first) {
        this.paths.delete(first[0])
        first[1].path.delete()
      }
    }
    return path
  }

  dispose() {
    for (const entry of this.paths.values()) entry.path.delete()
    this.paths.clear()
  }
}

/** 将操作数变换到布尔容器的局部坐标系，保持与常规绘制相同的旋转中心。 */
function operand(kit: CanvasKit, node: SceneNode, layers: Layers): Path {
  const { width, height, rotation, x, y } = node
  const path = geometry(kit, node, layers)
  const builder = new kit.PathBuilder(path)
  path.delete()
  try {
    builder.transform(kit.Matrix.rotated(rotation * Math.PI / 180, width / 2, height / 2))
    builder.transform(kit.Matrix.translated(x, y))
    return builder.detach()
  } finally {
    builder.delete()
  }
}

function geometry(kit: CanvasKit, n: SceneNode, layers: Layers): Path {
  if (n.type === 'path') {
    const svg = kit.Path.MakeFromSVGString(n.path ?? '')
    if (!svg) throw new Error(`路径无效：${n.name}`)
    return svg
  }
  if (n.type === 'boolean') {
    const ops = { union: kit.PathOp.Union, subtract: kit.PathOp.Difference,
      intersect: kit.PathOp.Intersect, exclude: kit.PathOp.XOR }
    const op = ops[n.operation ?? 'union']
    let result: Path | null = null
    try {
      for (const child of layers.get(n.id) ?? []) {
        if (!child.visible) continue
        const path = operand(kit, child, layers)
        if (!result) {
          result = path
          continue
        }
        try {
          const next = kit.Path.MakeFromOp(result, path, op)
          if (!next) throw new Error(`布尔运算失败：${n.name}`)
          result.delete()
          result = next
        } finally {
          path.delete()
        }
      }
      return result ?? new kit.Path()
    } catch (error) {
      result?.delete()
      throw error
    }
  }
  if (n.type === 'text') throw new Error('文字尚未转为轮廓，不能做布尔运算')
  const box = kit.XYWHRect(0, 0, n.width, n.height)
  const builder = new kit.PathBuilder()
  try {
    if (n.type === 'ellipse') builder.addOval(box)
    else builder.addRRect(kit.RRectXY(box, n.radius, n.radius))
    return builder.detach()
  } finally {
    builder.delete()
  }
}

/** 在图层合成时应用透明度和投影，避免分开处理填充与描边产生重叠暗边。 */
function saveEffects(kit: CanvasKit, canvas: Canvas, n: SceneNode) {
  if (n.opacity === 1 && !n.shadow) return
  const paint = new kit.Paint()
  const s = n.shadow
  const filter = s && kit.ImageFilter.MakeDropShadow(s.x, s.y, s.blur / 2, s.blur / 2,
    kit.parseColorString(s.color), null)
  try {
    paint.setAlphaf(n.opacity)
    if (filter) paint.setImageFilter(filter)
    canvas.saveLayer(paint)
  } finally {
    filter?.delete()
    paint.delete()
  }
}

/** 把图片居中映射至节点局部坐标，几何轮廓直接充当遮罩。contain 的空白区保持透明。 */
function shaderFor(kit: CanvasKit, n: SceneNode, readImage?: (key: string) => Image | undefined) {
  if (n.image) {
    const image = n.image.opacity && n.width && n.height ? readImage?.(n.image.key) : undefined
    if (!image) return
    let sx = n.width / image.width(), sy = n.height / image.height()
    if (n.image.fit === 'cover') sx = sy = Math.max(sx, sy)
    if (n.image.fit === 'contain') sx = sy = Math.min(sx, sy)
    const tx = (n.width - image.width() * sx) / 2
    const ty = (n.height - image.height() * sy) / 2
    const mode = n.image.fit === 'contain' ? kit.TileMode.Decal : kit.TileMode.Clamp
    return image.makeShaderOptions(mode, mode, kit.FilterMode.Linear, kit.MipmapMode.None,
      [sx, 0, tx, 0, sy, ty, 0, 0, 1])
  }
  if (n.gradient) {
    const { start, end, stops } = n.gradient
    const sorted = [...stops].sort((a, b) => a.offset - b.offset)
    return kit.Shader.MakeLinearGradient([start.x * n.width, start.y * n.height],
      [end.x * n.width, end.y * n.height], sorted.map(s => kit.parseColorString(s.color)),
      sorted.map(s => s.offset), kit.TileMode.Clamp)
  }
}

/** 屏幕与 PNG 共用一条绘制路径，视口以 CSS 像素表示，设备比例只在根级应用。 */
export function paintScene(kit: CanvasKit, surface: Surface, prepared: PreparedScene,
  viewport: Viewport, ratio: number, cache: TextCache, readImage?: (key: string) => Image | undefined,
  paths?: PathCache) {
  const { layers } = prepared
  const canvas = surface.getCanvas()
  const paint = new kit.Paint()
  paint.setAntiAlias(true)
  paint.setStrokeJoin(kit.StrokeJoin.Round)
  paint.setStrokeCap(kit.StrokeCap.Round)

  function fill(n: SceneNode, shape: () => void) {
    const shader = shaderFor(kit, n, readImage)
    paint.setStyle(kit.PaintStyle.Fill)
    paint.setColor(shader ? kit.WHITE : kit.parseColorString(n.fill))
    if (shader) paint.setShader(shader)
    if (n.image) paint.setAlphaf(n.image.opacity)
    try {
      shape()
    } finally {
      if (shader) {
        paint.setShader(null)
        shader.delete()
      }
    }
  }

  function drawText(n: SceneNode) {
    const image = cache.get(kit, n, viewport.zoom * ratio)
    paint.setStyle(kit.PaintStyle.Fill)
    paint.setColor(kit.WHITE)
    canvas.drawImageRectOptions(image, kit.XYWHRect(0, 0, image.width(), image.height()),
      kit.XYWHRect(0, 0, n.width, n.height), kit.FilterMode.Linear, kit.MipmapMode.None, paint)
  }

  function draw(n: SceneNode) {
    const box = kit.XYWHRect(0, 0, n.width, n.height)
    if (n.type === 'text') {
      if (!n.text || !n.width || !n.height) return
      if (!n.gradient && !n.image) return drawText(n)
      // 文字纹理作为字形蒙版，描边不参与渐变或图片着色。
      canvas.saveLayer(undefined, box)
      try {
        drawText({ ...n, fill: '#ffffff', strokeWidth: 0 })
        paint.setBlendMode(kit.BlendMode.SrcIn)
        fill(n, () => canvas.drawRect(box, paint))
      } finally {
        paint.setBlendMode(kit.BlendMode.SrcOver)
        canvas.restore()
      }
      if (n.strokeWidth) drawText({ ...n, fill: '#00000000' })
      return
    }
    const path = n.type === 'path' || n.type === 'boolean'
      ? paths?.get(kit, n, layers) ?? geometry(kit, n, layers) : null
    const shape = () => {
      if (path) canvas.drawPath(path, paint)
      else if (n.type === 'ellipse') canvas.drawOval(box, paint)
      else if (n.radius) canvas.drawRRect(kit.RRectXY(box, n.radius, n.radius), paint)
      else canvas.drawRect(box, paint)
    }
    try {
      fill(n, shape)
      if (n.strokeWidth > 0) {
        paint.setStyle(kit.PaintStyle.Stroke)
        paint.setStrokeWidth(n.strokeWidth)
        paint.setColor(kit.parseColorString(n.stroke))
        shape()
      }
    } finally {
      if (!paths) path?.delete()
    }
  }

  function visit(parentId: string | null) {
    for (const n of layers.get(parentId) ?? []) {
      if (!n.visible || !n.opacity) continue
      const count = canvas.save()
      try {
        canvas.translate(n.x, n.y)
        if (n.rotation) canvas.rotate(n.rotation, n.width / 2, n.height / 2)
        // 普通容器允许子层溢出，画框和叶节点才可以整体剔除。
        const pad = n.strokeWidth / 2
        if ((n.type === 'frame' || !layers.has(n.id)) && !n.shadow && n.type !== 'path' &&
            canvas.quickReject(kit.LTRBRect(-pad, -pad, n.width + pad, n.height + pad))) continue
        saveEffects(kit, canvas, n)
        draw(n)
        if (n.type === 'frame') {
          const box = kit.XYWHRect(0, 0, n.width, n.height)
          canvas.clipRRect(kit.RRectXY(box, n.radius, n.radius), kit.ClipOp.Intersect, true)
        }
        if (n.type !== 'boolean') visit(n.id)
      } finally {
        canvas.restoreToCount(count)
      }
    }
  }
  const count = canvas.save()
  try {
    canvas.clear(kit.TRANSPARENT)
    canvas.scale(ratio, ratio)
    canvas.translate(viewport.x, viewport.y)
    canvas.scale(viewport.zoom, viewport.zoom)
    visit(null)
    surface.flush()
  } finally {
    canvas.restoreToCount(count)
    paint.delete()
  }
}
