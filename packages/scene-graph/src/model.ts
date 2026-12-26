import * as v from 'valibot'
import { pathNetwork, resizePath } from './path.ts'
import type { Action, NodeInput, Scene, SceneNode } from './types.ts'

const number = v.pipe(v.number(), v.finite(), v.minValue(-1e8), v.maxValue(1e8))
const size = v.pipe(v.number(), v.minValue(0), v.maxValue(1e7))
const id = v.pipe(v.string(), v.minLength(1), v.maxLength(256), v.regex(/^(?!__proto__$|constructor$|prototype$)[^\x00-\x1f]+$/))
const color = v.pipe(v.string(), v.regex(/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/))
const text = v.pipe(v.string(), v.maxLength(1_000_000))
const point = v.strictObject({x:number, y:number})
const fraction = v.pipe(v.number(), v.minValue(0), v.maxValue(1))
export const sceneNodeSchema = v.strictObject({
  id, type: v.picklist(['frame','rect','ellipse','text','path','boolean','component','instance']),
  name: v.pipe(v.string(), v.maxLength(2048)), parentId: v.nullable(id),
  orderKey: v.pipe(v.string(), v.minLength(1), v.maxLength(512)),
  x: number, y: number, width: size, height: size, rotation: number,
  opacity: fraction,
  image: v.optional(v.strictObject({
    key:v.pipe(v.string(),v.regex(/^(?!\.{1,2}$)[a-zA-Z0-9_.-]{1,128}$/)),
    fit:v.picklist(['cover','contain','stretch']), opacity:fraction
  })),
  gradient: v.optional(v.strictObject({
    start: point, end: point,
    stops:v.pipe(v.array(v.strictObject({offset:fraction,color})),v.minLength(2),v.maxLength(128))
  })),
  visible: v.boolean(), locked: v.boolean(), fill: color, stroke: color, strokeWidth: size, radius: size,
  shadow: v.optional(v.strictObject({x:number, y:number, blur:size, color})),
  text, fontSize: v.pipe(v.number(),v.minValue(0.01),v.maxValue(10000)), fontWeight: v.pipe(v.number(),v.minValue(1),v.maxValue(1000)),
  path: v.optional(text), operation: v.optional(v.picklist(['union','subtract','intersect','exclude'])),
  layout: v.optional(v.picklist(['row','column'])), gap: v.pipe(v.number(),v.minValue(0),v.maxValue(1e8)), padding: size,
  componentId: v.optional(id), fillVariable: v.optional(id),
  overrides: v.optional(v.record(id, v.strictObject({text:v.optional(text),fill:v.optional(color),visible:v.optional(v.boolean())})))
})
export const patchSchema = v.partial(sceneNodeSchema)
export const nodeInputSchema = v.strictObject({...patchSchema.entries, type: sceneNodeSchema.entries.type})
export const actionSchema = v.variant('kind', [
  v.strictObject({kind:v.literal('create'), node:nodeInputSchema}),
  v.strictObject({kind:v.literal('update'), id, patch:patchSchema}),
  v.strictObject({kind:v.literal('delete'), id}),
  v.strictObject({kind:v.literal('variable'), name:id, value:v.nullable(color)})
])
const sceneSchema = v.strictObject({ nodes:v.pipe(v.array(sceneNodeSchema),v.maxLength(100000)), variables:v.record(id,color) })

/** 缺省值只在创建时补齐；同步和恢复时绝不重新生成标识。 */
export function makeNode(input: NodeInput): SceneNode {
  const key = input.id ?? crypto.randomUUID()
  const value = {
    name: input.type, parentId: null, orderKey: Date.now() + '-' + key,
    x:0, y:0, width:100, height:100, rotation:0, opacity:1, visible:true, locked:false,
    fill:input.type === 'text' ? '#18191d' : '#c4c9d4', stroke:'#00000000', strokeWidth:0, radius:0,
    text:'', fontSize:16, fontWeight:400, gap:8, padding:0, ...input, id:key
  }
  return v.parse(sceneNodeSchema,value)
}

