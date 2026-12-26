<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { bounds, boundsMap, hitTest, makeNode, worldToLocal } from '@mypencil/scene-graph'
import type { Action, Bounds, Point, Scene, SceneNode, Viewport } from '@mypencil/scene-graph'
import type { Renderer } from '@mypencil/renderer'
import type { Peer } from '@mypencil/collab'
import { ancestors, box, errorText, format, incoming, label, penGeometry, rect, resizePath, roots, update, type Anchor, type Tool } from './editor.ts'
import Icon from './Icon.vue'

const props = defineProps<{
  scene: Scene; selected: string[]; tool: Tool; peers: Peer[]; following: string; editable: boolean; hand: boolean
  loadImage: (key:string) => Promise<Uint8Array>
}>()
const emit = defineEmits<{
  select: [ids: string[]]; commit: [actions: Action[], ids?: string[]]; tool: [value: Tool]
  presence: [cursor: Point | null, view: Viewport]; layout: [scene: Scene]; error: [message: string]; unfollow: []
}>()

const host = ref<HTMLElement>()
const canvas = ref<HTMLCanvasElement>()
const textarea = ref<HTMLTextAreaElement>()
const loading = ref(true), failure = ref('')
const view = ref<Viewport>({ x: 0, y: 0, zoom: 1 })
const rendered = shallowRef<Scene>({ nodes: [], variables: {} })
const hover = ref(''), alt = ref(false), editing = ref(''), draft = ref('')
const pen = ref<Anchor[]>([])
const extend = ref(false)
const pointer = ref<Point>({x: 0, y: 0})
const handles = ['nw','ne','sw','se']
type Drag = {
  mode: 'move' | 'size' | 'pan' | 'create' | 'measure' | 'marquee' | 'pen'
  start: Point; origin: Point; nodes: SceneNode[]; corner?: string; parentId?: string | null
}
const drag = shallowRef<Drag>()
let renderer: Renderer | undefined
let observer: ResizeObserver | undefined
let preview: Scene | undefined
let disposed = false, pending = 0
let cursor: Point | null = null

function schedule() {
  if (!pending) pending = requestAnimationFrame(draw)
}
function draw() {
  pending = 0
  if (!renderer) return
  try {
    rendered.value = renderer.draw(preview ?? props.scene, view.value)
    if (!preview) emit('layout', rendered.value)
    failure.value = ''
  } catch (error) {
    failure.value = errorText(error)
  }
}
function broadcast() { emit('presence', cursor, { ...view.value }) }
watch(view, () => { schedule(); broadcast() }, { deep: true })
watch(() => props.scene, () => {
  if (editing.value && !props.scene.nodes.some(n => n.id === editing.value)) editing.value = ''
  preview = undefined
  schedule()
})
watch(() => props.selected, broadcast)
watch(() => props.tool, cancel)
watch(() => props.editable, () => { if (!props.editable) cancel() })
watch(() => props.peers.find(peer => peer.id === props.following)?.viewport, v => {
  if (v && (view.value.x !== v.x || view.value.y !== v.y || view.value.zoom !== v.zoom)) view.value = { ...v }
}, { immediate: true })

