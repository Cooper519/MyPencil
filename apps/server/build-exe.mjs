/** 用 Windows x64 的 Node SEA 制作单文件。仅内嵌生产资源，不扫描项目数据目录。 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { build } from 'esbuild'

if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('请在 Windows x64 上构建')
const root = resolve(import.meta.dirname, '../..')
const web = join(root, 'apps/web/dist')
const output = join(root, 'dist/MyPencil.exe')
const assets = {
  '/index.html': join(web, 'index.html'),
  '/mark.svg': join(web, 'mark.svg'),
  'schema.deflate': join(root, 'packages/fig/src/schema.deflate'),
  'fig-NOTICE.md': join(root, 'packages/fig/NOTICE.md'),
}
for (const name of readdirSync(join(web, 'assets'))) {
  if (name.endsWith('.gz')) continue
  if (!/^[\w.-]+\.(js|css|wasm|png|svg|woff2)$/.test(name)) throw Error('未识别的网页资源：' + name)
  const key = '/assets/' + name + (/\.(js|css|wasm)$/.test(name) ? '.gz' : '')
  assets[key] = join(web, key)
}

const parent = resolve(tmpdir())
const temp = mkdtempSync(join(parent, 'mypencil-build-'))
try {
  const main = join(temp, 'main.mjs')
  await build({
    absWorkingDir: root, entryPoints: ['apps/server/src/exe.ts'], outfile: main,
    bundle: true, minify: true, format: 'esm', target: 'node26', platform: 'node',
    // ws 等 CommonJS 模块只可动态引用 Node 内建模块，不从 EXE 旁加载可选扩展。
    banner: { js: 'const require = id => { const m = process.getBuiltinModule(id); if (!m) throw Error("非内建模块：" + id); return m }' },
    define: { 'process.env.WS_NO_BUFFER_UTIL': 'true', 'process.env.WS_NO_UTF_8_VALIDATE': 'true' },
  })
  mkdirSync(dirname(output), { recursive: true })
  const config = join(temp, 'sea.json')
  writeFileSync(config, JSON.stringify({
    main, output, assets, mainFormat: 'module', execArgvExtension: 'none', disableExperimentalSEAWarning: true,
  }))
  execFileSync(process.execPath, ['--build-sea', config], { stdio: 'inherit', windowsHide: true })
  console.info(`[${new Date().toISOString()}] 已生成 ${output}，${(statSync(output).size / 1048576).toFixed(1)} MiB`)
} finally {
  if (dirname(temp) === parent && basename(temp).startsWith('mypencil-build-')) rmSync(temp, { recursive: true })
}