function compare(a:string,b:string) { return a < b ? -1 : a > b ? 1 : 0 }
export function compareNodes(a:SceneNode,b:SceneNode) {
  return compare(a.orderKey,b.orderKey)||compare(a.id,b.id)
}
export function children(scene:Scene, parentId:string|null) {
  return scene.nodes.filter(n=>n.parentId===parentId).sort(compareNodes)
}

/** 仅用于合并并发移动：孤儿回到根，每个环中标识最小的节点断开父边，与副本遍历次序无关。 */
export function repairTree(nodes: SceneNode[]): SceneNode[] {
  const index = new Map(nodes.map(n=>[n.id,n]))
  const seen = new Set<string>()
  const roots = new Set<string>()
  for (const node of nodes) {
    if (seen.has(node.id)) continue
    const chain = new Map<string,number>()
    let at: SceneNode | undefined = node
    while (at && !seen.has(at.id)) {
      chain.set(at.id,chain.size)
      seen.add(at.id)
      if (at.parentId===null) break
      const cycle = chain.get(at.parentId)
      if (cycle!==undefined) {
        roots.add([...chain.keys()].slice(cycle).sort()[0])
        break
      }
      if (!index.has(at.parentId)) roots.add(at.id)
      at = index.get(at.parentId)
    }
  }
  return nodes.map(n=>roots.has(n.id)?{...n,parentId:null}:n)
}

/** 编辑命令不允许构造孤儿、环或会导致无限递归的组件。 */
export function validateScene(input:unknown):Scene {
  const scene = v.parse(sceneSchema,input,{abortEarly:true})
  const index = new Map(scene.nodes.map(n=>[n.id,n]))
  if (index.size!==scene.nodes.length) throw new Error('图层标识重复')
  const groups = new Map<string,string[]>()
  for (const n of scene.nodes) {
    if (n.type==='path' && n.path) pathNetwork(n.path)
    if (n.gradient && (n.gradient.start.x===n.gradient.end.x && n.gradient.start.y===n.gradient.end.y ||
      n.gradient.stops.some((stop,i,all)=>i>0 && stop.offset<all[i-1].offset))) throw new Error('渐变方向或色标顺序无效')
    if (n.parentId!==null) {
      if (!index.has(n.parentId)) throw new Error('找不到父图层')
      const list = groups.get(n.parentId) ?? []
      list.push(n.id)
      groups.set(n.parentId,list)
    }
    if (n.type==='instance' && (!n.componentId || index.get(n.componentId)?.type!=='component'))
      throw new Error('实例必须引用组件')
  }
  const path = new Set<string>()
  const heights = new Map<string,number>()
  function visit(key:string, depth:number):number {
    if (path.has(key)) throw new Error('图层或组件引用形成循环')
    if (depth>256) throw new Error('层级过深')
    const known = heights.get(key)
    if (known!==undefined) return known
    path.add(key)
    let height=1
    const node=index.get(key)
    const edges = groups.get(key) ?? []
    if (node?.type==='instance' && node.componentId) edges.push(node.componentId)
    for (const child of edges) height=Math.max(height,1+visit(child,depth+1))
    if(height>256) throw new Error('层级过深')
    heights.set(key,height)
    path.delete(key)
    return height
  }
  for (const key of index.keys()) visit(key,1)
  return scene
}

