/** stdio 只是本机协议桥：不持有文档，不启动服务，标准输出仅发送逐行 JSON-RPC。 */
import { createInterface } from 'node:readline'
import * as v from 'valibot'

const url = new URL(process.env.MYPENCIL_URL ?? 'http://127.0.0.1:4310/mcp')
const token = process.env.MYPENCIL_TOKEN
const room = process.env.MYPENCIL_ROOM ?? 'main'
const versionKey = 'io.modelcontextprotocol/protocolVersion'
let negotiatedVersion: string | undefined
const message = v.object({
  jsonrpc: v.literal('2.0'),
  id: v.optional(v.union([v.string(), v.number()])),
  method: v.string(),
  params: v.optional(v.object({
    name: v.optional(v.string()),
    _meta: v.optional(v.object({ [versionKey]: v.optional(v.string()) })),
  })),
})
const send = (response: unknown) => process.stdout.write(JSON.stringify(response) + '\n')
const error = (id: string | number | null, code: number, message: string) =>
  send({ jsonrpc: '2.0', id, error: { code, message } })

/** 只解析准备 HTTP 头所需的信息。原报文原样转发，校验和鉴权在服务端统一执行。 */
async function forward(line: string) {
  let body: unknown
  try {
    body = JSON.parse(line)
  } catch {
    return error(null, -32700, '无效 JSON')
  }
  const parsed = v.safeParse(message, body)
  if (!parsed.success) return error(null, -32600, '无效 MCP 请求')
  const { id, method, params } = parsed.output
  let status: string
  try {
    const headers = new Headers({
      'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'X-Room': room,
    })
    if (token) headers.set('Authorization', 'Bearer ' + token)
    const version = params?._meta?.[versionKey]
    if (version) {
      headers.set('MCP-Protocol-Version', version)
      headers.set('MCP-Method', method)
      if (params?.name) headers.set('MCP-Name', params.name)
    } else if (negotiatedVersion && method !== 'initialize') {
      headers.set('MCP-Protocol-Version', negotiatedVersion)
    }
    const response = await fetch(url, {
      method: 'POST', body: line, headers, redirect: 'error', signal: AbortSignal.timeout(60_000),
    })
    if (response.status === 202 && id === undefined) return
    const reply: unknown = await response.json().catch(() => null)
    if (reply && typeof reply === 'object' && 'jsonrpc' in reply && reply.jsonrpc === '2.0') {
      if (method === 'initialize') {
        const initialized = v.safeParse(v.object({ result: v.object({ protocolVersion: v.string() }) }), reply)
        if (initialized.success) negotiatedVersion = initialized.output.result.protocolVersion
      }
      if (id !== undefined) send(reply)
      return
    }
    status = ' HTTP ' + response.status
  } catch {
    // 请求构造异常可能包含原始认证头，不能写入日志或响应。
    status = '（通信失败）'
  }
  console.error(`[${new Date().toISOString()}] MCP 转发失败${status}`)
  if (id !== undefined) error(id, -32000, '无法访问 MyPencil 服务，请检查地址、房间和令牌' + status)
}

// 保持输入顺序，避免紧随编辑请求的查询先于写入完成。
for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  if (line.trim()) await forward(line)
}
