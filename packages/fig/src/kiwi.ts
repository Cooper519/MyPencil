/** 解释文件内的 Kiwi 二进制 schema；不拼接或执行由输入生成的脚本。 */
export type RecordData = Record<string, unknown>
type Field = { name: string; id: number; type: number; array: boolean }
type Definition = { kind: number; byId: Map<number, Field>; byName: Map<string, Field> }
const ENUM = 0, STRUCT = 1, MESSAGE = 2
const BOOL = -1, BYTE = -2, INT = -3, UINT = -4, FLOAT = -5, STRING = -6, INT64 = -7, UINT64 = -8

function check(condition: unknown): asserts condition {
  if (!condition) throw Error('Kiwi 字段无效、数据截断或超过解析限制')
}

class Reader {
  data: Buffer
  pos = 0
  budget = 3_000_000
  constructor(input: Uint8Array) {
    this.data = Buffer.from(input.buffer, input.byteOffset, input.byteLength)
  }
  byte() {
    return this.data.readUInt8(this.pos++)
  }
  uint() {
    let n = 0
    for (let shift = 0; shift <= 28; shift += 7) {
      const b = this.byte()
      check(shift !== 28 || b < 16)
      n |= (b & 127) << shift
      if (b < 128) return n >>> 0
    }
    throw Error('Kiwi 无符号整数超出范围')
  }
  int() {
    const value = this.uint()
    return (value >>> 1) ^ -(value & 1)
  }
  str() {
    const end = this.data.indexOf(0, this.pos)
    check(end >= 0)
    const result = this.data.toString('utf8', this.pos, end)
    this.pos = end + 1
    return result
  }
  float() {
    // Kiwi 把 IEEE 754 指数旋到首字节，零值只占一个字节。
    if (this.data[this.pos] === 0) { this.pos++; return 0 }
    const bits = this.data.readUInt32LE(this.pos)
    this.pos += 4
    scratch.setInt32(0, (bits >>> 9) | (bits << 23))
    return scratch.getFloat32(0)
  }
  big(signed: boolean) {
    let n = 0n
    for (let shift = 0n; shift <= 56n; shift += 7n) {
      const b = this.byte()
      n |= BigInt(shift === 56n ? b : b & 127) << shift
      if (b < 128) break
    }
    return signed ? (n >> 1n) ^ -(n & 1n) : n
  }
  bytes(len: number) {
    const start = this.pos
    this.pos += len
    check(this.pos <= this.data.length)
    return this.data.subarray(start, this.pos)
  }
}

const scratch = new DataView(new ArrayBuffer(4))

class Writer {
  data = Buffer.allocUnsafe(4096)
  pos = 0
  reserve(len: number) {
    const size = this.pos + len
    if (size <= this.data.length) return
    check(size <= 64 * 1024 * 1024)
    const next = Buffer.allocUnsafe(Math.max(this.data.length * 2, size))
    this.data.copy(next, 0, 0, this.pos)
    this.data = next
  }
  byte(v: number) {
    this.reserve(1)
    this.data[this.pos++] = v
  }
  uint(v: number) {
    check(v >= 0 && v <= 0xffffffff && Number.isInteger(v))
    while (v >= 128) {
      this.byte(v | 128)
      v >>>= 7
    }
    this.byte(v)
  }
  float(v: number) {
    scratch.setFloat32(0, v)
    const n = scratch.getUint32(0)
    const bits = ((n << 9) | (n >>> 23)) >>> 0
    if ((bits & 255) === 0) return this.byte(0)
    this.reserve(4)
    this.pos = this.data.writeUInt32LE(bits, this.pos)
  }
  big(v: bigint, signed: boolean) {
    let n = signed ? (v << 1n) ^ (v >> 63n) : v
    for (let i = 0; i < 8 && n >= 128n; i++) {
      this.byte(Number(n & 127n) | 128)
      n >>= 7n
    }
    this.byte(Number(n))
  }
  bytes(v: Uint8Array) {
    this.reserve(v.length)
    this.data.set(v, this.pos)
    this.pos += v.length
  }
}

