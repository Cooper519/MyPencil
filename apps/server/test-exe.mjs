/** 从项目根运行 node apps/server/test-exe.mjs dist/MyPencil.exe，仅把单个 EXE 复制到空目录。 */
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { on, once } from 'node:events'
import { copyFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'

const source = resolve(process.argv[2] ?? 'dist/MyPencil.exe')
const parent = resolve(tmpdir())
const prefix = 'MyPencil 单文件 '
const dir = await mkdtemp(join(parent, prefix))
const exe = join(dir, 'MyPencil.exe')
const token = randomUUID()
const room = 'exe-test'
const id = randomUUID()
const name = '单文件测试图层'
const env = {
  SystemRoot: process.env.SystemRoot, PATH: '', TEMP: dir, TMP: dir, LOCALAPPDATA: dir,
  MYPENCIL_DATA: join(dir, 'data'), MYPENCIL_ROOM: room, MYPENCIL_TOKEN: token, PORT: '0',
}
const options = { cwd: dir, windowsHide: true, env }
const log = text => console.info(`[${new Date().toISOString()}] ${text}`)

/** 使用随机端口和独立数据目录。只停止本次启动的子进程，重启时保留测试数据库。 */
async function withServer(run) {
  const child = spawn(exe, ['--no-open'], { ...options, stdio: ['ignore', 'pipe', 'inherit'] })
  const closed = once(child, 'close')
  const lines = createInterface({ input: child.stdout })
  const ready = Promise.withResolvers()
  const timer = setTimeout(() => ready.reject(new Error('等待 EXE 就绪超时')), 30_000)
  lines.on('line', line => {
    const match = line.match(/服务就绪 (http:\/\/127\.0\.0\.1:\d+)/)
    if (match) ready.resolve(match[1])
  })
  try {
    const base = await Promise.race([
      ready.promise,
      closed.then(([code]) => { throw new Error('EXE 提前退出：' + code) }),
    ])
    assert.ok(new URL(base).port && new URL(base).port !== '0')
    await run(base)
  } finally {
    clearTimeout(timer)
    if (child.pid && child.exitCode === null && child.signalCode === null) child.kill()
    await closed
  }
}

function stdio(base, calls, target = room) {
  const input = calls.map(([name, args], id) => JSON.stringify({
    jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args },
  })).join('\n') + '\n'
  const stdout = execFileSync(exe, ['--stdio'], {
    ...options, env: { ...env, MYPENCIL_URL: base + '/mcp', MYPENCIL_ROOM: target },
    input, encoding: 'utf8', timeout: 20_000,
  })
  const lines = stdout.trim().split(/\r?\n/)
  assert.equal(lines.length, calls.length, 'stdio 必须只输出逐行 JSON-RPC 响应')
  return lines.map((line, id) => {
    const reply = JSON.parse(line)
    assert.equal(reply.id, id)
    assert.ok(reply.result && !reply.result.isError, line)
    return JSON.parse(reply.result.content[0].text)
  })
}

async function request(base, route, init = {}) {
  const response = await fetch(base + route, {
    redirect: 'error', signal: AbortSignal.timeout(10_000),
    headers: { Authorization: 'Bearer ' + token }, ...init,
  })
  assert.equal(response.status, 200, route + ' 返回 ' + response.status)
  return response
}

const read = ['get_nodes', { ids: [id] }]
try {
  await copyFile(source, exe)
  await withServer(async base => {
    const html = await (await request(base, '/')).text()
    const script = html.match(/src="(\/assets\/[\w.-]+\.js)"/)?.[1]
    assert.ok(script, '缺少打包后的网页入口')
    assert.ok((await (await request(base, script)).text()).length > 0)
    log('隔离目录启动及内嵌网页入口通过')

    const session = await (await request(base, '/api/session?room=' + room)).json()
    const ws = new WebSocket(base.replace('http:', 'ws:') + '/ws?room=' + room, ['mypencil', session.viewToken])
    ws.binaryType = 'arraybuffer'
    const signal = AbortSignal.timeout(30_000)
    const messages = on(ws, 'message', { signal })
    const next = async () => (await messages.next()).value[0].data
    try {
      await once(ws, 'open', { signal })
      ws.send(Uint8Array.of(0, 0)) // 以空状态向量进入房间。
      assert.equal(new Uint8Array(await next())[0], 1)
      assert.deepEqual(JSON.parse(await next()), { type: 'ready', role: 'view' })
      const [, , [node]] = stdio(base, [
        ['create_node', { node: { id, type: 'rect' } }],
        ['update_node', { id, patch: { name, x: 123 } }],
        read,
      ])
      assert.equal(node.name, name)
      assert.equal(node.x, 123)
      assert.equal(new Uint8Array(await next())[0], 1, '只读端未收到 MCP 编辑差量')
      log('同一 EXE 的 stdio 读写及只读 WebSocket 同步通过')
    } finally {
      await messages.return()
      ws.close()
    }

    const fig = Buffer.from(await (await request(base, '/api/fig?room=' + room)).arrayBuffer())
    assert.equal(fig.readUInt32LE(), 0x04034b50)
    assert.ok(fig.includes('canvas.fig'))
    await request(base, '/api/fig?room=roundtrip', { method: 'POST', body: fig })
    const [found] = stdio(base, [['find_nodes', { query: name }]], 'roundtrip')
    assert.equal(found.nodes[0]?.name, name)
    log('原生 .fig 导出并导入独立房间通过')
  })
  await withServer(async base => {
    const [[node]] = stdio(base, [read])
    assert.equal(node.name, name)
    assert.equal(node.x, 123)
    log('EXE 重启后图稿恢复通过')
  })
} finally {
  assert.ok(dirname(dir) === parent && basename(dir).startsWith(prefix))
  await rm(dir, { recursive: true, maxRetries: 5 })
}
