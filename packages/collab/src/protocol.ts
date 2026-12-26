import * as v from 'valibot'
import type { Role } from '@mypencil/scene-graph'

const number = v.pipe(v.number(), v.finite())
const point = { x: number, y: number }
const state = v.strictObject({
  name: v.pipe(v.string(), v.minLength(1), v.maxLength(64)),
  color: v.pipe(v.string(), v.regex(/^#[0-9a-f]{6}$/i)),
  cursor: v.nullable(v.strictObject(point)),
  selection: v.pipe(v.array(v.pipe(v.string(), v.maxLength(256))), v.maxLength(512)),
  viewport: v.strictObject({ ...point, zoom: v.pipe(number, v.gtValue(0)) }),
})
export type Presence = v.InferOutput<typeof state>
export type Peer = Presence & { id: string; role: Role }

export const fromClient = v.variant('type', [
  v.strictObject({ type: v.literal('presence'), state }),
  v.strictObject({ type: v.literal('renderer') }),
  v.strictObject({
    type: v.literal('rendered'),
    id: v.string(),
    png: v.nullable(v.pipe(v.string(), v.maxLength(16 * 1024 * 1024), v.regex(/^iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/))),
  }),
])

const role = v.picklist(['view', 'edit'])
export const fromRoom = v.variant('type', [
  v.strictObject({ type: v.literal('ready'), role }),
  v.strictObject({ type: v.literal('ack') }),
  v.strictObject({ type: v.literal('enter'), peer: v.strictObject({ ...state.entries, id: v.string(), role }) }),
  v.strictObject({ type: v.literal('leave'), id: v.string() }),
  v.strictObject({ type: v.literal('render'), id: v.string() }),
])

export type Control = v.InferOutput<typeof fromRoom>
export type Frame = Uint8Array | string

/** 0 为状态向量握手，1 为 Yjs V2 差量。临时在线状态单走文本帧，不写入 Y.Doc。 */
export function packet(tag: 0 | 1, data: Uint8Array) {
  const bytes = new Uint8Array(data.length + 1)
  bytes[0] = tag
  bytes.set(data, 1)
  return bytes
}
