import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { gzipSync, zstdCompressSync } from 'node:zlib'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WebSocket } from 'ws'
import * as Y from 'yjs'
import { Room } from '@mypencil/collab'
import { writeFig } from '@mypencil/fig'
import { pack, unpack } from '../../../packages/fig/src/archive.ts'
import { start } from './server.ts'
import { roomStore } from './store.ts'

function call(name:string,args:object={}) {
  return JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})
}

test('静态资源按 gzip 权重选择表示，零权重和非法值返回原文',async t=>{
  // 测试不要求先构建 Web，使用独立文件名，避免改写已有资源。
  const dir=fileURLToPath(new URL('../../web/dist/assets/',import.meta.url))
  const name=randomUUID()+'.js'
  const path=join(dir,name)
  mkdirSync(dir,{recursive:true})
  t.after(()=>{ rmSync(path,{force:true}); rmSync(path+'.gz',{force:true}) })
  writeFileSync(path,'测试资源')
  writeFileSync(path+'.gz',gzipSync('测试资源'))
  const app=await start({token:randomUUID(),file:':memory:',port:0})
  t.after(()=>app.close())
  for(const [encoding,gzip] of [
    ['br, gzip;q=0.8',true],['GZip; q=1.0, br;q=0.8',true],['gzip',true],['gzip;q=0.001',true],
    ['gzip;q=0',false],['gzip;q=0.0',false],['gzip;q=-1',false],['gzip;q=1.01',false],
    ['gzip;q=0.0001',false],['gzip;q=abc',false],['gzip123',false]
  ] as const) {
    const response=await fetch(app.base+'/assets/'+name,{headers:{'Accept-Encoding':encoding}})
    assert.equal(response.status,200)
    assert.equal(response.headers.get('content-encoding'),gzip?'gzip':null,encoding)
    assert.equal(await response.text(),'测试资源')
  }
})

test('无浏览器：HTTP 与 stdio 共用文档，在线端收到差量，只读令牌不能写或跨房间',{timeout:20000},async t=>{
  const app=await start({token:randomUUID(),file:':memory:',port:0})
  t.after(()=>app.close())
  const edit=app.capability('test','edit')
  const view=app.capability('test','view')
  const http=(body:string,token=edit,room='test')=>fetch(app.base+'/mcp',{
    method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json',
      Accept:'application/json, text/event-stream','X-Room':room},body
  })
  const create=call('create_node',{node:{id:'a',type:'rect',name:'原始'}})
  assert.equal((await http(create,view,'other')).status,401)
  assert.equal((await http(create,'')).status,401)
  assert.equal((await (await http(create,view)).json()).result.isError,true)
  const response=await (await http(create)).json()
  assert.equal(JSON.parse(response.result.content[0].text).name,'原始')
  const bridge=spawn(process.execPath,[fileURLToPath(new URL('../../../packages/mcp/src/stdio.ts',import.meta.url))],
    {env:{...process.env,MYPENCIL_URL:app.base+'/mcp',MYPENCIL_ROOM:'test',MYPENCIL_TOKEN:edit}})
  const lines:Buffer[]=[]
  bridge.stdout.on('data',chunk=>lines.push(chunk))
  bridge.stdin.end(call('update_node',{id:'a',patch:{name:'来自命令行'}})+'\n')
  const [exit]=await once(bridge,'close')
  assert.equal(exit,0)
  assert.match(Buffer.concat(lines).toString(),/来自命令行/)
  const data=await (await http(call('get_nodes',{ids:['a']}),view)).json()
  assert.equal(JSON.parse(data.result.content[0].text)[0].name,'来自命令行')
  assert.equal((await (await http(call('export_png'))).json()).result.isError,true)
  const socket=new WebSocket(app.base.replace('http','ws')+'/ws?room=test',['mypencil',view])
  t.after(()=>socket.terminate())
  const doc=new Y.Doc()
  await once(socket,'open')
  const ready=Promise.withResolvers<void>()
  const changed=Promise.withResolvers<void>()
  let initial=false
  socket.on('message',(frame:Buffer,binary)=>{
    if(binary) {
      assert.equal(frame[0],1)
      Y.applyUpdateV2(doc,frame.subarray(1))
      if(initial) changed.resolve()
    } else if(JSON.parse(frame.toString()).type==='ready') {
      initial=true
      ready.resolve()
    }
  })
  socket.send(Uint8Array.of(0,...Y.encodeStateVector(doc)))
  await ready.promise
  const mirror=new Room(doc)
  assert.equal(mirror.read().nodes[0].name,'来自命令行')
  await http(call('update_node',{id:'a',patch:{x:80}}))
  await changed.promise
  assert.equal(mirror.read().nodes[0].x,80)
  const closed=once(socket,'close')
  socket.send(Uint8Array.of(1,0))
  assert.equal((await closed)[0],1008)
  mirror.destroy()
  doc.destroy()
})

