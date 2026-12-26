import { createServer, type IncomingMessage } from 'node:http'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'
import { getRawAsset, isSea } from 'node:sea'
import { gunzipSync } from 'node:zlib'
import { Hono } from 'hono'
import { WebSocketServer } from 'ws'
import { readFig, writeFig } from '@mypencil/fig'
import { handleMcp } from '@mypencil/mcp'
import type { Role } from '@mypencil/scene-graph'
import { roomStore, log, PersistenceError } from './store.ts'

interface Config { file:string; token:string; port:number; origin?:string }
export const safeName=/^[a-zA-Z0-9_-]{1,64}$/
const types:Record<string,string>={
  '.html':'text/html; charset=utf-8','.css':'text/css','.js':'text/javascript',
  '.svg':'image/svg+xml','.wasm':'application/wasm','.png':'image/png','.woff2':'font/woff2'
}
function same(a:string,b:string) {
  const x=Buffer.from(a),y=Buffer.from(b)
  return x.length===y.length && timingSafeEqual(x,y)
}

/** gzip 缺省权重为 1；只接受 0 到 1 之间、最多三位小数的合法正权重。 */
function acceptsGzip(header='') {
  return header.split(',').some(value=>{
    const match=/^gzip(?:\s*;\s*q=(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?$/i.exec(value.trim())
    return match!==null && Number(match[1] ?? 1)>0
  })
}

/** 单文件只携带一份预压缩资源；不接受 gzip 的客户端才需要即时解压。 */
async function webAsset(path:string,packed:boolean,compressed:boolean) {
  if(!isSea()) return readFile(new URL('../../web/dist'+path+(compressed?'.gz':''),import.meta.url))
  const bytes=Buffer.from(getRawAsset(path+(packed?'.gz':'')))
  return packed && !compressed ? gunzipSync(bytes) : bytes
}

/** 仅在回环监听。启用反向代理时额外校验外部 Host/Origin，不信任转发头。 */
export async function start(config:Config) {
  if(!/^[A-Za-z0-9_-]{16,128}$/.test(config.token)) throw new Error('编辑密钥需要 16–128 位字母、数字、_ 或 -')
  const external=config.origin ? new URL(config.origin) : undefined
  if(external && external.protocol!=='https:') throw new Error('外部地址必须使用 HTTPS')
  const store=roomStore(config.file)
  const app=new Hono<{Variables:{role:Role;room:string}}>()
  const ws=new WebSocketServer({noServer:true,maxPayload:16*1024*1024,handleProtocols:p=>p.has('mypencil')?'mypencil':false})
  const capability=(room:string,role:Role)=>createHmac('sha256',config.token).update(room+':'+role).digest('base64url')
  function authorize(room:string,token:string):Role|undefined {
    if(!safeName.test(room)) return
    if(same(token,config.token)||same(token,capability(room,'edit'))) return 'edit'
    if(same(token,capability(room,'view'))) return 'view'
  }

  app.use('*',async(c,next)=>{
    if (c.req.path.startsWith('/api/') || c.req.path==='/mcp'){
      const room=(c.req.path==='/mcp'?c.req.header('x-room'):c.req.query('room')) ?? 'main'
      const auth=c.req.header('authorization') ?? ''
      const role=auth.startsWith('Bearer ') && authorize(room,auth.slice(7))
      if(!role) return c.json({error:'请使用有效的房间邀请链接或令牌'},401)
      c.set('role',role)
      c.set('room',room)
      c.header('Cache-Control','no-store')
    }
    await next()
  })
  app.get('/api/session',c=>{
    const role=c.get('role'), room=c.get('room')
    return c.json({role,viewToken:capability(room,'view'),editToken:role==='edit'?capability(room,'edit'):undefined})
  })
  app.get('/api/images/:key',c=>{
    const key=c.req.param('key')
    if(!/^[a-zA-Z0-9_.-]{1,128}$/.test(key)) return c.notFound()
    const data=store.get(c.get('room')).image(key)
    if(!data) return c.notFound()
    return new Response(Buffer.from(data),{headers:{'Content-Type':'application/octet-stream','Cache-Control':'no-store'}})
  })
  app.get('/api/fig',c=>{
    const entry=store.get(c.get('room'))
    let data
    try { data=writeFig(entry.room.read(),entry.original()) }
    catch(error) { return c.json({error:error instanceof Error ? error.message.slice(0,240) : '无法生成 .fig'},422) }
    return new Response(Buffer.from(data),{headers:{
      'Content-Type':'application/octet-stream',
      'Content-Disposition':'attachment; filename="'+c.get('room')+'.fig"'
    }})
  })
  app.post('/api/fig',async c=>{
    if(c.get('role')!=='edit') return c.json({error:'看稿权限不能导入文件'},403)
    const data=new Uint8Array(await c.req.arrayBuffer())
    let scene
    try { scene=readFig(data) }
    catch(error) { return c.json({error:error instanceof Error ? error.message.slice(0,240) : '无法解析 .fig'},400) }
    store.get(c.get('room')).import(scene,data)
    log('导入房间 '+c.get('room')+'，'+scene.nodes.length+' 个图层')
    return c.json({ok:true})
  })
  app.all('/mcp',c=>{
    const {room}=store.get(c.get('room'))
    const role=c.get('role')
    return handleMcp(c.req.raw,{
      role,read:()=>room.read(),render:()=>room.render(),
      write:actions=>{
        if(role!=='edit') throw new Error('看稿权限不能写入')
        return room.write(actions)
      }
    })
  })
  app.get('*',async c=>{
    const path=c.req.path==='/'?'/index.html':c.req.path
    if(!/^\/(?:index\.html|mark\.svg|assets\/[a-zA-Z0-9._-]+)$/.test(path)) return c.notFound()
    const type=types[extname(path)]
    if(!type) return c.notFound()
    try {
      const packed=/\.(js|css|wasm)$/.test(path)
      const compressed=packed && acceptsGzip(c.req.header('accept-encoding'))
      const bytes=await webAsset(path,packed,compressed)
      return new Response(bytes,{headers:{
        'Content-Type':type, 'Content-Length':String(bytes.length), Vary:'Accept-Encoding',
        'Cache-Control':path.startsWith('/assets/')?'public, max-age=31536000, immutable':'no-cache',
        ...(compressed && {'Content-Encoding':'gzip'})
      }})
    } catch { return c.text(isSea()?'找不到内嵌资源。':'找不到资源，请在项目根目录运行 pnpm build。',404) }
  })
  app.onError((error,c)=>{
    log('处理请求失败：'+error.name)
    return c.json({error:'服务端操作失败，请检查文档和存储状态'},500)
  })

  function requestURL(req:IncomingMessage) {
    const host=req.headers.host
    const site=external && external.host===host ? external.origin :
      host==='127.0.0.1:'+port || host==='localhost:'+port ? 'http://'+host : null
    if(!site || (req.headers.origin!==undefined && req.headers.origin!==site)) return
    if(!req.url?.startsWith('/') || req.url.startsWith('//')) return
    const parsed=new URL(req.url,site)
    return parsed.origin===site ? parsed : undefined
  }
  const server=createServer(async(req,res)=>{
    try {
      const url=requestURL(req)
      if(!url) { res.writeHead(403).end(); return }
      const limit=url.pathname==='/api/fig'?32*1024*1024:2*1024*1024
      const chunks:Buffer[]=[]
      let size=0
      for await(const chunk of req) {
        size+=chunk.length
        if(size>limit) {
          res.writeHead(413,{'Content-Type':'application/json'}).end(JSON.stringify({error:'请求超过大小限制'}))
          return
        }
        chunks.push(chunk)
      }
      const headers=new Headers()
      for(const [key,value] of Object.entries(req.headers)) if(value) headers.set(key,Array.isArray(value)?value.join(', '):value)
      const request=new Request(url,{method:req.method,headers,body:size?Buffer.concat(chunks):undefined})
      const response=await app.fetch(request)
      res.writeHead(response.status,{
        'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY',
        ...Object.fromEntries(response.headers)
      })
      if(response.body) for await (const bytes of response.body) {
        if(res.destroyed) break
        res.write(bytes)
      }
      res.end()
    } catch {
      if(!res.headersSent) res.writeHead(400)
      res.end()
    }
  })
  server.on('upgrade',(req,socket,head)=>{
    const url=requestURL(req)
    if(!url || url.pathname!=='/ws') { socket.destroy(); return }
    const name=url.searchParams.get('room') ?? 'main'
    const [protocol,token]=req.headers['sec-websocket-protocol']?.split(/,\s*/) ?? []
    const role=protocol==='mypencil' && authorize(name,token ?? '')
    ws.handleUpgrade(req,socket,head,client=>{
      client.on('error',()=>client.terminate())
      if(!role) { client.close(4401,'无效邀请'); return }
      try {
        const connection=store.get(name).room.connect(role,frame=>{
          if(client.bufferedAmount>32*1024*1024) client.terminate()
          else if(client.readyState===client.OPEN) client.send(frame)
        })
        client.on('close',connection.close)
        client.on('message',(data,binary)=>{
          try {
            const buffer=Array.isArray(data)?Buffer.concat(data):Buffer.isBuffer(data)?data:Buffer.from(data)
            connection.receive(binary?buffer:buffer.toString())
          } catch(error) {
            if(error instanceof PersistenceError) client.close(1011,error.message)
            else client.close(1008,'协作更新无效或没有权限')
          }
        })
      } catch { client.close(1011,'房间载入失败') }
    })
  })
  server.listen(config.port,'127.0.0.1')
  await once(server,'listening')
  const address=server.address()
  if(!address || typeof address==='string') throw new Error('没有监听端口')
  const port=address.port
  const base='http://127.0.0.1:'+port
  log('服务就绪 '+base)
  return {base,capability,async close() {
    for(const client of ws.clients) client.terminate()
    ws.close()
    server.close()
    await once(server,'close')
    store.close()
  }}
}
