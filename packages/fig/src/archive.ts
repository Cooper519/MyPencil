import { readFileSync } from 'node:fs'
import { getRawAsset, isSea } from 'node:sea'
import { constants, inflateRawSync, zstdCompressSync, zstdDecompressSync } from 'node:zlib'
import { zipSync, unzipSync } from 'fflate'
import { Kiwi, type RecordData } from './kiwi.ts'

const MiB = 1024 * 1024
const LIMIT = 32 * MiB
const magic = Buffer.from('fig-kiwi')
const canvasName = 'canvas.fig'

export interface Archive {
  files: Record<string, Uint8Array>
  version: number
  schema: Uint8Array
  message: RecordData
  trailer?: Uint8Array
}

/** 仅在内存中处理 ZIP；同时限制条目数、总解压量、Kiwi 块解压量。 */
export function unpack(data: Uint8Array): Archive {
  if (data.length > LIMIT) throw Error('.fig 文件不能超过 32 MiB')
  const input = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
  let total = 0
  const names = new Set<string>()
  const files = input.subarray(0, 2).toString() === 'PK'
    ? unzipSync(data, { filter({ name, originalSize, size }) {
        total += originalSize
        if (names.has(name) || names.size >= 4096 || total > 64 * MiB || size > LIMIT ||
            /^[/\\]|[:\\\0]|(?:^|\/)\.\.(?:\/|$)/.test(name) || Object.hasOwn(Object.prototype, name)) {
          throw Error('ZIP 条目不合法或解压量过大')
        }
        names.add(name)
        return true
      } })
    : { [canvasName]: input }
  const canvas = files[canvasName]
  if (!canvas) throw Error('ZIP 缺少 canvas.fig')
  const bytes = Buffer.from(canvas.buffer, canvas.byteOffset, canvas.byteLength)
  if (bytes.length < 20 || !bytes.subarray(0, 8).equals(magic)) throw Error('仅支持 fig-kiwi 设计文件')
  const version = bytes.readUInt32LE(8)
  let pos = 12
  const chunk = () => {
    const len = bytes.readUInt32LE(pos)
    const start = pos + 4
    pos = start + len
    if (!len || pos > bytes.length) throw Error('Kiwi 块长度无效')
    return bytes.subarray(start, pos)
  }
  const schema = chunk()
  const dataChunk = chunk()
  const kiwi = new Kiwi(inflateRawSync(schema, { maxOutputLength: MiB }))
  const maxOutputLength = 64 * MiB
  const raw = dataChunk.readUInt32LE(0) === 0xfd2fb528
    ? zstdDecompressSync(dataChunk, { maxOutputLength, params: { [constants.ZSTD_d_windowLogMax]: 26 } })
    : inflateRawSync(dataChunk, { maxOutputLength })
  const message = kiwi.decode(raw)
  const trailer = bytes.subarray(pos)
  if (!Array.isArray(message.nodeChanges)) throw Error('Kiwi 缺少设计节点')
  return { files, version, schema, message, trailer }
}

/** 写回时沿用原 schema、附加块和图片等资源；只有设计数据重新编码为 Zstd。 */
export function pack({ files, schema, version, message, trailer }: Archive) {
  const kiwi = new Kiwi(inflateRawSync(schema, { maxOutputLength: MiB }))
  const raw = kiwi.encode(message)
  const payload = zstdCompressSync(raw, { pledgedSrcSize: raw.length })
  const header = Buffer.alloc(16)
  magic.copy(header)
  header.writeUInt32LE(version, 8)
  header.writeUInt32LE(schema.length, 12)
  const size = Buffer.alloc(4)
  size.writeUInt32LE(payload.length)
  const canvas = Buffer.concat([header, schema, size, payload, trailer ?? Buffer.alloc(0)])
  const zipped = zipSync({ ...files, [canvasName]: canvas }, { level: 1 })
  if (zipped.length > LIMIT) throw Error('导出的 .fig 超过 32 MiB，无法重新导入')
  return zipped
}

export function blankArchive(): Archive {
  const meta = {
    file_name: 'MyPencil', exported_at: new Date().toISOString(),
    client_meta: {
      background_color: { r: 0.96, g: 0.96, b: 0.96, a: 1 },
      thumbnail_size: { width: 0, height: 0 },
      render_coordinates: { x: 0, y: 0, width: 0, height: 0 }
    }
  }
  const doc = { sessionID: 0, localID: 0 }
  return {
    files: { 'meta.json': Buffer.from(JSON.stringify(meta)) },
    version: 101,
    schema: isSea() ? new Uint8Array(getRawAsset('schema.deflate')) : readFileSync(new URL('./schema.deflate', import.meta.url)),
    message: {
      type: 'NODE_CHANGES', sessionID: 0, ackID: 0, blobs: [],
      nodeChanges: [
        { guid: doc, type: 'DOCUMENT', name: 'MyPencil', phase: 'CREATED' },
        { guid: { sessionID: 0, localID: 1 }, parentIndex: { guid: doc, position: '!' },
          type: 'CANVAS', name: '画布', phase: 'CREATED', visible: true,
          backgroundColor: meta.client_meta.background_color, backgroundEnabled: true }
      ]
    }
  }
}
