import type { Bounds, Point, Scene, SceneNode } from './types.ts'
import { compareNodes } from './model.ts'

/** 仅含平移与旋转的仿射矩阵 [c,-s,x; s,c,y]，缩放已体现在节点尺寸中。 */
export interface Matrix extends Point { c:number; s:number }
export function combine(parent: Matrix,n: SceneNode):Matrix {
  const rad=n.rotation*Math.PI/180
  const c=Math.cos(rad), s=Math.sin(rad)
  const x=n.x+(n.width*(1-c)+n.height*s)/2
  const y=n.y+(n.height*(1-c)-n.width*s)/2
  return {c:parent.c*c-parent.s*s, s:parent.s*c+parent.c*s, ...transform(parent,{x,y})}
}
export const identity: Matrix={c:1,s:0,x:0,y:0}
function transform(m:Matrix,p:Point):Point {
  return {x:m.x+m.c*p.x-m.s*p.y,y:m.y+m.s*p.x+m.c*p.y}
}
function inverse(m:Matrix,p:Point):Point {
  const x=p.x-m.x,y=p.y-m.y
  return {x:m.c*x+m.s*y,y:m.c*y-m.s*x}
}

export function worldMatrix(scene:Scene,id:string|null):Matrix {
  const index=new Map(scene.nodes.map(n=>[n.id,n]))
  const chain: SceneNode[]=[]
  while (id!==null) {
    const n=index.get(id)
    if (!n || chain.length>=256) throw new Error('无效图层路径')
    chain.push(n)
    id=n.parentId
  }
  return chain.reverse().reduce(combine,identity)
}
export function localToWorld(scene:Scene,id:string|null,p:Point) { return transform(worldMatrix(scene,id),p) }
export function worldToLocal(scene:Scene,id:string|null,p:Point) { return inverse(worldMatrix(scene,id),p) }
export function bounds(scene:Scene,id:string):Bounds {
  const n=scene.nodes.find(n=>n.id===id)
  if(!n) throw new Error('找不到图层：'+id)
  return nodeBounds(n,worldMatrix(scene,id))
}
export function nodeBounds(n:SceneNode,m:Matrix):Bounds {
  const center=transform(m,{x:n.width/2,y:n.height/2})
  const width=Math.abs(m.c*n.width)+Math.abs(m.s*n.height)
  const height=Math.abs(m.s*n.width)+Math.abs(m.c*n.height)
  return {x:center.x-width/2,y:center.y-height/2,width,height}
}

/** 框选和全图缩放共用一次索引，父级世界矩阵只计算一次。 */
export function boundsMap(scene:Scene):Map<string,Bounds> {
  const index=new Map(scene.nodes.map(n=>[n.id,n]))
  const matrices=new Map<string,Matrix>()
  const boxes=new Map<string,Bounds>()
  function visit(n:SceneNode):Matrix {
    const known=matrices.get(n.id)
    if(known) return known
    const parent=n.parentId===null?undefined:index.get(n.parentId)
    const world=combine(parent?visit(parent):identity,n)
    matrices.set(n.id,world)
    boxes.set(n.id,nodeBounds(n,world))
    return world
  }
  for(const n of scene.nodes) visit(n)
  return boxes
}

/** 从最上层向下命中；实例和布尔图形是整体，派生子层不能作为写入目标。 */
export function hitTest(scene:Scene,point:Point):SceneNode|undefined {
  const tree=new Map<string|null,SceneNode[]>()
  for(const n of scene.nodes) if(n.visible && !n.locked) {
    const list=tree.get(n.parentId) ?? []
    list.push(n)
    tree.set(n.parentId,list)
  }
  function find(parentId:string|null,parent:Matrix):SceneNode|undefined {
    for(const n of (tree.get(parentId) ?? []).sort(compareNodes).reverse()) {
      const m=combine(parent,n)
      const {x,y}=inverse(m,point)
      const inside=x>=0 && x<=n.width && y>=0 && y<=n.height
      if (n.type==='frame' && !inside) continue
      if (n.type!=='instance' && n.type!=='boolean') {
        const child=find(n.id,m)
        if (child) return child
      }
      if (!inside) continue
      if(n.type==='ellipse' && (2*x/n.width-1)**2+(2*y/n.height-1)**2>1) continue
      return n
    }
  }
  return find(null,identity)
}

export function css(n:SceneNode):string {
  const lines=['position: absolute;', 'left: '+n.x+'px;', 'top: '+n.y+'px;',
    'width: '+n.width+'px;', 'height: '+n.height+'px;']
  if(n.rotation) lines.push('transform: rotate('+n.rotation+'deg);')
  if(n.opacity!==1) lines.push('opacity: '+n.opacity+';')
  if(n.type==='text') lines.push('color: '+n.fill+';', 'font-size: '+n.fontSize+'px;', 'font-weight: '+n.fontWeight+';')
  else if(n.gradient) {
    const {start,end,stops}=n.gradient
    const degrees=Math.atan2((end.x-start.x)*n.width,(start.y-end.y)*n.height)*180/Math.PI
    lines.push('background: linear-gradient('+degrees+'deg, '+stops.map(s=>s.color+' '+s.offset*100+'%').join(', ')+');')
  } else if(n.image) {
    lines.push('background-image: url("images/'+n.image.key+'");','background-position: center;',
      'background-repeat: no-repeat;', 'background-size: '+(n.image.fit==='stretch'?'100% 100%':n.image.fit)+';')
  } else lines.push('background: '+n.fill+';')
  if(n.type==='ellipse' || n.radius) lines.push('border-radius: '+(n.type==='ellipse'?'50%':n.radius+'px')+';')
  if(n.strokeWidth) lines.push('border: '+n.strokeWidth+'px solid '+n.stroke+';')
  if(n.shadow) lines.push('box-shadow: '+[n.shadow.x,n.shadow.y,n.shadow.blur].join('px ')+'px '+n.shadow.color+';')
  if(n.layout) lines.push('display: flex;', 'flex-direction: '+n.layout+';', 'gap: '+n.gap+'px;', 'padding: '+n.padding+'px;')
  return lines.join('\n').replace(/-?\d+\.\d+(?:e[+-]?\d+)?(?=px|deg|%|;)/gi,value=>String(Number(Number(value).toFixed(2))))
}
