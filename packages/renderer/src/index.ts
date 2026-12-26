import type { CanvasKit, Surface } from 'canvaskit-wasm'
import type { Scene, Viewport } from '@mypencil/scene-graph'
import type { PreparedScene } from './layout.ts'
import { paintScene, PathCache } from './paint.ts'
import { TextCache } from './text.ts'
import { ImageCache, type LoadImage } from './images.ts'

export interface Renderer {
  draw(scene: Scene, viewport: Viewport): Scene
  exportPng(scene: Scene): Promise<string>
  dispose(): void
}

async function loadSkia(): Promise<CanvasKit> {
  const [{ default: init }, { default: url }] = await Promise.all([
    import('canvaskit-wasm'), import('canvaskit-wasm/bin/canvaskit.wasm?url')
  ])
  return init({ locateFile: () => url })
}

let loading: Promise<CanvasKit> | undefined

/** 浏览器第一次打开编辑器才加载 Skia 和 Taffy；同页多块画布共享模块。 */
export async function createRenderer(canvas: HTMLCanvasElement, loadImage?: LoadImage): Promise<Renderer> {
  loading ??= loadSkia().catch(error => {
    loading = undefined
    throw error
  })
  const [kit, { prepare, exportBounds }] = await Promise.all([loading, import('./layout.ts')])
  // 尺寸变化只重建 Surface，避免窗口拖动时反复分配 GPU 上下文。
  const gl = kit.GetWebGLContext(canvas, { alpha: 1 })
  const gpu = gl > 0 ? kit.MakeWebGLContext(gl) : null
  if (gl > 0 && !gpu) {
    kit.deleteContext(gl)
    throw new Error('Skia 无法绑定 WebGL 上下文')
  }
  gpu?.setResourceCacheLimitBytes(32 * 1024 * 1024)
  const cache = new TextCache()
  const paths = new PathCache()
  let surface: Surface | null = null
  let last: { input: Scene; prepared: PreparedScene } | undefined
  let current: { view: PreparedScene; viewport: Viewport; ratio: number } | undefined
  let frame = 0
  let disposed = false
  const images = new ImageCache(kit, loadImage, () => {
    if (frame || disposed || !current) return
    frame = requestAnimationFrame(() => {
      frame = 0
      // 加载期间可能已经缩放、切图或退出。始终以最新视口重绘。
      if (surface && current) {
        try {
          redraw()
        } catch (error) {
          console.error(`[${new Date().toISOString()}] 图片刷新失败`, error)
        }
      }
    })
  })
  console.info(`[${new Date().toISOString()}] 画布已就绪：CanvasKit ${gpu ? 'WebGL' : 'CPU'}、Taffy`)

  function layout(scene: Scene) {
    if (disposed) throw new Error('画布已释放')
    // 编辑提交新场景对象，平移和缩放则可沿用同一份布局结果。
    if (last?.input !== scene) last = { input: scene, prepared: prepare(scene) }
    return last.prepared
  }

  function redraw() {
    if (!surface || !current) return
    images.beginFrame()
    paintScene(kit, surface, current.view, current.viewport, current.ratio, cache, key => images.preview(key), paths)
  }

  function encode(view: PreparedScene, x: number, y: number, width: number, height: number) {
    const bitmap = kit.MakeSurface(width, height)
    if (!bitmap) throw new Error('导出画布分配失败')
    try {
      paintScene(kit, bitmap, view, { x: -x, y: -y, zoom: 1 }, 1, cache, key => images.get(key), paths)
      const image = bitmap.makeImageSnapshot()
      try {
        const bytes = image.encodeToBytes(kit.ImageFormat.PNG)
        if (!bytes) throw new Error('PNG 编码失败')
        let binary = ''
        for (let i = 0; i < bytes.length; i += 32768) {
          binary += String.fromCharCode(...bytes.subarray(i, i + 32768))
        }
        return btoa(binary)
      } finally {
        image.delete()
      }
    } finally {
      bitmap.dispose()
    }
  }

  return {
    draw(scene, viewport) {
      const view = layout(scene)
      const ratio = window.devicePixelRatio || 1
      const width = Math.max(1, Math.round(canvas.clientWidth * ratio))
      const height = Math.max(1, Math.round(canvas.clientHeight * ratio))
      if (!surface || width !== canvas.width || height !== canvas.height) {
        surface?.dispose()
        canvas.width = width
        canvas.height = height
        surface = gpu ? kit.MakeOnScreenGLSurface(gpu, width, height, kit.ColorSpace.SRGB)
          : kit.MakeSWCanvasSurface(canvas)
        if (!surface) throw new Error('无法建立 Skia 画布')
      }
      current = { view, viewport: { ...viewport }, ratio }
      redraw()
      return view.scene
    },

    async exportPng(scene) {
      const view = layout(scene)
      const { x, y, width, height } = exportBounds(view)
      return images.ready(view.layers, () => encode(view, x, y, width, height))
    },

    dispose() {
      if (disposed) return
      disposed = true
      if (frame) cancelAnimationFrame(frame)
      current = undefined
      images.dispose()
      surface?.dispose()
      surface = null
      cache.dispose()
      paths.dispose()
      gpu?.releaseResourcesAndAbandonContext()
      gpu?.delete()
      if (gl > 0) kit.deleteContext(gl)
      last = undefined
    }
  }
}