/** 以整个动作组为一个检查点，失败时调用方仍持有原始场景。 */
export function applyActions(scene:Scene, actions:Action[]):Scene {
  const index = new Map(scene.nodes.map(n=>[n.id,n]))
  const variables = {...scene.variables}
  for (const action of v.parse(v.array(actionSchema),actions,{abortEarly:true})) {
    if (action.kind==='variable') {
      if (action.value===null) delete variables[action.name]
      else variables[action.name]=action.value
    } else if (action.kind==='create') {
      const node=makeNode(action.node)
      if (index.has(node.id)) throw new Error('图层标识重复')
      index.set(node.id,node)
    } else {
      const current=index.get(action.id)
      if (!current) throw new Error('找不到图层：'+action.id)
      if (action.kind==='update') {
        if ('id' in action.patch && action.patch.id!==current.id) throw new Error('不能修改图层标识')
        if (!('path' in action.patch) && (action.patch.width!==undefined || action.patch.height!==undefined))
          resizePath(current,action.patch)
        const node={...current,...action.patch}
        // fill 是必需的回退色。切换填充时只清除旧来源，保留本次显式提供的字段。
        const {fill,fillVariable,image,gradient}=action.patch
        if (fill!==undefined || fillVariable!==undefined || image!==undefined || gradient!==undefined) {
          if (image===undefined) delete node.image
          if (gradient===undefined) delete node.gradient
          if (fillVariable===undefined) delete node.fillVariable
        }
        for (const k of Object.keys(node) as (keyof SceneNode)[]) if (node[k]===undefined) delete node[k]
        index.set(current.id,node)
      } else {
        const removed = new Set([current.id])
        const descendants=new Map<string,string[]>()
        for(const n of index.values()) if(n.parentId!==null) {
          const list=descendants.get(n.parentId) ?? []
          list.push(n.id)
          descendants.set(n.parentId,list)
        }
        for (const key of removed) {
          index.delete(key)
          for (const child of descendants.get(key) ?? []) removed.add(child)
        }
      }
    }
  }
  return validateScene({nodes:[...index.values()],variables})
}

export function reorder(scene:Scene,id:string,offset:1|-1):Action[] {
  const node=scene.nodes.find(n=>n.id===id)
  if (!node) return []
  const peers=children(scene,node.parentId)
  const at=peers.indexOf(node)
  const other=peers[at+offset]
  if (!other) return []
  if (node.orderKey===other.orderKey) {
    peers.splice(at,1)
    peers.splice(at+offset,0,node)
    return peers.map((n,i)=>({kind:'update',id:n.id,patch:{orderKey:String(i).padStart(8,'0')}}))
  }
  return [{kind:'update',id,patch:{orderKey:other.orderKey}},{kind:'update',id:other.id,patch:{orderKey:node.orderKey}}]
}

/** 解析颜色绑定和实例覆盖，仅生成用于展示的派生节点，不把克隆写回协作文档。 */
export function resolveScene(scene:Scene):Scene {
  const index = new Map(scene.nodes.map(n=>[n.id,n]))
  const groups = new Map<string,SceneNode[]>()
  for(const n of scene.nodes) if(n.parentId!==null) {
    const list=groups.get(n.parentId) ?? []
    list.push(n)
    groups.set(n.parentId,list)
  }
  const nodes:SceneNode[]=[]
  function expand(n:SceneNode, overrides?:SceneNode['overrides'], sx=1, sy=1) {
    if (nodes.length>=150000) throw new Error('展开后的实例过多')
    const source=n.type==='instance' && n.componentId ? index.get(n.componentId) : undefined
    const fill=n.fillVariable ? scene.variables[n.fillVariable] ?? n.fill : n.fill
    nodes.push({...n,fill})
    if (!source) return
    const scaleX=source.width ? n.width/source.width : sx
    const scaleY=source.height ? n.height/source.height : sy
    const props={...n.overrides,...overrides}
    function clone(parent:string, target:string) {
      for(const child of groups.get(parent) ?? []) {
        // 派生标识使用持久标识禁止的分隔符，避免与同名真实图层构成环。
        const key=target+'\u0000'+child.id
        const patch=props[child.id]
        expand({...child,...patch, id:key, parentId:target, x:child.x*scaleX,y:child.y*scaleY,
          width:child.width*scaleX,height:child.height*scaleY,fontSize:child.fontSize*scaleY,
          ...(patch?.fill && {fillVariable:undefined,image:undefined,gradient:undefined})},props,scaleX,scaleY)
        clone(child.id,key)
      }
    }
    clone(source.id,n.id)
  }
  for(const node of scene.nodes) expand(node)
  return {nodes,variables:scene.variables}
}
