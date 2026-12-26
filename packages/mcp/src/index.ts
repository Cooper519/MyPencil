/** 无头 MCP：请求只持有服务端已鉴权房间的能力，不创建第二份协作文档。 */
import {
  McpServer, WebStandardStreamableHTTPServerTransport, createMcpHandler, isLegacyRequest,
} from '@modelcontextprotocol/server'
import { toJsonSchema } from '@valibot/to-json-schema'
import * as v from 'valibot'
import {
  actionSchema, bounds, children, css, makeNode, nodeInputSchema, patchSchema, reorder,
  sceneNodeSchema, type Action, type Role, type Scene, type SceneNode,
} from '@mypencil/scene-graph'
import { align, alignment, duplicate, patch, select, summary, wrap } from './operations.ts'

export interface McpContext {
  role: Role
  read: () => Scene
  write: (actions: Action[]) => Scene
  render: () => Promise<string>
}

const { id, type, fill, name, x, y } = sceneNodeSchema.entries
const ids = v.pipe(v.array(id), v.minLength(1), v.maxLength(100))
const pagination = {
  offset: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0))),
  limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(100))),
}

/** 校验与工具说明共用场景定义。JSON 没有非有限数，finite 仍在运行时校验。 */
function input<const Entries extends v.ObjectEntries>(entries: Entries) {
  const schema = v.strictObject(entries)
  const describe = () => ({ ...toJsonSchema(schema, {
    target: 'draft-2020-12',
    overrideAction: ({ valibotAction, jsonSchema }) => valibotAction.type === 'finite' ? jsonSchema : undefined,
  }) })
  return { '~standard': { ...schema['~standard'], jsonSchema: { input: describe, output: describe } } }
}

function result(data: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(data) }] }
}

function page(nodes: SceneNode[], { offset = 0, limit = 50 }: { offset?: number; limit?: number }) {
  return result({ total: nodes.length, nodes: nodes.slice(offset, offset + limit).map(summary) })
}

