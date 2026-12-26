<script setup lang="ts">
import { computed, ref } from 'vue'
import { children, css, reorder } from '@mypencil/scene-graph'
import type { Action, Scene, SceneNode } from '@mypencil/scene-graph'
import { combine, envelope, format, label, operations, update } from './editor.ts'
import Icon from './Icon.vue'
import ColorField from './ColorField.vue'

const props = defineProps<{ scene: Scene; layout: Scene; nodes: SceneNode[]; editable: boolean }>()
const emit = defineEmits<{
  commit: [actions: Action[], ids?: string[]]; copy: [text: string]; png: []; instance: [node: SceneNode]; close: []
}>()
const inspect = ref(false)
const node = computed(() => props.nodes[0])
const visual = computed(() => props.layout.nodes.find(n => n.id === node.value?.id) ?? node.value)
const single = computed(() => props.nodes.length === 1)
const linked = computed(() => props.nodes.every(n => n.parentId === node.value.parentId))
const master = computed(() => props.scene.nodes.find(n => n.id === node.value?.componentId))
const canEdit = computed(() => props.editable && props.nodes.every(n => !n.locked))
const alignments = { left:'左对齐', center:'水平居中', right:'右对齐', top:'顶对齐', middle:'垂直居中', bottom:'底对齐' }
const fields = { x:'X', y:'Y', width:'W', height:'H', rotation:'angle', radius:'radius' }
const fieldName = { x:'水平位置', y:'垂直位置', width:'宽度', height:'高度', rotation:'旋转', radius:'圆角' }
const variable = ref('')
const variableColor = ref('#255EFF')
const transparent = '#00000000'

function patch(value: Partial<SceneNode>) {
  emit('commit', props.nodes.map(n => update(n.id, value)))
}
function value(e: Event) { return (e.target as HTMLInputElement).value }
function numeric(e: Event, previous: number, set: (n: number) => void) {
  const input = e.target as HTMLInputElement
  if (input.value && input.validity.valid && Number.isFinite(input.valueAsNumber)) set(input.valueAsNumber)
  else input.value = String(previous)
}
function align(key: keyof typeof alignments) {
  const parent = props.layout.nodes.find(n => n.id === node.value.parentId)
  const area = single.value && parent ? { x:0, y:0, width:parent.width, height:parent.height } : envelope(props.nodes)
  const changes = props.nodes.map(n => {
    const dx = area.width - n.width, dy = area.height - n.height
    const offsets = { left:{x:area.x}, center:{x:area.x + dx/2}, right:{x:area.x + dx},
      top:{y:area.y}, middle:{y:area.y+dy/2}, bottom:{y:area.y+dy} }
    return update(n.id, offsets[key])
  })
  emit('commit', changes)
}
function addVariable() {
  const name = variable.value.trim()
  if (!name || Object.hasOwn(props.scene.variables, name)) return
  emit('commit', [{ kind: 'variable', name, value: variableColor.value }])
  variable.value = ''
}
function override(id: string, value: { text?:string; fill?:string }) {
  const current = node.value.overrides ?? {}
  patch({ overrides: { ...current, [id]: { ...current[id], ...value } } })
}
</script>

