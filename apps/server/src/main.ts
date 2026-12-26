import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { safeName, start } from './server.ts'
import { log } from './store.ts'

const directory=resolve(process.env.MYPENCIL_DATA ?? '.mypencil')
const room=process.env.MYPENCIL_ROOM ?? 'main'
if(!safeName.test(room)) throw new Error('房间名需要 1–64 位字母、数字、_ 或 -')
mkdirSync(directory,{recursive:true,mode:0o700})
const key=join(directory,'secret')
function localSecret() {
  if(!existsSync(key)) writeFileSync(key,randomBytes(32).toString('base64url'),{mode:0o600,flag:'wx'})
  return readFileSync(key,'utf8').trim()
}
const app=await start({
  file:join(directory,'rooms.sqlite'),token:process.env.MYPENCIL_TOKEN ?? localSecret(),
  port:Number(process.env.PORT ?? '4310'),origin:process.env.MYPENCIL_ORIGIN
})
// 启动页仅含指定房间的编辑能力，不能经静态服务访问；不把令牌打印到日志或 HTTP 查询串。
export const file=join(directory,'open.html')
const url=app.base+'/?room='+room+'#token='+app.capability(room,'edit')
writeFileSync(file,'<!doctype html><meta charset="utf-8"><title>MyPencil</title><meta http-equiv="refresh" content="0;url='+url+'"><a href="'+url+'">打开画布</a>',{mode:0o600})
log('请在本机浏览器打开 '+file)
async function shutdown() {
  await app.close()
  log('已停止服务')
}
process.once('SIGINT',shutdown)
process.once('SIGTERM',shutdown)
