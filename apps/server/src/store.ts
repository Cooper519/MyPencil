import { DatabaseSync } from 'node:sqlite'
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib'
import { Room } from '@mypencil/collab'
import { readImages } from '@mypencil/fig'
import type { Scene } from '@mypencil/scene-graph'
import * as Y from 'yjs'
import { posters } from './posters.ts'

export function log(message:string) {
  console.info('['+new Date().toISOString()+'] '+message)
}

export class PersistenceError extends Error {}

/** 保留文档时钟和删除集。压实为 V2 快照，而不是重新导入 JSON，否则离线副本无法继续合并。 */
export function roomStore(file:string) {
  const db=new DatabaseSync(file)
  db.exec(`
    PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS updates(seq INTEGER PRIMARY KEY, room TEXT NOT NULL, data BLOB NOT NULL);
    CREATE INDEX IF NOT EXISTS by_room ON updates(room,seq);
    CREATE TABLE IF NOT EXISTS originals(room TEXT PRIMARY KEY, data BLOB NOT NULL);
  `)
  const append=db.prepare('INSERT INTO updates(room,data) VALUES(?,?)')
  const load=db.prepare('SELECT data FROM updates WHERE room=? ORDER BY seq')
  const remove=db.prepare('DELETE FROM updates WHERE room=?')
  const original=db.prepare('SELECT data FROM originals WHERE room=?')
  const replace=db.prepare('INSERT OR REPLACE INTO originals(room,data) VALUES(?,?)')
  // Map 的插入顺序就是最近访问顺序，同时限制房间数和解包后的位图总字节数。
  const images=new Map<string,{files:Map<string,Uint8Array>;bytes:number}>()
  let imageBytes=0
  function forgetImages(name:string) {
    imageBytes-=images.get(name)?.bytes ?? 0
    images.delete(name)
  }

  function atomic(run:()=>void) {
    db.exec('BEGIN IMMEDIATE')
    try { run(); db.exec('COMMIT') }
    catch(error) { if(db.isTransaction) db.exec('ROLLBACK'); throw error }
  }

  function open(name:string) {
    const doc=new Y.Doc()
    let count=0
    for(const row of load.iterate(name)){
      if(!(row.data instanceof Uint8Array)) throw new Error('损坏的协作记录')
      Y.applyUpdateV2(doc,zstdDecompressSync(row.data))
      count++
    }
    const fresh=count===0
    // 候选副本已包含本次修改。原件和替换后的快照须一起提交，成功后房间才发布增量。
    const room=new Room(doc,(update,candidate,source)=>{
      try {
        if(!source && count<64) {
          append.run(name,zstdCompressSync(update))
          count++
          return
        }
        const data=zstdCompressSync(Y.encodeStateAsUpdateV2(candidate))
        atomic(()=>{
          if(source) replace.run(name,source)
          remove.run(name)
          append.run(name,data)
        })
        count=1
        if(source) forgetImages(name)
        log('压实房间 '+name+'，快照 '+data.length+' 字节')
      } catch(cause) {
        log('房间 '+name+' 持久化失败：'+(cause instanceof Error?cause.message:'未知错误'))
        throw new PersistenceError('房间持久化失败，请稍后重试',{cause})
      }
    })
    if(fresh && name==='main') room.replace(posters())
    else room.read()
    log('加载房间 '+name)
    return {
      room,
      accessed: Date.now(),
      original() {
        const value=original.get(name)?.data
        return value instanceof Uint8Array ? value : undefined
      },
      image(key:string) {
        const cached=images.get(name)
        if(cached) {
          images.delete(name)
          images.set(name,cached)
          return cached.files.get(key)
        }
        const data=this.original()
        if(!data) return
        const files=readImages(data)
        let bytes=0
        for(const file of files.values()) bytes+=file.byteLength
        images.set(name,{files,bytes})
        imageBytes+=bytes
        while(images.size>4 || imageBytes>64*1024*1024) {
          const oldest=images.keys().next().value
          if(oldest===undefined) break
          forgetImages(oldest)
        }
        return files.get(key)
      },
      import(scene:Scene, data:Uint8Array) {
        room.replace(scene,data)
      },
      close() { forgetImages(name); room.destroy(); doc.destroy() }
    }
  }
  const active=new Map<string,ReturnType<typeof open>>()
  // 每个请求重新获取房间。在线或刚由无头入口访问的文档保留在内存中。
  const cleanup=setInterval(()=>{
    for(const [name,entry] of active) {
      if(entry.room.connected || Date.now()-entry.accessed<300000) continue
      entry.close()
      active.delete(name)
    }
  },60000)
  cleanup.unref()
  return {
    get(name:string) {
      const found=active.get(name)
      if(found) { found.accessed=Date.now(); return found }
      const entry=open(name)
      active.set(name,entry)
      return entry
    },
    close() {
      clearInterval(cleanup)
      for(const entry of active.values()) entry.close()
      active.clear()
      db.close()
    }
  }
}