<template>
  <aside class="right-panel panel">
    <div class="tabs">
      <button :class="{active: !inspect}" @click="inspect = false">{{ editable ? '设计' : '属性' }}</button>
      <button :class="{active: inspect}" @click="inspect = true"><Icon name="code" :size="16"/>代码</button>
      <span class="grow"></span>
      <button class="small-only" title="关闭属性面板" @click="emit('close')"><Icon name="close"/></button>
      <button v-if="!inspect && node && single && editable" title="锁定或解锁图层" @click="patch({locked: !node.locked})">
        <Icon :name="node.locked ? 'lock' : 'unlock'" :size="15"/>
      </button>
    </div>
    <div class="overflow-y-auto grow">
      <section v-if="!node">
        <h2>画布</h2>
        <p>{{ scene.nodes.length }} 个图层</p>
        <p class="mt-3">选择图层查看属性与 CSS，按住 Alt 指向另一图层查看间距。</p>
      </section>
      <template v-else-if="inspect">
        <section v-for="item in nodes" :key="item.id">
          <h2><span class="truncate">{{ item.name }} · CSS</span><button title="复制 CSS" @click="emit('copy', css(layout.nodes.find(n=>n.id === item.id) ?? item))"><Icon name="copy" /></button></h2>
          <pre>{{ css(layout.nodes.find(n=>n.id === item.id) ?? item) }}</pre>
        </section>
      </template>
      <fieldset v-else :disabled="!canEdit" @keydown.enter="($event.target as HTMLElement).tagName === 'INPUT' && ($event.target as HTMLElement).blur()">
        <section>
          <div class="section-title flex items-center gap-2">
            <Icon :name="single ? node.type : 'layers'" />
            <input v-if="single" aria-label="图层名称" class="layer-name" :value="node.name" @change="patch({name:value($event)})"/>
            <span v-else>已选 {{ nodes.length }} 个图层</span>
            <button v-if="single && editable" class="ml-auto" title="上移一层 ]" @click="emit('commit',reorder(scene,node.id,1))"><Icon name="up" :size="16"/></button>
            <button v-if="single && editable" title="下移一层 [" @click="emit('commit',reorder(scene,node.id,-1))"><Icon name="down" :size="16"/></button>
          </div>
          <div v-if="editable" class="align-buttons">
            <button v-for="(title,key) in alignments" :key="key" :title="title" :disabled="!linked || (single && !node.parentId)" @click="align(key)">
              <Icon :name="key" :size="16"/>
            </button>
          </div>
          <div class="pair">
            <label v-for="(prefix,key) in fields" :key="key" class="control" :title="fieldName[key]">
              <Icon v-if="prefix.length>1" :name="prefix" :size="15"/><span v-else>{{ prefix }}</span>
              <input type="number" :aria-label="fieldName[key]" :value="single ? format(visual[key]) : ''"
                :placeholder="single ? '' : '混合'" :min="['radius','width','height'].includes(key) ? 0 : undefined" step="any"
                @change="numeric($event,visual[key],v=>patch({[key]:v}))"/>
              <span v-if="key === 'rotation'">°</span>
            </label>
          </div>
        </section>
        <section v-if="single && node.type === 'text'">
          <h2>文字</h2>
          <textarea aria-label="文字内容" class="control" :value="node.text" @change="patch({text:value($event)})"></textarea>
          <div class="pair">
            <label class="control">字号<input aria-label="字号" type="number" min="1" step="any" :value="node.fontSize" @change="numeric($event,node.fontSize,v=>patch({fontSize:v}))"/></label>
            <label class="control">字重<input aria-label="字重" type="number" min="1" max="1000" :value="node.fontWeight" @change="numeric($event,node.fontWeight,v=>patch({fontWeight:v}))"/></label>
          </div>
        </section>
        <section v-if="single && ['frame','component'].includes(node.type)">
          <h2>自动布局<button :title="node.layout ? '关闭自动布局' : '开启自动布局'" @click="patch({ layout: node.layout ? undefined : 'row' })"><Icon :name="node.layout ? 'minus' : 'plus'" :size="16"/></button></h2>
          <template v-if="node.layout">
            <div class="row">
              <button v-for="dir of (['row','column'] as const)" :key="dir" class="control" :class="{active: node.layout === dir}" @click="patch({layout:dir})">
                <Icon :name="dir" />{{ dir === 'row' ? '水平' : '垂直' }}
              </button>
            </div>
            <div class="pair">
              <label class="control">间距<input aria-label="间距" type="number" min="0" step="any" :value="node.gap" @change="numeric($event,node.gap,v=>patch({gap:v}))"/></label>
              <label class="control">内边距<input aria-label="内边距" type="number" min="0" :value="node.padding" @change="numeric($event,node.padding,v=>patch({padding:v}))"/></label>
            </div>
          </template>
        </section>
        <section v-if="!single && linked && nodes.every(n => ['rect','ellipse','path'].includes(n.type))">
          <h2>布尔运算</h2>
          <div class="row">
            <button v-for="(name,op) in operations" :key="op" class="control" :title="name" @click="combine(nodes,op,(a,ids)=>emit('commit',a,ids))"><Icon :name="op"/></button>
          </div>
        </section>
        <section v-if="single && node.type === 'boolean'">
          <h2>布尔运算</h2>
          <select class="control" aria-label="布尔运算" :value="node.operation" @change="patch({ operation: value($event) as keyof typeof operations })">
            <option v-for="(name,op) in operations" :key="op" :value="op">{{ name }}</option>
          </select>
        </section>
        <section>
          <h2>外观</h2>
          <div class="row">
            <label class="control"><Icon name="opacity" :size="15"/>不透明度
              <input type="number" aria-label="不透明度" min="0" max="100" step="any" :value="format(node.opacity*100)" @change="numeric($event,node.opacity*100,v=>patch({opacity:v/100}))"/>%
            </label>
            <button :title="node.visible ? '隐藏' : '显示'" @click="patch({visible:!node.visible})"><Icon :name="node.visible ? 'visible' : 'hidden'"/></button>
          </div>
        </section>
        <section v-if="visual.image || visual.gradient">
          <h2>{{ visual.image ? '图片填充' : '线性渐变' }}</h2>
          <div v-if="visual.gradient" class="flex gap-1">
            <span v-for="(stop,i) in visual.gradient.stops" :key="i" class="flex-1 h-4 rounded-sm" :style="{ backgroundColor: stop.color }" :title="stop.color"></span>
          </div>
          <button v-if="canEdit" class="outline-button" @click="patch({fill: visual.gradient?.stops[0]?.color ?? '#C5CBD6',fillVariable:undefined})">改为纯色</button>
        </section>
        <section v-else>
          <h2>填充<button title="添加或移除填充" @click="patch({fill:visual.fill === transparent ? '#C5CBD6':transparent,fillVariable:undefined})"><Icon :name="visual.fill === transparent ? 'plus':'minus'" :size="16"/></button></h2>
          <ColorField v-if="visual.fill !== transparent" label="填充" :color="visual.fill" @change="patch({fill:$event,fillVariable:undefined})" />
          <select v-if="Object.keys(scene.variables).length" class="control" aria-label="颜色变量绑定"
            :value="node.fillVariable ?? ''" @change="patch({fillVariable:value($event) || undefined})">
            <option value="">不绑定变量</option>
            <option v-for="(_,name) in scene.variables" :key="name" :value="name">{{ name }}</option>
          </select>
        </section>
        <section>
          <h2>描边<button title="添加或移除描边" @click="patch(node.strokeWidth ? {strokeWidth:0}:{strokeWidth:1,stroke:'#171A23'})"><Icon :name="node.strokeWidth ? 'minus':'plus'" :size="16"/></button></h2>
          <template v-if="node.strokeWidth">
            <ColorField label="描边" :color="node.stroke" @change="patch({stroke:$event})"/>
            <label class="control">线宽<input aria-label="描边宽度" type="number" min="0" step="any" :value="node.strokeWidth" @change="numeric($event,node.strokeWidth,v=>patch({strokeWidth:v}))"/>px</label>
          </template>
        </section>
        <section>
          <h2>阴影<button title="添加或移除阴影" @click="patch({shadow:node.shadow ? undefined : { x:0,y:4,blur:12,color:'#00000033' }})"><Icon :name="node.shadow ? 'minus':'plus'" :size="16"/></button></h2>
          <template v-if="node.shadow">
            <ColorField label="阴影" :color="node.shadow.color" @change="node.shadow && patch({shadow:{...node.shadow,color:$event}})" />
            <div class="pair">
              <label v-for="(name,key) in { x:'X',y:'Y',blur:'模糊' }" :key="key" class="control">
                {{ name }}<input type="number" :aria-label="'阴影'+name" step="any" :min="key==='blur' ? 0 : undefined" :value="node.shadow[key]" @change="numeric($event,node.shadow[key],v=>node.shadow && patch({shadow:{...node.shadow,[key]:v}}))"/>
              </label>
            </div>
          </template>
        </section>
        <section v-if="single && ['frame','component'].includes(node.type)">
          <button class="outline-button" @click="node.type === 'component' ? emit('instance', node) : patch({type:'component'})">
            <Icon name="component"/>{{ node.type === 'component' ? '创建实例' : '创建组件' }}
          </button>
        </section>
        <section v-if="single && master">
          <h2>实例覆盖<button title="重置覆盖" @click="patch({overrides:undefined})"><Icon name="undo" /></button></h2>
          <div v-for="child in children(scene,master.id)" :key="child.id" class="mb-3">
            <p class="truncate">{{ child.name }}</p>
            <input v-if="child.type === 'text'" class="control" :aria-label="child.name+'文字'" :value="node.overrides?.[child.id]?.text ?? child.text" @change="override(child.id,{text:value($event)})"/>
            <ColorField :label="child.name+'填充'" :color="node.overrides?.[child.id]?.fill ?? child.fill" @change="override(child.id,{fill:$event})"/>
          </div>
        </section>
      </fieldset>
      <section v-if="!inspect">
        <details>
          <summary class="flex items-center"><Icon name="variable" :size="16"/>颜色变量<span class="grow"></span><Icon name="down" :size="14"/></summary>
          <div v-for="(color,name) in scene.variables" :key="name" class="mt-3">
            <p class="truncate">{{ name }}</p>
            <div class="row">
              <fieldset :disabled="!editable" class="grow min-w-0">
                <ColorField :color="color" :label="name" @change="emit('commit',[{kind:'variable',name,value:$event}])"/>
              </fieldset>
              <button v-if="editable" title="删除变量" @click="emit('commit',[{kind:'variable',name,value:null}])"><Icon name="trash" :size="16"/></button>
            </div>
          </div>
          <form v-if="editable" class="row" @submit.prevent="addVariable">
            <input aria-label="变量颜色" type="color" v-model="variableColor"/>
            <input class="control" placeholder="变量名" v-model="variable" required maxlength="256"/>
            <button title="添加变量" :disabled="!variable.trim() || Object.hasOwn(scene.variables,variable.trim())"><Icon name="plus"/></button>
          </form>
        </details>
      </section>
      <section><button class="outline-button" @click="emit('png')"><Icon name="download" :size="15"/>导出画布 PNG</button></section>
    </div>
  </aside>
</template>
