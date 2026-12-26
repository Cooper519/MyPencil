import type { CanvasKit, Image } from 'canvaskit-wasm'
import type { SceneNode } from '@mypencil/scene-graph'

/** 用浏览器的系统字体解析中英文与组合字符，不要求文档或首屏下载大型字库。 */
function rasterize(kit: CanvasKit, n: SceneNode, width: number, height: number): Image {
  const bitmap = document.createElement('canvas')
  bitmap.width = width
  bitmap.height = height
  const ctx = bitmap.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('浏览器无法创建文字纹理')
  ctx.scale(width / n.width, height / n.height)
  ctx.font = `${n.fontWeight} ${n.fontSize}px Arial, "Microsoft YaHei", "PingFang SC", sans-serif`
  ctx.textBaseline = 'middle'
  ctx.fillStyle = n.fill
  ctx.strokeStyle = n.stroke
  ctx.lineWidth = n.strokeWidth
  const leading = n.fontSize * 1.24
  let y = Math.min(n.height, leading) / 2
  function drawLine(line: string, context: CanvasRenderingContext2D) {
    context.fillText(line, 0, y)
    if (n.strokeWidth) context.strokeText(line, 0, y)
    y += leading
  }
  for (const paragraph of n.text.split(/\r?\n/)) {
    if (y > n.height) break
    if (ctx.measureText(paragraph).width <= n.width) {
      drawLine(paragraph, ctx)
      continue
    }
    let line = '', used = 0
    for (const { segment } of graphemes.segment(paragraph)) {
      const advance = ctx.measureText(segment).width
      if (line && used + advance > n.width) {
        drawLine(line, ctx)
        line = ''
        used = 0
        if (y > n.height) break
      }
      line += segment
      used += advance
    }
    if (line) drawLine(line, ctx)
  }
  const pixels = ctx.getImageData(0, 0, width, height)
  const image = kit.MakeImage({
    width, height, colorType: kit.ColorType.RGBA_8888,
    alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRGB
  }, pixels.data, width * 4)
  if (!image) throw new Error('Skia 文字纹理分配失败')
  return image
}

const graphemes = new Intl.Segmenter('zh-CN', { granularity: 'grapheme' })

/** 缓存按实际 RGBA 占用与条数双重限流，淘汰时释放 WASM 对象。 */
export class TextCache {
  private images = new Map<string, Image>()
  private pixels = 0

  get(kit: CanvasKit, n: SceneNode, scale: number): Image {
    const ratio = Math.min(4, Math.max(1, Math.ceil(scale)), 4096 / Math.max(n.width, n.height),
      Math.sqrt(2_097_152 / (n.width * n.height)))
    const width = Math.max(1, Math.floor(n.width * ratio))
    const height = Math.max(1, Math.floor(n.height * ratio))
    const key = JSON.stringify([n.text, n.fontSize, n.fontWeight, n.fill, n.stroke,
      n.strokeWidth, n.width, n.height, width, height])
    const cached = this.images.get(key)
    if (cached) {
      this.images.delete(key)
      this.images.set(key, cached)
      return cached
    }
    while (this.images.size >= 256 || this.pixels + width * height > 8_388_608) {
      const oldest = this.images.entries().next().value
      if (!oldest) break
      const [id, image] = oldest
      this.pixels -= image.width() * image.height()
      this.images.delete(id)
      image.delete()
    }
    const image = rasterize(kit, n, width, height)
    this.images.set(key, image)
    this.pixels += width * height
    return image
  }

  dispose() {
    for (const image of this.images.values()) image.delete()
    this.images.clear()
    this.pixels = 0
  }
}