function fit(ids: string[] = []) {
  const el = host.value
  if (!el) return
  const scene = rendered.value.nodes.length ? rendered.value : props.scene
  const nodes = scene.nodes.filter(n => n.visible && (ids.length ? ids.includes(n.id) : !n.parentId))
  const b = nodes.length ? box(scene, nodes) : { x: 0, y: 0, width: 780, height: 500 }
  const margin = el.clientWidth < 600 ? 46 : 94
  const zoom = Math.max(.01, Math.min(2, (el.clientWidth - margin) / b.width, (el.clientHeight - 172) / b.height))
  view.value = { x: (el.clientWidth - zoom * b.width) / 2 - b.x * zoom,
    y: (el.clientHeight - zoom * b.height) / 2 - b.y * zoom - 22, zoom }
}
function zoomAt(factor: number, anchor: Point = { x: (host.value?.clientWidth ?? 0)/2, y: (host.value?.clientHeight ?? 0)/2 }) {
  emit('unfollow')
  const p = world(anchor)
  const zoom = Math.max(.01, Math.min(32, view.value.zoom * factor))
  view.value = { x: anchor.x - p.x * zoom, y: anchor.y - p.y * zoom, zoom }
}
function wheel(e: WheelEvent) {
  if (e.shiftKey && !e.ctrlKey) {
    emit('unfollow')
    view.value.x -= e.deltaY || e.deltaX
  } else zoomAt(Math.exp(Math.max(-.5, Math.min(.5, -e.deltaY * .002))), position(e))
}
function position(e: MouseEvent) {
  const b = host.value?.getBoundingClientRect()
  return { x: e.clientX - (b?.left ?? 0), y: e.clientY - (b?.top ?? 0) }
}
function world(p: Point) {
  const v = view.value
  return { x: (p.x - v.x) / v.zoom, y: (p.y - v.y) / v.zoom }
}
function screen(p: Point) {
  const v = view.value
  return { left: v.x + p.x * v.zoom + 'px', top: v.y + p.y * v.zoom + 'px' }
}
function style(b: Bounds) {
  return { ...screen(b), width: b.width * view.value.zoom + 'px', height: b.height * view.value.zoom + 'px' }
}
const frames = computed(() => rendered.value.nodes.filter(n => !n.parentId && n.visible && ['frame','component'].includes(n.type)))
const selection = computed(() => {
  const ids = new Set(props.selected)
  return rendered.value.nodes.filter(n => ids.has(n.id))
})
const peerBoxes = computed(() => {
  if (!props.peers.some(peer => peer.selection.length)) return []
  const boxes = boundsMap(rendered.value)
  return props.peers.flatMap(peer => peer.selection.flatMap(id => {
    const b = boxes.get(id)
    return b ? [{ id: peer.id + ':' + id, color: peer.color, box: b }] : []
  }))
})
const selectedBox = computed(() => selection.value.length ? box(rendered.value, selection.value) : null)
const closing = computed(() => {
  const first = pen.value[0], p = pointer.value
  return pen.value.length >= 2 && Math.hypot(first.x-p.x,first.y-p.y)*view.value.zoom < 9
})
const sketch = computed(() => {
  if (!pen.value.length) return null
  const close = extend.value && closing.value
  const points = extend.value && !close ? [...pen.value,pointer.value] : pen.value
  return penGeometry(points,close)
})
const textNode = computed(() => rendered.value.nodes.find(n => n.id === editing.value))
const marquee = computed(() => drag.value ? rect(drag.value.start, pointer.value) : null)
const hoverBox = computed(() => hover.value && !drag.value && rendered.value.nodes.some(n => n.id === hover.value)
  ? bounds(rendered.value, hover.value) : null)
const guides = computed(() => {
  const a = selectedBox.value, b = hoverBox.value
  if (!a || !b || !(alt.value || props.tool === 'ruler')) return []
  const distances: Bounds[] = []
  const dx = Math.max(a.x, b.x) - Math.min(a.x + a.width, b.x + b.width)
  const dy = Math.max(a.y, b.y) - Math.min(a.y + a.height, b.y + b.height)
  const x = (Math.max(a.x,b.x) + Math.min(a.x+a.width,b.x+b.width)) / 2
  const y = (Math.max(a.y,b.y) + Math.min(a.y+a.height,b.y+b.height)) / 2
  if (dx > 0) distances.push({ x: Math.max(a.x,b.x)-dx, y, width: dx, height: 0 })
  if (dy > 0) distances.push({ x, y: Math.max(a.y,b.y)-dy, width: 0, height: dy })
  if (dx <= 0 && dy <= 0) {
    distances.push({ x: Math.min(a.x,b.x), y, width: Math.abs(a.x-b.x), height: 0 },
      { x, y: Math.min(a.y,b.y), height: Math.abs(a.y-b.y), width: 0 },
      { x: Math.min(a.x+a.width,b.x+b.width), y, width: Math.abs(a.x+a.width-b.x-b.width), height: 0 },
      { x, y: Math.min(a.y+a.height,b.y+b.height), height: Math.abs(a.y+a.height-b.y-b.height), width: 0 })
  }
  return distances.filter(b => b.width + b.height > 0)
})