/** 枚举保留未知数值；结构体按顺序，消息按字段编号并以 0 终止。 */
export class Kiwi {
  definitions: Definition[] = []
  message = -1
  constructor(schema: Uint8Array) {
    const input = new Reader(schema)
    const count = input.uint()
    check(count <= 4096)
    let fields = 0
    for (let i = 0; i < count; i++) {
      if (input.str() === 'Message') this.message = i
      const kind = input.byte()
      const size = input.uint()
      fields += size
      check(kind <= MESSAGE && fields <= 50_000)
      const def: Definition = { kind, byId: new Map(), byName: new Map() }
      for (let j = 0; j < size; j++) {
        const name = input.str(), type = input.int(), array = Boolean(input.byte() & 1), id = input.uint()
        check(name.length < 512 && !def.byName.has(name) && type >= UINT64 && type < count)
        check(kind !== MESSAGE || (id > 0 && !def.byId.has(id)))
        const field = { name, type, array, id }
        def.byId.set(id, field)
        def.byName.set(name, field)
      }
      this.definitions.push(def)
    }
    check(this.definitions[this.message]?.kind === MESSAGE && input.pos === schema.length)
  }

  decode(data: Uint8Array): RecordData {
    const input = new Reader(data)
    const read = (type: number, depth: number): unknown => {
      check(depth <= 100 && --input.budget >= 0)
      switch (type) {
        case BOOL: return Boolean(input.byte())
        case BYTE: return input.byte()
        case INT: return input.int()
        case UINT: return input.uint()
        case FLOAT: return input.float()
        case STRING: return input.str()
        case INT64: case UINT64: return input.big(type === INT64)
      }
      const def = this.definitions[type]
      check(def)
      if (def.kind === ENUM) {
        const id = input.uint()
        return def.byId.get(id)?.name ?? id
      }
      const obj: RecordData = Object.create(null)
      const field = (f: Field) => {
        if (!f.array) return read(f.type, depth + 1)
        const len = input.uint()
        if (f.type === BYTE) return input.bytes(len)
        check(len <= input.budget)
        const values: unknown[] = []
        for (let i = 0; i < len; i++) values.push(read(f.type, depth + 1))
        return values
      }
      if (def.kind === STRUCT) {
        for (const f of def.byName.values()) obj[f.name] = field(f)
      } else {
        for (let id = input.uint(); id; id = input.uint()) {
          const f = def.byId.get(id)
          check(f && !Object.hasOwn(obj, f.name))
          obj[f.name] = field(f)
        }
      }
      return obj
    }
    const result = read(this.message, 0)
    check(input.pos === data.length)
    return result as RecordData
  }

  encode(message: RecordData) {
    const out = new Writer()
    const write = (type: number, value: unknown, depth: number): void => {
      check(depth <= 100 && value !== undefined)
      switch (type) {
        case BOOL: return out.byte(value ? 1 : 0)
        case BYTE: return out.byte(Number(value))
        case INT: return out.uint(((Number(value) << 1) ^ (Number(value) >> 31)) >>> 0)
        case UINT: return out.uint(Number(value))
        case FLOAT: return out.float(Number(value))
        case STRING:
          check(typeof value === 'string' && !value.includes('\0'))
          out.bytes(Buffer.from(value))
          return out.byte(0)
        case INT64: case UINT64:
          check(typeof value === 'bigint')
          return out.big(value, type === INT64)
      }
      const def = this.definitions[type]
      check(def)
      if (def.kind === ENUM) {
        const id = typeof value === 'number' ? value : def.byName.get(String(value))?.id
        check(id !== undefined)
        return out.uint(id)
      }
      check(value && typeof value === 'object')
      const obj = value as RecordData
      const field = (f: Field, v: unknown) => {
        if (!f.array) return write(f.type, v, depth + 1)
        check(Array.isArray(v) || v instanceof Uint8Array)
        out.uint(v.length)
        if (f.type === BYTE && v instanceof Uint8Array) return out.bytes(v)
        for (const item of v) write(f.type, item, depth + 1)
      }
      if (def.kind === STRUCT) {
        for (const f of def.byName.values()) field(f, obj[f.name])
      } else {
        for (const [name, v] of Object.entries(obj)) {
          if (v === undefined) continue
          const f = def.byName.get(name)
          if (!f) throw Error('源文件 schema 无法表达字段：' + name)
          out.uint(f.id)
          field(f, v)
        }
        out.byte(0)
      }
    }
    write(this.message, message, 0)
    return out.data.subarray(0, out.pos)
  }
}