function register(ctx: McpContext) {
  const server = new McpServer({ name: 'mypencil', version: '1.0.0' })
  const read = { readOnlyHint: true, openWorldHint: false }
  const edit = { readOnlyHint: false, openWorldHint: false }
  const write = (actions: Action[]) => {
    if (ctx.role !== 'edit') throw new Error('当前房间只允许查看，不能修改图稿')
    if (actions.length === 0) return ctx.read()
    const scene = ctx.write(actions)
    console.info(`[${new Date().toISOString()}] MCP 已提交 ${actions.length} 项编辑`)
    return scene
  }

  server.registerTool('get_document', {
    description: '获取当前房间权限、节点与变量数量、前 50 个根图层。节点坐标相对父级，单位为 px。',
    inputSchema: input({}), annotations: read,
  }, () => {
    const scene = ctx.read()
    const roots = children(scene, null)
    return result({
      role: ctx.role, nodeCount: scene.nodes.length, variableCount: Object.keys(scene.variables).length,
      rootCount: roots.length, roots: roots.slice(0, 50).map(summary),
    })
  })
  server.registerTool('list_children', {
    description: '按从底到顶的绘制顺序分页列出直接子图层，省略 parentId 列出根图层。',
    inputSchema: input({ parentId: v.optional(v.nullable(id)), ...pagination }), annotations: read,
  }, ({ parentId, ...options }) => {
    const scene = ctx.read()
    if (parentId) select(scene, [parentId])
    return page(children(scene, parentId ?? null), options)
  })
  server.registerTool('find_nodes', {
    description: '按名称或文字包含的关键词、类型、组件引用、填充变量筛选节点。多个筛选条件同时生效。',
    inputSchema: input({
      query: v.optional(name), type: v.optional(type), componentId: v.optional(id),
      fillVariable: v.optional(id), ...pagination,
    }), annotations: read,
  }, ({ query, type, componentId, fillVariable, ...options }) => {
    const key = query?.toLowerCase()
    return page(ctx.read().nodes.filter(node =>
      (!type || type === node.type) && (!componentId || componentId === node.componentId)
      && (!fillVariable || fillVariable === node.fillVariable)
      && (!key || node.name.toLowerCase().includes(key) || node.text.toLowerCase().includes(key))), options)
  })
  server.registerTool('get_nodes', {
    description: '按指定 ID 顺序读取完整持久属性，包括实例覆盖和变量绑定。',
    inputSchema: input({ ids }), annotations: read,
  }, ({ ids }) => result(select(ctx.read(), ids)))
  server.registerTool('measure', {
    description: '按持久几何数据获取画布包围盒；可提供第二个节点 otherId，返回水平和垂直净间距，重叠轴为 0。',
    inputSchema: input({ id, otherId: v.optional(id) }), annotations: read,
  }, ({ id, otherId }) => {
    const scene = ctx.read()
    const a = bounds(scene, id)
    if (!otherId) return result(a)
    const b = bounds(scene, otherId)
    return result({
      a, b, gapX: Math.max(0, a.x - b.x - b.width, b.x - a.x - a.width),
      gapY: Math.max(0, a.y - b.y - b.height, b.y - a.y - a.height),
    })
  })
  server.registerTool('inspect_css', {
    description: '读取节点对应的 CSS 声明，按当前颜色变量解析。',
    inputSchema: input({ ids }), annotations: read,
  }, ({ ids }) => {
    const scene = ctx.read()
    return result(select(scene, ids).map(node => {
      const fill = node.fillVariable ? scene.variables[node.fillVariable] ?? node.fill : node.fill
      return { id: node.id, css: css({ ...node, fill }) }
    }))
  })
  server.registerTool('list_variables', {
    description: '读取当前文档的颜色变量表。', inputSchema: input({}), annotations: read,
  }, () => result(ctx.read().variables))
  server.registerTool('export_png', {
    description: '通过可用渲染端获取 PNG。其他工具均可在没有渲染端时使用。',
    inputSchema: input({}), annotations: read,
  }, async () => ({ content: [{ type: 'image', mimeType: 'image/png', data: await ctx.render() }] }))

  server.registerTool('create_node', {
    description: '创建并返回一个节点。坐标相对父级，顺时针角度，颜色 #RRGGBB 或 #RRGGBBAA，未给 ID 时自动生成。',
    inputSchema: input({ node: nodeInputSchema }), annotations: edit,
  }, ({ node }) => {
    const created = makeNode(node)
    return result(select(write([{ kind: 'create', node: created }]), [created.id])[0])
  })
  server.registerTool('update_node', {
    description: '更新指定节点的属性并返回节点；修改 parentId 时提供新父级的局部坐标。ID 不可变。',
    inputSchema: input({ id, patch: patchSchema }), annotations: edit,
  }, ({ id, patch }) => result(select(write([{ kind: 'update', id, patch }]), [id])[0]))
  server.registerTool('delete_nodes', {
    description: '删除列出的节点及其全部子孙，请只提供所删子树根节点。',
    inputSchema: input({ ids }), annotations: { ...edit, destructiveHint: true },
  }, ({ ids }) => {
    write(ids.map(id => ({ kind: 'delete', id })))
    return result({ deleted: ids })
  })
  server.registerTool('batch_edit', {
    description: '按序原子提交创建、更新、删除、变量操作。批内如需引用新节点，创建时指定 ID。失败则不提交。',
    inputSchema: input({ actions: v.pipe(v.array(actionSchema), v.minLength(1), v.maxLength(500)) }),
    annotations: { ...edit, destructiveHint: true },
  }, ({ actions }) => {
    const created: string[] = []
    const batch = actions.map((action): Action => {
      if (action.kind !== 'create') return action
      const node = makeNode(action.node)
      created.push(node.id)
      return { kind: 'create', node }
    })
    write(batch)
    return result({ count: actions.length, created })
  })
  server.registerTool('move_nodes', {
    description: '按各自父级局部坐标统一平移指定图层，dx 为水平增量，dy 为垂直增量。',
    inputSchema: input({ ids, dx: x, dy: y }), annotations: edit,
  }, ({ ids, dx, dy }) => {
    const actions = select(ctx.read(), ids).map(n => patch(n, { x: n.x + dx, y: n.y + dy }))
    return result(select(write(actions), ids).map(({ id, x, y }) => ({ id, x, y })))
  })
  server.registerTool('duplicate_subtree', {
    description: '复制节点及子孙到同一父级，默认向右下各偏移 16px，返回副本根节点。最多 500 个节点。',
    inputSchema: input({ id, dx: v.optional(x), dy: v.optional(y) }), annotations: edit,
  }, ({ id, dx = 16, dy = 16 }) => {
    const copy = duplicate(ctx.read(), id, dx, dy)
    return result(select(write(copy.actions), [copy.id])[0])
  })
  server.registerTool('reorder_node', {
    description: '在同级图层中前移一层或后移一层。已在边界时返回 changed=false。',
    inputSchema: input({ id, direction: v.picklist(['forward', 'backward']) }), annotations: edit,
  }, ({ id, direction }) => {
    const scene = ctx.read()
    select(scene, [id])
    const actions = reorder(scene, id, direction === 'forward' ? 1 : -1)
    write(actions)
    return result({ changed: actions.length > 0 })
  })
  server.registerTool('align_nodes', {
    description: '相对选区包围盒对齐同级图层。center 为水平居中，middle 为垂直居中。',
    inputSchema: input({ ids, mode: v.picklist(alignment) }), annotations: edit,
  }, ({ ids, mode }) => {
    write(align(ctx.read(), ids, mode))
    return result({ aligned: ids })
  })
  server.registerTool('wrap_nodes', {
    description: '将同级选区包进透明画框或组件，保持图层的画布位置，返回容器。',
    inputSchema: input({ ids, name, type: v.picklist(['frame', 'component']) }), annotations: edit,
  }, ({ ids, name, type }) => {
    const group = wrap(ctx.read(), ids, name, type)
    return result(select(write(group.actions), [group.id])[0])
  })
  server.registerTool('set_variable', {
    description: '新增或更新颜色变量，传 null 删除；节点的 fillVariable 引用变量名。',
    inputSchema: input({ name: id, value: v.nullable(fill) }), annotations: edit,
  }, ({ name, value }) => {
    write([{ kind: 'variable', name, value }])
    return result({ name, value })
  })
  return server
}

/** 2025 协议使用无会话 JSON 应答；带新版信封的请求由 SDK 处理版本协商和校验。 */
export async function handleMcp(request: Request, context: McpContext): Promise<Response> {
  const origin = request.headers.get('origin')
  if (origin !== null && origin !== new URL(request.url).origin) return new Response('拒绝跨域请求', { status: 403 })
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } })
  if (!await isLegacyRequest(request)) {
    const handler = createMcpHandler(() => register(context), { legacy: 'reject' })
    return handler.fetch(request)
  }
  const server = register(context)
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
  await server.connect(transport)
  try {
    return await transport.handleRequest(request)
  } finally {
    await server.close()
  }
}
