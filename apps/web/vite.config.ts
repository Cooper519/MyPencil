import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwind from '@tailwindcss/vite'
import { gzipSync } from 'node:zlib'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export default defineConfig({
  plugins: [vue(), tailwind(), {
    // 构建时预压缩，避免每位协作者打开画布时都在服务端压缩一次 WASM。
    name: 'mypencil-gzip',
    apply: 'build',
    async writeBundle(options, bundle) {
      if (!options.dir) throw new Error('未配置静态资源输出目录')
      for (const item of Object.values(bundle)) {
        if (!/\.(js|css|wasm)$/.test(item.fileName)) continue
        // 等待 Vite 替换动态导入地址和 CSS 引用后，直接读取最终产物。
        const path = join(options.dir, item.fileName)
        await writeFile(path + '.gz', gzipSync(await readFile(path)))
      }
    },
  }],
  optimizeDeps: { exclude: ['@open-pencil/taffy'] },
  build: { target: 'esnext' },
})