function pick(p: Point) {
  return hitTest(rendered.value, p)
}
function isLocked(id: string) {
  return ancestors(props.scene, id).some(n => n.locked)
}
function parentAt(p: Point) {
  const n = pick(p)
  if (!n) return null
  // 透明子画框也会命中空白处。只有显式选中时才在子画框内绘制，防止新形状被其裁剪。
  const containers = ancestors(rendered.value,n.id).filter(a => a.type === 'frame' || a.type === 'component')
  const explicit = containers.find(a => props.selected.includes(a.id))
  return (explicit ?? containers.at(-1))?.id ?? null
}
function start(e: PointerEvent, corner?: string, frame?: SceneNode) {
  if (e.button > 1 || drag.value) return
  emit('unfollow')
  host.value?.setPointerCapture(e.pointerId)
  const origin = position(e)
  const p = world(origin)
  pointer.value = p
  const base = { start: p, origin, nodes: [] }
  if (e.button === 1 || props.hand || props.tool === 'hand') {
    drag.value = { ...base, mode: 'pan', start: { ...view.value } }
    return
  }
  if (props.tool === 'ruler') {
    drag.value = { ...base, mode: 'measure' }
    return
  }
  if (props.tool !== 'select' && props.editable) {
    if (props.tool === 'path') {
      if (closing.value) { finishPen(true); return }
      const last = pen.value.at(-1)
      if (!last || Math.hypot(last.x-p.x,last.y-p.y)*view.value.zoom > 2) {
        extend.value = false
        pen.value.push(p)
        drag.value = { ...base,mode:'pen' }
      }
      return
    }
    drag.value = { ...base, mode: 'create', parentId: props.tool === 'frame' ? null : parentAt(p) }
    return
  }
  const target = frame ?? pick(p)
  if (!corner && !target) {
    emit('select', [])
    drag.value = { ...base, mode: 'marquee' }
    return
  }
  let ids = props.selected
  if (!corner && target) {
    if (e.shiftKey) ids = ids.includes(target.id) ? ids.filter(i => i !== target.id) : [...ids, target.id]
    else if (!ids.includes(target.id)) ids = [target.id]
    emit('select', ids)
  }
  if (!props.editable || !ids.length) return
  const locked = new Set(props.scene.nodes.filter(n=>n.locked).map(n=>n.id))
  const nodes = roots(rendered.value, ids).filter(n => !locked.size || !isLocked(n.id))
  if (nodes.length) drag.value = { ...base, nodes, mode: corner ? 'size' : 'move', corner }
}
function pullHandle(anchor:Point, p:Point) {
  const last = pen.value.at(-1)
  if (last) last.handle = Math.hypot(p.x-anchor.x,p.y-anchor.y)*view.value.zoom > 3 ? p : undefined
}
function move(e: PointerEvent) {
  const pos = position(e)
  const p = world(pos)
  pointer.value = p
  cursor = p
  broadcast()
  alt.value = e.altKey
  const d = drag.value
  if (!d) {
    if (props.tool === 'path') extend.value = true
    else hover.value = pick(p)?.id ?? ''
    return
  }
  if (d.mode === 'pen') { pullHandle(d.start,p); return }
  if (d.mode === 'pan') {
    view.value.x = d.start.x + pos.x - d.origin.x
    view.value.y = d.start.y + pos.y - d.origin.y
    return
  }
  if (d.mode !== 'move' && d.mode !== 'size') return
  const changes = transform(d, p)
  preview = { ...props.scene, nodes: props.scene.nodes.map(n => {
    const patch = changes.get(n.id)
    if (patch && n.path) resizePath(n,patch)
    return patch ? { ...n, ...patch } : n
  }) }
  schedule()
}
/** 拖动期间只预览，松开时按父级局部坐标一次写入，使整个手势只产生一个撤销点。 */
function transform(d: Drag, p: Point) {
  const changes = new Map<string, Partial<SceneNode>>()
  const deltas = new Map<string|null,Point>()
  for (const n of d.nodes) {
    let delta = deltas.get(n.parentId)
    if (!delta) {
      const a = worldToLocal(rendered.value, n.parentId, d.start)
      const b = worldToLocal(rendered.value, n.parentId, p)
      delta = { x:b.x-a.x, y:b.y-a.y }
      deltas.set(n.parentId,delta)
    }
    const {x:dx,y:dy} = delta
    if (d.mode === 'size') {
      const left = d.corner?.includes('w'), top = d.corner?.includes('n')
      const width = Math.max(1, format(n.width + (left ? -dx : dx)))
      const height = Math.max(1, format(n.height + (top ? -dy : dy)))
      changes.set(n.id, { width, height, x: left ? n.x + n.width - width : n.x, y: top ? n.y + n.height - height : n.y })
    } else changes.set(n.id, { x: format(n.x + dx), y: format(n.y + dy) })
  }
  return changes
}
function end(e: PointerEvent) {
  const d = drag.value
  if (!d) return
  const pos = position(e)
  const p = world(pos)
  const moved = Math.hypot(d.origin.x - pos.x, d.origin.y - pos.y) > 2
  if (d.mode === 'pen') {
    pullHandle(d.start,p)
  } else if (d.mode === 'marquee' && moved) {
    const b = rect(d.start,p)
    const boxes = boundsMap(rendered.value)
    const current = new Set(props.scene.nodes.map(n=>n.id))
    const ids = rendered.value.nodes.filter(n => {
      const c = boxes.get(n.id)
      if (!n.visible || !current.has(n.id) || !c) return false
      return c.x >= b.x && c.y >= b.y && c.x + c.width <= b.x + b.width && c.y + c.height <= b.y + b.height
    }).map(n => n.id)
    emit('select', roots(props.scene, ids).map(n => n.id))
  } else if (d.mode === 'create' && props.editable) {
    const type = props.tool
    const parentId = d.parentId ?? null
    if (type === 'frame' || type === 'ellipse' || type === 'rect' || type === 'text') {
      const b = rect(worldToLocal(rendered.value,parentId,d.start),worldToLocal(rendered.value,parentId,p))
      if (!moved) Object.assign(b, type === 'text' ? { width: 160, height: 34 } : { width: 120, height: 120 })
      const node = makeNode({ ...b, type, parentId, name: label[type], width: Math.max(1,b.width), height: Math.max(1,b.height),
        fill: type === 'text' ? '#141924' : type === 'frame' ? '#FFFFFF' : '#C5CBD6',
        ...(type === 'text' ? { text: '文字', fontSize: 24 } : {}) })
      emit('commit', [{ kind: 'create', node }], [node.id])
      emit('tool','select')
      if (type === 'text') void nextTick(() => editText(node))
    }
  } else if (d.mode === 'measure' && !moved) {
    const n = pick(p)
    emit('select', n ? [n.id] : [])
  } else if ((d.mode === 'move' || d.mode === 'size') && moved && props.editable) {
    emit('commit', Array.from(transform(d,p), ([id, patch]) => update(id, patch)))
  }
  preview = undefined
  drag.value = undefined
  schedule()
}
function leave() { hover.value = ''; cursor = null; extend.value = false; broadcast() }
function cancel() {
  drag.value = undefined
  preview = undefined
  extend.value = false
  hover.value = ''
  pen.value = []
  editing.value = ''
  schedule()
}
function finishPen(closed = false) {
  const points = pen.value
  if (points.length < 2) return
  const parentId = parentAt(points[0])
  const local = (p:Point) => worldToLocal(rendered.value, parentId, p)
  const anchors = points.map(p => ({ ...local(p),handle:p.handle && local(p.handle) }))
  const node = makeNode({ type: 'path', name: '路径', parentId, ...penGeometry(anchors,closed),
    fill: closed ? '#CDD8FF' : '#00000000', stroke: '#181D28', strokeWidth: 2 })
  emit('commit', [{kind:'create',node}], [node.id])
  pen.value = []
  emit('tool', 'select')
}
function dbl(e: MouseEvent) {
  if (props.tool === 'path') { finishPen(); return }
  const n = pick(world(position(e)))
  if (n?.type === 'text' && props.editable && !isLocked(n.id)) editText(n)
}
async function editText(n: SceneNode) {
  draft.value = n.text
  editing.value = n.id
  await nextTick()
  if (!textNode.value) draw()
  await nextTick()
  textarea.value?.select()
}
function done() {
  if (editing.value && draft.value !== textNode.value?.text) emit('commit', [update(editing.value, { text: draft.value })])
  editing.value = ''
}
async function exportPng() {
  if (!renderer) throw new Error('渲染器还未就绪')
  await nextTick()
  return renderer.exportPng(props.scene)
}
onMounted(async () => {
  if (!host.value || !canvas.value) return
  try {
    const { createRenderer } = await import('@mypencil/renderer')
    if (disposed || !canvas.value) return
    const instance = await createRenderer(canvas.value,props.loadImage)
    if (disposed) { instance.dispose(); return }
    renderer = instance
    draw()
    fit()
    let width = host.value.clientWidth, height = host.value.clientHeight
    observer = new ResizeObserver(() => {
      const el = host.value
      if (!el) return
      view.value.x += (el.clientWidth - width)/2
      view.value.y += (el.clientHeight - height)/2
      width = el.clientWidth
      height = el.clientHeight
      schedule()
    })
    observer.observe(host.value)
    broadcast()
  } catch (error) {
    failure.value = errorText(error)
  } finally { loading.value = false }
})
onBeforeUnmount(() => {
  disposed = true
  observer?.disconnect()
  cancelAnimationFrame(pending)
  renderer?.dispose()
})
defineExpose({ exportPng, fit, zoomAt, cancel, finishPen, measure: (value:boolean) => { alt.value=value } })
</script>

