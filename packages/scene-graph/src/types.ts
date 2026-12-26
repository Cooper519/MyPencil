/** 持久场景使用父级局部坐标，旋转以中心为原点，角度顺时针。颜色为 #RRGGBB 或 #RRGGBBAA。 */
export type NodeType = 'frame' | 'rect' | 'ellipse' | 'text' | 'path' | 'boolean' | 'component' | 'instance'
export interface Point { x: number; y: number }
export interface Bounds extends Point { width: number; height: number }
export interface Viewport extends Point { zoom: number }
export interface SceneNode extends Bounds {
  id: string
  type: NodeType
  name: string
  parentId: string | null
  orderKey: string
  rotation: number
  opacity: number
  visible: boolean
  locked: boolean
  fill: string
  /** 图片字节保留在房间原件中，协作文档只同步资源键。渐变端点使用相对坐标。 */
  image?: { key: string; fit: 'cover' | 'contain' | 'stretch'; opacity: number }
  gradient?: { start: Point; end: Point; stops: { offset: number; color: string }[] }
  stroke: string
  strokeWidth: number
  radius: number
  shadow?: { x: number; y: number; blur: number; color: string }
  text: string
  fontSize: number
  fontWeight: number
  path?: string
  operation?: 'union' | 'subtract' | 'intersect' | 'exclude'
  layout?: 'row' | 'column'
  gap: number
  padding: number
  componentId?: string
  overrides?: Record<string, { text?: string; fill?: string; visible?: boolean }>
  fillVariable?: string
}
export interface Scene { nodes: SceneNode[]; variables: Record<string, string> }
export type NodeInput = Partial<SceneNode> & { type: NodeType }
export type Action =
  | { kind: 'create'; node: NodeInput }
  | { kind: 'update'; id: string; patch: Partial<SceneNode> }
  | { kind: 'delete'; id: string }
  | { kind: 'variable'; name: string; value: string | null }
export type Role = 'view' | 'edit'