test('原生文件导入导出；坏文件和只读操作均不改稿',async t=>{
  const app=await start({token:randomUUID(),file:':memory:',port:0})
  t.after(()=>app.close())
  const url=app.base+'/api/fig'
  const headers={Authorization:'Bearer '+app.capability('main','edit')}
  const initial=await fetch(url,{headers})
  assert.equal(initial.status,200)
  const bytes=await initial.arrayBuffer()
  assert.equal(Buffer.from(bytes).subarray(0,2).toString(),'PK')
  const post=(body:ArrayBuffer|string,auth=headers)=>fetch(url,{headers:auth,method:'POST',body})
  assert.equal((await post(bytes,{Authorization:'Bearer '+app.capability('main','view')})).status,403)
  assert.equal((await post(bytes)).status,200)
  assert.equal((await post('坏文件')).status,400)
  assert.equal((await fetch(url,{headers})).status,200)
  const denied=await fetch(app.base+'/api/session',{headers:{...headers,Origin:'https://invalid.example'}})
  assert.equal(denied.status,403)
})

test('多次写入触发压实，关闭重开仍有最新图层且房间相互隔离',()=>{
  const temp=mkdtempSync(join(tmpdir(),'mypencil-'))
  const file=join(temp,'test.sqlite')
  let store=roomStore(file)
  try {
    const {room}=store.get('a')
    room.write([{kind:'create',node:{id:'one',type:'rect'}}])
    for(let i=1;i<=70;i++) room.write([{kind:'update',id:'one',patch:{x:i}}])
    store.close()
    store=roomStore(file)
    assert.equal(store.get('a').room.read().nodes[0].x,70)
    assert.equal(store.get('b').room.read().nodes.length,0)
  } finally {
    store.close()
    rmSync(temp,{recursive:true})
  }
})

