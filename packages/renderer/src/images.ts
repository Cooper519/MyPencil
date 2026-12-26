import type { CanvasKit, Image } from 'canvaskit-wasm'
import type { Layers } from './layout.ts'

export type LoadImage = (key: string) => Promise<Uint8Array>
const maxImages = 256
const maxPixels = 16_777_216

/** 布尔操作数只贡献轮廓；隐藏的子树、完全透明的图片不应阻塞导出。 */
function exportKeys(layers: Layers) {
  const keys = new Set<string>()
  function visit(parentId: string | null) {
    for (const n of layers.get(parentId) ?? []) {
      if (!n.visible || !n.opacity) continue
      if (n.image?.opacity && n.width && n.height) keys.add(n.image.key)
      if (n.type !== 'boolean') visit(n.id)
    }
  }
  visit(null)
  if (keys.size > maxImages) throw new Error('导出的图片数量超过 256 张')
  return keys
}

/** 每块画布独立持有图片。只请求本帧实际绘制的资源，导出时暂时保护整张画稿所需的图片。 */
export class ImageCache {
  private images = new Map<string, Image>()
  private pending = new Map<string, Promise<void>>()
  private errors = new Set<string>()
  private visible = new Set<string>()
  private exports = new Set<Set<string>>()
  private pixels = 0
  private closed = false
  private kit: CanvasKit
  private load?: LoadImage
  private repaint: () => void

  constructor(kit: CanvasKit, load: LoadImage | undefined, repaint: () => void) {
    this.kit = kit
    this.load = load
    this.repaint = repaint
  }

  beginFrame() {
    for (const key of this.errors) if (!this.visible.has(key)) this.errors.delete(key)
    this.visible.clear()
  }

  get(key: string) {
    const image = this.images.get(key)
    if (image) {
      this.images.delete(key)
      this.images.set(key, image)
    }
    return image
  }

  preview(key: string) {
    if (this.visible.size >= maxImages && !this.visible.has(key)) return
    this.visible.add(key)
    const image = this.get(key)
    // 完成一项后会合并重绘，再从最新的视口续取，不积压已移出视口的请求。
    if (!image && this.pending.size < 4 && !this.pending.has(key) && !this.errors.has(key)) {
      void this.request(key).catch(error => {
        if (!this.closed) console.warn(`[${new Date().toISOString()}] 图片无法显示：${key}`, error)
      })
    }
    return image
  }

  private request(key: string) {
    const existing = this.pending.get(key)
    if (existing) return existing
    const task = this.fetch(key).catch((error: unknown) => {
      const reason = error instanceof Error ? error : new Error('图片加载失败')
      if (!this.closed) this.errors.add(key)
      throw reason
    }).finally(() => {
      this.pending.delete(key)
      if (!this.closed) this.repaint()
    })
    this.pending.set(key, task)
    return task
  }

  private async fetch(key: string) {
    if (!this.load) throw new Error('没有可用的图片来源')
    const bytes = await this.load(key)
    if (this.closed) throw new Error('画布已释放')
    if (bytes.length > 32 * 1024 * 1024) throw new Error('图片超过 32 MiB')
    const image = this.kit.MakeImageFromEncoded(bytes)
    if (!image) throw new Error(`无法解码图片：${key}`)
    const size = image.width() * image.height()
    for (const [id, old] of this.images) {
      if (this.images.size < maxImages && this.pixels + size <= maxPixels) break
      if (this.visible.has(id) || [...this.exports].some(keys => keys.has(id))) continue
      this.pixels -= old.width() * old.height()
      this.images.delete(id)
      old.delete()
    }
    if (this.images.size >= maxImages || this.pixels + size > maxPixels) {
      image.delete()
      throw new Error('当前画稿图片超过 16 兆像素缓存上限')
    }
    this.pixels += size
    this.images.set(key, image)
    this.errors.delete(key)
  }

  /** 显式导出可重试预览中失败的请求，缺图时拒绝生成不完整的 PNG。 */
  async ready<T>(layers: Layers, draw: () => T): Promise<T> {
    const keys = exportKeys(layers)
    this.exports.add(keys)
    try {
      const missing = [...keys].filter(key => !this.images.has(key))
      for (let i = 0; i < missing.length; i += 4) {
        if (this.closed) throw new Error('画布已释放')
        await Promise.all(missing.slice(i, i + 4).filter(key => !this.images.has(key)).map(key => this.request(key)))
      }
      if (this.closed) throw new Error('画布已释放')
      return draw()
    } finally {
      this.exports.delete(keys)
    }
  }

  dispose() {
    this.closed = true
    for (const image of this.images.values()) image.delete()
    this.images.clear()
    this.visible.clear()
    this.errors.clear()
    this.exports.clear()
    this.pixels = 0
  }
}
