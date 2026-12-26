/** Windows 单文件入口：服务与 stdio 共享一个 EXE，但只有服务进程打开数据库。 */
import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'

process.env.PORT ??= '4311'
if (process.argv.includes('--stdio')) {
  process.env.MYPENCIL_URL ??= 'http://127.0.0.1:' + process.env.PORT + '/mcp'
  await import('../../../packages/mcp/src/stdio.ts')
} else {
  process.env.MYPENCIL_DATA ??= join(process.env.LOCALAPPDATA ?? homedir(), 'MyPencil')
  const { log } = await import('./store.ts')
  try {
    const { file } = await import('./main.ts')
    log('使用画布时请保留此窗口，按 Ctrl+C 停止 MyPencil。')
    if (!process.argv.includes('--no-open')) {
      // 只交给系统启动页路径，不在命令行、日志中暴露房间令牌。
      const explorer = join(process.env.SystemRoot ?? 'C:\\Windows', 'explorer.exe')
      const child = spawn(explorer, [file], { detached: true, windowsHide: true, stdio: 'ignore' })
      child.on('error', () => log('未能启动浏览器，请手动打开 ' + file))
      child.unref()
    }
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EADDRINUSE') {
      log('端口 ' + process.env.PORT + ' 已占用。请检查 MyPencil 是否已启动，或设置 PORT 后重试。')
    } else {
      log('启动失败：' + (error instanceof Error ? error.message : '无法启动本地服务'))
    }
    process.exit(1)
  }
}