for(const mode of ['写入','替换','同步','导入','压实']) {
  test('SQLite 拒绝'+mode+'时不广播、不改变权威文档，恢复后可重试',()=>{
    const temp=mkdtempSync(join(tmpdir(),'mypencil-'))
    const file=join(temp,'test.sqlite')
    const store=roomStore(file)
    const db=new DatabaseSync(file)
    const copy=new Y.Doc()
    try {
      const entry=store.get('test')
      const {room}=entry
      room.write([{kind:'create',node:{id:'a',type:'rect'}}])
      if(mode==='压实') for(let x=1;x<=62;x++) room.write([{kind:'update',id:'a',patch:{x}}])
      const before=room.read()
      const frames:(string|Uint8Array)[]=[]
      const viewer=room.connect('view',frame=>frames.push(frame))
      viewer.receive(Uint8Array.of(0,0))
      frames.length=0
      const editor=room.connect('edit',frame=>{
        if(typeof frame!=='string') Y.applyUpdateV2(copy,frame.subarray(1))
        else if(JSON.parse(frame).type==='ack') frames.push(frame)
      })
      editor.receive(Uint8Array.of(0,0))
      const vector=Y.encodeStateVector(copy)
      const mirror=new Room(copy)
      const next=mirror.write([{kind:'update',id:'a',patch:{x:100}}])
      const frame=Uint8Array.of(1,...Y.encodeStateAsUpdateV2(copy,vector))
      const original=writeFig(next)
      function change() {
        if(mode==='导入') entry.import(next,original)
        else if(mode==='替换') room.replace(next)
        else if(mode==='同步') editor.receive(frame)
        else room.write([{kind:'update',id:'a',patch:{x:100}}])
      }
      // 让实际 INSERT 在更新原件、删除旧快照之后报错，一并检查事务回滚。
      db.exec("CREATE TRIGGER fail BEFORE INSERT ON updates BEGIN SELECT RAISE(ABORT,'测试写入失败'); END")
      assert.throws(change,/写入失败|持久化失败/)
      assert.deepEqual(frames,[])
      assert.deepEqual(room.read(),before)
      assert.equal(entry.original(),undefined)
      const fresh=new Y.Doc()
      room.connect('view',data=>{ if(typeof data!=='string') Y.applyUpdateV2(fresh,data.subarray(1)) })
        .receive(Uint8Array.of(0,0))
      assert.deepEqual(new Room(fresh).read(),before)
      fresh.destroy()
      db.exec('DROP TRIGGER fail')
      change()
      assert.deepEqual(room.read(),next)
      assert.equal(frames.filter(f=>typeof f!=='string').length,1)
      if(mode==='导入') assert.deepEqual(entry.original(),original)
      if(mode==='压实') assert.equal(db.prepare('SELECT count(*) AS n FROM updates').get()?.n,1)
      mirror.destroy()
    } finally {
      copy.destroy()
      db.close()
      store.close()
      rmSync(temp,{recursive:true})
    }
  })
}

test('图片解包跨房间复用，按最近使用淘汰，导入只清理对应房间',t=>{
  const store=roomStore(':memory:')
  t.after(()=>store.close())
  const scene={nodes:[],variables:{}}
  const blank=writeFig(scene)
  const archive=unpack(blank)
  archive.files['images/a']=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/a9sAAAAASUVORK5CYII=','base64')
  const fig=pack(archive)
  const entries=['a','b','c','d','e'].map(key=>store.get(key))
  for(const entry of entries) entry.import(scene,fig)
  const [a,b,c,d,e]=entries
  const first=a.image('a'), second=b.image('a')
  assert.ok(first && second)
  c.image('a')
  d.image('a')
  assert.equal(a.image('a'),first)
  e.image('a')
  assert.notEqual(b.image('a'),second)
  assert.equal(a.image('a'),first)
  const other=b.image('a')
  a.import(scene,blank)
  assert.equal(a.image('a'),undefined)
  assert.equal(b.image('a'),other)
})

test('旧库的负间距可恢复，保留图层和文档时钟，后续写入仍按新规则校验',()=>{
  const temp=mkdtempSync(join(tmpdir(),'mypencil-'))
  const file=join(temp,'test.sqlite')
  let store=roomStore(file)
  try {
    const old=new Y.Doc()
    const previous=new Room(old)
    previous.write([{kind:'create',node:{id:'a',type:'frame',layout:'row',x:17}}])
    const nodes=old.getMap<Y.Map<Y.Map<unknown>>>('scene').get('nodes')
    nodes?.get('a')?.set('gap',-6)
    const db=new DatabaseSync(file)
    try {
      db.prepare('INSERT INTO updates(room,data) VALUES(?,?)').run('old',zstdCompressSync(Y.encodeStateAsUpdateV2(old)))
    } finally { db.close() }
    const {room}=store.get('old')
    assert.equal(room.read().nodes[0].gap,0)
    assert.throws(()=>room.write([{kind:'update',id:'a',patch:{gap:-1}}]))
    store.close()
    store=roomStore(file)
    store.get('old').room.connect('view',frame=>{
      if(typeof frame!=='string') Y.applyUpdateV2(old,frame.subarray(1))
    }).receive(Uint8Array.of(0,...Y.encodeStateVector(old)))
    assert.equal(nodes?.get('a')?.get('gap'),0)
    assert.equal(previous.read().nodes[0].x,17)
    previous.destroy()
    old.destroy()
  } finally {
    store.close()
    rmSync(temp,{recursive:true})
  }
})