<template>
  <main ref="host" class="stage" :class="{ grabbing: drag?.mode === 'pan', grab: hand || tool === 'hand', cross: tool !== 'select' }"
    :style="{ backgroundPosition: view.x + 'px ' + view.y + 'px' }"
    @wheel.prevent="wheel" @pointerdown="start($event)" @pointermove="move" @pointerup="end"
    @pointercancel="cancel" @pointerleave="leave" @dblclick="dbl">
    <canvas ref="canvas" class="absolute inset-0 w-full h-full"></canvas>
    <button v-for="frame in frames" :key="frame.id" class="frame-name" :class="{ active: selected.includes(frame.id) }"
      :style="{ ...screen(frame), maxWidth: frame.width * view.zoom + 'px' }"
      @pointerdown.stop="start($event,undefined,frame)" @dblclick.stop="fit([frame.id])">{{ frame.name }}</button>
    <div v-if="hoverBox && !selected.includes(hover)" class="hoverbox" :style="style(hoverBox)"></div>
    <div v-for="entry in peerBoxes" :key="entry.id" class="hoverbox" :style="{ ...style(entry.box), outlineColor: entry.color }"></div>
    <template v-for="peer in peers" :key="peer.id">
      <div v-if="peer.cursor" class="peer" :style="{ ...screen(peer.cursor), color: peer.color }">
        <Icon name="select" :size="22"/><span :style="{ background: peer.color }">{{ peer.name }}</span>
      </div>
    </template>
    <div v-if="selectedBox && !editing" class="selection" :style="style(selectedBox)">
      <template v-if="selected.length === 1 && editable && tool === 'select' && !hand && !isLocked(selected[0])">
        <i v-for="corner in handles" :key="corner" :class="corner" @pointerdown.stop="start($event,corner)"></i>
      </template>
      <span class="dimensions">{{ format(selectedBox.width) }} × {{ format(selectedBox.height) }}</span>
    </div>
    <div v-if="marquee && ['create','marquee','measure'].includes(drag?.mode ?? '')" class="marquee" :class="{ruler: drag?.mode === 'measure'}" :style="style(marquee)">
      <span class="dimensions">{{ format(marquee.width) }} × {{ format(marquee.height) }}</span>
    </div>
    <div v-for="(guide,i) in guides" :key="i" class="measure" :style="style(guide)">
      <span>{{ format(guide.width + guide.height) }}</span>
    </div>
    <svg v-if="sketch" class="absolute inset-0 w-full h-full pointer-events-none">
      <g :transform="'translate('+view.x+' '+view.y+') scale('+view.zoom+')'" stroke="#255eff" fill="white" :stroke-width="1.5/view.zoom">
        <g :transform="'translate('+sketch.x+' '+sketch.y+')'" fill="none">
          <path :d="sketch.path" stroke="white" :stroke-width="3/view.zoom"/>
          <path :d="sketch.path" :fill="extend && closing ? '#CDD8FF77' : 'none'"/>
        </g>
        <g v-for="(anchor,i) in pen" :key="i">
          <template v-if="anchor.handle">
            <line :x1="incoming(anchor).x" :y1="incoming(anchor).y" :x2="anchor.handle.x" :y2="anchor.handle.y" :stroke-width="1/view.zoom"/>
            <circle v-for="(point,j) in [anchor.handle,incoming(anchor)]" :key="j" :cx="point.x" :cy="point.y" :r="3/view.zoom" fill="#255eff" stroke="white"/>
          </template>
          <circle :cx="anchor.x" :cy="anchor.y" :r="(i===0 && extend && closing ? 6 : 4)/view.zoom"/>
        </g>
      </g>
    </svg>
    <textarea v-if="textNode" ref="textarea" class="text-edit" v-model="draft" :style="{
      ...style(bounds(rendered,textNode.id)), fontSize: textNode.fontSize * view.zoom + 'px', fontWeight: textNode.fontWeight
    }" @pointerdown.stop @dblclick.stop @keydown.stop @keydown.esc="editing = ''" @keydown.ctrl.enter="done" @blur="done"></textarea>
    <div v-if="loading || failure" class="canvas-notice">{{ failure || '正在准备画布…' }}</div>
    <div class="zoom-control floating" @pointerdown.stop @dblclick.stop>
      <button title="缩小 −" @click="zoomAt(.8)"><Icon name="minus" :size="15"/></button>
      <button class="zoom-value" title="重置为 100%" @click="zoomAt(1 / view.zoom)">{{ Math.round(view.zoom*100) }}%</button>
      <button title="放大 +" @click="zoomAt(1.25)"><Icon name="plus" :size="15"/></button>
      <i></i>
      <button title="适应全部 Shift+1" @click="emit('unfollow'); fit()"><Icon name="fit" :size="16"/></button>
    </div>
  </main>
</template>
