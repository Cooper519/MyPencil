<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { CollabClient, type Peer } from '@mypencil/collab'
import { boundsMap, compareNodes, makeNode, reorder } from '@mypencil/scene-graph'
import type { Action, Point, Role, Scene, SceneNode, Viewport } from '@mypencil/scene-graph'
import { duplicate, errorText, roots, tools, update, type Tool } from './editor.ts'
import Icon from './Icon.vue'
import Stage from './Stage.vue'
import Inspector from './Inspector.vue'

interface Session { role: Role; viewToken: string; editToken?: string }
const stage = ref<InstanceType<typeof Stage>>()
const file = ref<HTMLInputElement>()
let token = new URLSearchParams(location.hash.slice(1)).get('token') ?? ''
const room = new URLSearchParams(location.search).get('room') ?? 'main'
const local = ['127.0.0.1','localhost'].includes(location.hostname)
const session = ref<Session>()
const invite = ref(''), authError = ref(''), busy = ref(Boolean(token))
const status = ref<'online'|'connecting'|'offline'|'denied'>('connecting')
const scene = shallowRef<Scene>({nodes:[],variables:{}})
const layout = shallowRef<Scene>(scene.value)
const ready = ref(false), canUndo = ref(false), canRedo = ref(false)
const revision = ref(0)
const editing = computed(() => session.value?.role === 'edit' && status.value === 'online')
const selected = ref<string[]>([])
const picked = computed(() => roots(scene.value,selected.value))
const collapsed = ref(new Set<string>())
const tab = ref<'layers'|'components'>('layers')
const searching = ref(false), search = ref('')
const menu = ref(''), message = ref(''), panel = ref('')
const tool = ref<Tool>('select'), hand = ref(false)
const peers = shallowRef<Peer[]>([])
const following = ref('')
const sharedRole = ref<Role>('view')
const random = crypto.getRandomValues(new Uint16Array(1))[0]
const username = ref('设计师 ' + (100 + random % 900))
const color = ['#275DDF','#B34863','#138465','#9350CF','#BF611E'][random%5]
const title = computed(() => room === 'main' && scene.value.nodes.some(n => n.id === 'poster-a') ? '声场 · 海报设计' : room === 'main' ? '我的画布' : room)
let client: CollabClient | undefined
let messageTimeout = 0
let lastPresence: { cursor: Point | null; viewport: Viewport } | undefined
const shareUrl = computed(() => {
  const link = new URL('/',location.origin)
  link.searchParams.set('room',room)
  const credential = sharedRole.value === 'edit' ? session.value?.editToken : session.value?.viewToken
  link.hash = new URLSearchParams({ token: credential ?? '' }).toString()
  return link.href
})

function notify(text: string) {
  message.value = text
  window.clearTimeout(messageTimeout)
  messageTimeout = window.setTimeout(() => { message.value = '' },3600)
}
async function request(path: string, body?: File) {
  const response = await fetch('/api/' + path + '?room=' + encodeURIComponent(room), {
    method: body ? 'POST' : 'GET', headers: { Authorization:'Bearer ' + token }, body,
  })
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}))
    throw new Error(typeof detail?.error === 'string' ? detail.error : '请求失败：'+response.status)
  }
  return response
}
function valid(id: string, key: string | null): key is string {
  return Boolean(key && /^[A-Za-z0-9_-]{16,128}$/.test(key) && /^[A-Za-z0-9_-]{1,64}$/.test(id))
}
async function loadImage(key:string) {
  return new Uint8Array(await (await request('images/'+encodeURIComponent(key))).arrayBuffer())
}
function setLink(id: string, key: string) {
  const link = new URL('/',location.origin)
  link.searchParams.set('room',id)
  link.hash = new URLSearchParams({token:key}).toString()
  history.replaceState(null,'',link)
}
function join() {
  const text = invite.value.trim()
  if (text.includes('#') && !URL.canParse(text,location.href)) {
    authError.value='邀请链接格式错误，请复制完整链接。'
    return
  }
  const url = text.includes('#') ? new URL(text, location.href) : null
  const key = url ? new URLSearchParams(url.hash.slice(1)).get('token') : text
  const id = url?.searchParams.get('room') ?? room
  if (!valid(id,key)) { authError.value='邀请链接或令牌无效，请检查是否复制完整。'; return }
  setLink(id,key)
  location.reload()
}
async function connect() {
  if (!token) return
  try {
    if (!valid(room,token)) throw new Error('房间名或访问令牌格式无效。')
    const grant: Session = await (await request('session')).json()
    // 接收管理员令牌后立即换成当前房间凭据，避免从地址栏复制跨房间权限。
    token = grant.editToken ?? grant.viewToken
    setLink(room,token)
    session.value = grant
    client = new CollabClient({ room, token, onError: notify, render: png,
      onReplace() {
        // 整稿替换后资源键可能复用，需要释放旧画布的图片缓存和临时手势。
        revision.value++
        selected.value = []
        collapsed.value.clear()
        layout.value = {nodes:[],variables:{}}
        tab.value='layers'
        searching.value=false
        search.value=''
        tool.value='select'
        following.value=''
        lastPresence=undefined
        void nextTick(() => { document.title = title.value+' — MyPencil' })
      },
      onScene(value) {
        scene.value = value
        if (!ready.value) {
          selected.value = value.nodes.some(n => n.id === 'poster-a') ? ['poster-a'] : []
          for (const n of value.nodes)
            if (n.parentId && n.parentId !== selected.value[0]) collapsed.value.add(n.parentId)
          ready.value = true
          document.title = title.value + ' — MyPencil'
        }
        const ids = new Set(value.nodes.map(n => n.id))
        selected.value = selected.value.filter(id => ids.has(id))
        canUndo.value = Boolean(client?.canUndo)
        canRedo.value = Boolean(client?.canRedo)
      },
      onPeers(value) {
        peers.value = value
        if (!value.some(n => n.id === following.value)) following.value = ''
      },
      onStatus(value) {
        status.value = value
        if (value !== 'online') {
          following.value = ''
          peers.value = []
          tool.value = 'select'
        } else if (lastPresence) presence(lastPresence.cursor,lastPresence.viewport)
        if (value === 'denied') {
          session.value = undefined
          authError.value = '访问被拒绝，请重新填写邀请链接。'
        }
      },
    })
  } catch (error) { session.value = undefined; authError.value = errorText(error) }
  finally { busy.value = false }
}
function presence(cursor: Point | null, viewport: Viewport) {
  lastPresence = { cursor, viewport }
  if (status.value === 'online') client?.presence({
    name: username.value.trim() || '访客', color, cursor, viewport, selection: [...selected.value],
  })
}
function toggle(name: string) { menu.value = menu.value === name ? '' : name }
function choose(ids: string[]) {
  selected.value = ids
  const parents = new Map(scene.value.nodes.map(n=>[n.id,n.parentId]))
  for (const id of ids) {
    for (let parent = parents.get(id); parent; parent = parents.get(parent)) collapsed.value.delete(parent)
  }
}
function layerClick(e: MouseEvent,id: string) {
  choose(e.shiftKey ? selected.value.includes(id) ? selected.value.filter(s => s !== id) : [...selected.value,id] : [id])
}
function fitSelected(id?: string) {
  panel.value = ''
  following.value = ''
  stage.value?.fit(id ? [id] : selected.value)
}
function commit(actions: Action[], ids?: string[]) {
  if (!client || !editing.value || !actions.length) return
  try {
    client.write(actions)
    if (ids) choose(ids)
  } catch (error) { notify(errorText(error)) }
}
function historyStep(forward: boolean) {
  if (!client || !editing.value) return
  try { if (forward) client.redo(); else client.undo() }
  catch (error) { notify(errorText(error)) }
}
function instance(source: SceneNode) {
  // 从组件右侧开始找空位，不覆盖相邻画板，也不让实例被上级画框裁掉。
  const boxes = boundsMap(scene.value)
  const anchor = boxes.get(source.id) ?? source
  const y = anchor.y
  let x = anchor.x + anchor.width + 24
  const occupied = scene.value.nodes.flatMap(n => {
    const b = boxes.get(n.id)
    return !n.parentId && n.visible && b && b.y < y + source.height && b.y + b.height > y ? [b] : []
  }).sort((a,b) => a.x - b.x)
  for (const b of occupied) {
    if (b.x >= x + source.width + 24) break
    x = Math.max(x, b.x + b.width + 24)
  }
  const node = makeNode({ type:'instance', name:source.name + ' · 实例', x,y,
    width:source.width, height:source.height, componentId:source.id, fill:source.fill,
    fillVariable:source.fillVariable, radius:source.radius, image:source.image, gradient:source.gradient,
    stroke:source.stroke, strokeWidth:source.strokeWidth, shadow:source.shadow,
    layout:source.layout, padding:source.padding, gap:source.gap })
  commit([{ kind:'create', node }],[node.id])
  void nextTick(() => requestAnimationFrame(() => stage.value?.fit([node.id])))
}
function remove() {
  commit(picked.value.filter(n => !n.locked).map(n => ({kind:'delete',id:n.id})),[])
}
function setTool(value: Tool) {
  if (!editing.value && !['select','hand','ruler'].includes(value)) return false
  tool.value = value
  panel.value = ''
  return true
}
const layers = computed(() => {
  const groups = new Map<string|null,SceneNode[]>()
  for (const n of scene.value.nodes) {
    const group = groups.get(n.parentId) ?? []
    group.push(n)
    groups.set(n.parentId,group)
  }
  const rows: { node: SceneNode; depth: number; branch: boolean }[] = []
  const query = search.value.toLowerCase()
  function visit(parentId:string|null, depth:number) {
    const nodes = (groups.get(parentId) ?? []).sort(compareNodes)
    for (const node of nodes) {
      const branch = groups.has(node.id)
      if ((!query || node.name.toLowerCase().includes(query)) && (tab.value === 'layers' || node.type === 'component'))
        rows.push({node,depth:query || tab.value === 'components' ? 0 : depth,branch:branch && tab.value === 'layers' && !query})
      if (branch && (!collapsed.value.has(node.id) || query || tab.value === 'components')) visit(node.id,depth+1)
    }
  }
  visit(null,0)
  return rows
})

async function copy(text:string) {
  try { await navigator.clipboard.writeText(text); notify('已复制') }
  catch { notify('请选中文字后手动复制') }
}
async function png() {
  if (!stage.value) throw new Error('画布尚未就绪')
  return stage.value.exportPng()
}
async function download(format:'fig'|'png') {
  menu.value = ''
  try {
    const a = document.createElement('a')
    a.download = title.value + '.' + format
    if (format === 'fig') a.href = URL.createObjectURL(await (await request('fig')).blob())
    else a.href = 'data:image/png;base64,' + await png()
    a.click()
    if (format === 'fig') window.setTimeout(() => URL.revokeObjectURL(a.href),5000)
  } catch (error) { notify(errorText(error)) }
}
async function importFig() {
  const selectedFile = file.value?.files?.[0]
  if (!selectedFile || !file.value || !editing.value) return
  file.value.value = ''
  if (selectedFile.size > 32 * 1024 * 1024) { notify('文件不能超过 32 MiB'); return }
  if (!window.confirm('导入会替换当前房间内所有人的图稿。建议先导出备份，确认替换？')) return
  try {
    await request('fig',selectedFile)
    notify('已导入 '+selectedFile.name)
  } catch (error) { notify(errorText(error)) }
}
function keydown(e:KeyboardEvent) {
  if (!ready.value || e.isComposing || e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) return
  const key = e.key.toLowerCase()
  const mod = e.ctrlKey || e.metaKey
  const shortcuts: Record<string,Tool> = { v:'select', h:'hand', f:'frame', r:'rect', o:'ellipse', p:'path', t:'text', m:'ruler' }
  if (key === 'alt') stage.value?.measure(true)
  else if (mod) {
    // 只读及断线时不构造编辑动作，也不拦截浏览器快捷键。
    if (!editing.value) return
    if (key === 'z') historyStep(e.shiftKey)
    else if (key === 'y') historyStep(true)
    else if (key === 'd') duplicate(scene.value,picked.value,commit)
    else return
  } else if (key === 'escape') {
    if (menu.value || panel.value) { menu.value = ''; panel.value = '' }
    else { following.value=''; stage.value?.cancel(); setTool('select'); choose([]) }
  }
  else if (shortcuts[key]) { if (!setTool(shortcuts[key])) return }
  else if (key === ' ') hand.value = true
  else if (key === '+' || key === '=') stage.value?.zoomAt(1.25)
  else if (key === '-') stage.value?.zoomAt(.8)
  else if (e.shiftKey && e.code === 'Digit1') { following.value=''; stage.value?.fit() }
  else if (e.shiftKey && e.code === 'Digit2') fitSelected()
  else if (!editing.value) return
  else if (key === 'enter' && tool.value === 'path') stage.value?.finishPen()
  else if (key === 'delete' || key === 'backspace') remove()
  else if (['[',']'].includes(key) && picked.value.length === 1) commit(reorder(scene.value,picked.value[0].id,key === ']' ? 1 : -1))
  else if (key.startsWith('arrow')) {
    const step = e.shiftKey ? 10 : 1
    const dx = key === 'arrowleft' ? -step : key === 'arrowright' ? step : 0
    const dy = key === 'arrowup' ? -step : key === 'arrowdown' ? step : 0
    commit(picked.value.filter(n => !n.locked).map(n => update(n.id,{x:n.x+dx,y:n.y+dy})))
  } else return
  e.preventDefault()
}
function release(e?: KeyboardEvent) {
  if (!e || e.key === ' ') hand.value=false
  if (!e || e.key === 'Alt') stage.value?.measure(false)
}
function blur() { release(); menu.value='' }
function dismiss(e:Event) {
  if (!(e.target instanceof Element && e.target.closest('.has-menu'))) menu.value=''
}
onMounted(() => {
  void connect()
  window.addEventListener('keydown',keydown)
  window.addEventListener('keyup',release)
  window.addEventListener('blur',blur)
  window.addEventListener('pointerdown',dismiss)
})
onBeforeUnmount(() => {
  client?.close()
  window.clearTimeout(messageTimeout)
  window.removeEventListener('keydown',keydown)
  window.removeEventListener('keyup',release)
  window.removeEventListener('blur',blur)
  window.removeEventListener('pointerdown',dismiss)
})
</script>

<template>
  <main v-if="!session" class="login">
    <form @submit.prevent="join">
      <div class="brand"><img src="/mark.svg" alt=""/>MyPencil</div>
      <h1>打开协作画布</h1>
      <input v-model="invite" type="password" autocomplete="off" placeholder="粘贴邀请链接或访问令牌" aria-label="邀请链接或访问令牌" required />
      <p v-if="authError" role="alert">{{ authError }}</p>
      <button class="primary" :disabled="busy">{{ busy ? '正在连接…' : '打开画布' }}</button>
      <p v-if="local && !busy" class="local-tip">本机启动后，打开项目目录中的 <code>.mypencil/open.html</code> 即可直接进入。</p>
    </form>
  </main>
  <div v-else class="workspace" :class="{'show-layers':panel==='layers','show-inspector':panel==='inspector'}">
    <header>
      <div class="brand"><img src="/mark.svg" alt=""/><span>MyPencil</span></div>
      <button class="small-only" title="图层" @click="panel = panel === 'layers' ? '' : 'layers'"><Icon name="layers"/></button>
      <div class="history flex items-center gap-1">
        <button title="撤销 Ctrl+Z" :disabled="!editing || !canUndo" @click="historyStep(false)"><Icon name="undo"/></button>
        <button title="重做 Ctrl+Shift+Z" :disabled="!editing || !canRedo" @click="historyStep(true)"><Icon name="redo"/></button>
      </div>
      <div class="document has-menu">
        <button class="doc-name" title="文件菜单" @click="toggle('file')">
          <span class="truncate">{{ title }}</span><Icon name="down" :size="14"/>
        </button>
        <Icon v-if="status === 'online'" name="cloud" :size="17"/>
        <small v-else>{{ status === 'connecting' ? '连接中' : '已离线' }}</small>
        <small v-if="session.role === 'view'">只读</small>
        <div v-if="menu === 'file'" class="popover floating">
          <button v-if="editing" @click="menu='';file?.click()"><Icon name="upload"/>导入 .fig…</button>
          <button @click="download('fig')"><Icon name="download"/>导出 .fig</button>
          <button @click="download('png')"><Icon name="download"/>导出画布 PNG</button>
          <hr/>
          <button v-if="editing" :disabled="!picked.length" @click="duplicate(scene,picked,commit);menu=''"><Icon name="copy"/>复制图层<kbd>Ctrl D</kbd></button>
          <button v-if="editing" :disabled="!picked.length" @click="remove();menu=''"><Icon name="trash"/>删除图层<kbd>Del</kbd></button>
          <button @click="toggle('help')"><Icon name="help"/>键盘快捷键</button>
        </div>
        <input ref="file" type="file" accept=".fig" hidden @change="importFig"/>
      </div>
      <span class="grow"></span>
      <div class="has-menu members">
        <button class="avatars" title="在线成员与跟随" @click="toggle('people')">
          <span v-for="peer in peers.slice(0,3)" :key="peer.id" :style="{ background:peer.color }">{{ peer.name.slice(-1) }}</span>
          <span :style="{background:color}">我</span>
        </button>
        <div v-if="menu === 'people'" class="popover floating">
          <h2>在线成员 · {{ peers.length + 1 }}</h2>
          <input class="control" aria-label="我的名字" v-model="username" maxlength="64" @change="lastPresence && presence(lastPresence.cursor,lastPresence.viewport)"/>
          <button v-for="peer in peers" :key="peer.id" @click="following = following === peer.id ? '' : peer.id;menu=''">
            <span class="truncate" :style="{color:peer.color}">{{ peer.name }}</span><span class="ml-auto">{{ following === peer.id ? '停止跟随' : '跟随' }}</span>
          </button>
        </div>
      </div>
      <div class="has-menu share">
        <button class="primary" title="分享" @click="toggle('share')"><Icon name="share" :size="16"/><span>分享</span></button>
        <div v-if="menu === 'share'" class="popover floating">
          <h2>分享画布</h2>
          <select v-model="sharedRole" class="control" aria-label="邀请权限">
            <option value="view">获得链接的人可查看</option>
            <option v-if="session.editToken" value="edit">获得链接的人可编辑</option>
          </select>
          <input class="control" :value="shareUrl" readonly aria-label="邀请链接" @focus="($event.target as HTMLInputElement).select()"/>
          <button class="primary" @click="copy(shareUrl)"><Icon name="link"/>复制链接</button>
        </div>
      </div>
      <button class="small-only" title="属性面板" @click="panel=panel==='inspector'?'':'inspector'"><Icon name="inspector"/></button>
    </header>
    <aside class="left-panel panel">
      <div class="tabs">
        <button :class="{active:tab==='layers'}" @click="tab='layers'">图层</button>
        <button :class="{active:tab==='components'}" @click="tab='components'">组件</button>
        <span class="grow"></span>
        <button title="搜索图层" @click="searching=!searching;search=''"><Icon :name="searching?'close':'zoom'" :size="16"/></button>
        <button class="small-only" title="关闭图层" @click="panel=''"><Icon name="close"/></button>
      </div>
      <div v-if="searching" class="p-3"><input autofocus v-model="search" class="control" placeholder="搜索图层" aria-label="搜索图层"/></div>
      <div v-else class="layer-top">
        <Icon :name="tab==='layers'?'layers':'component'" :size="15"/>
        {{ tab==='layers'?'全部图层':'本地组件' }}
        <span>{{ tab==='layers' ? scene.nodes.length : layers.length }}</span>
      </div>
      <div class="tree overflow-y-auto grow">
        <div v-for="{node,depth,branch} in layers" :key="node.id" class="tree-item"
          :class="{selected:selected.includes(node.id),muted:!node.visible,master:['component','instance'].includes(node.type)}"
          :style="{paddingLeft:Math.min(depth,6)*15+'px'}" @dblclick="fitSelected(node.id)">
          <button v-if="branch" :title="collapsed.has(node.id)?'展开':'折叠'" @click="collapsed.has(node.id)?collapsed.delete(node.id):collapsed.add(node.id)"><Icon :name="collapsed.has(node.id)?'next':'down'" :size="12"/></button>
          <span v-else class="w-5 shrink-0"></span>
          <button class="node-label" :title="node.name" @click="layerClick($event,node.id)"><Icon :name="node.type" :size="15"/><span class="truncate">{{ node.name }}</span></button>
          <button v-if="editing && tab==='components'" title="创建实例" @click="instance(node)"><Icon name="plus" :size="14"/></button>
          <template v-else-if="editing">
            <button :class="{reveal:!node.locked}" title="锁定或解锁" @click="commit([update(node.id,{locked:!node.locked})])"><Icon :name="node.locked?'lock':'unlock'" :size="13"/></button>
            <button :class="{reveal:node.visible}" title="显示或隐藏" @click="commit([update(node.id,{visible:!node.visible})])"><Icon :name="node.visible?'visible':'hidden'" :size="14"/></button>
          </template>
        </div>
        <p v-if="!layers.length" class="p-3">{{ search ? '没有匹配的图层' : tab==='layers' ? '暂无图层' : '选择画板后可在右侧创建组件。' }}</p>
      </div>
      <div class="panel-footer">
        <i :class="{online:status==='online'}"></i>
        {{ status === 'online' ? '已连接' : '等待重连' }} · {{ peers.length+1 }} 人在线
        <button class="ml-auto" title="键盘快捷键" @click="toggle('help')"><Icon name="help" :size="16"/></button>
      </div>
    </aside>
    <div class="surface">
      <Stage v-if="ready" :key="revision" ref="stage" :scene="scene" :load-image="loadImage" :selected="selected" :tool="tool" :peers="peers" :following="following"
        :editable="editing" :hand="hand" @select="choose" @commit="commit" @tool="setTool" @presence="presence"
        @layout="layout=$event" @error="notify" @unfollow="following=''"/>
      <div v-else class="canvas-notice">{{ status==='offline'?'连接中断，正在重试…':'正在同步图稿…' }}</div>
      <button class="following" v-if="following" @click="following=''">正在跟随 {{ peers.find(p=>p.id===following)?.name }} · 退出</button>
      <div class="toolbar floating" role="toolbar" aria-label="画布工具">
        <template v-for="(name,key) in tools" :key="key">
          <template v-if="editing || ['select','hand','ruler'].includes(key)">
            <i v-if="key==='frame' || key==='ruler'"></i>
            <button :title="name" :aria-label="name" :aria-pressed="(hand?'hand':tool)===key" @click="setTool(key)"><Icon :name="key" :size="19"/></button>
          </template>
        </template>
      </div>
      <div v-if="tool==='path'" class="tool-hint">点击连线 · 拖动拉出曲线 · 点首点闭合 · Enter 完成 · Esc 取消</div>
      <div v-if="tool==='ruler'" class="tool-hint">点击选层，移向另一层测距 · 拖动测量</div>
    </div>
    <Inspector :scene="scene" :layout="layout" :nodes="picked" :editable="editing" @commit="commit" @close="panel=''"
      @copy="copy" @png="download('png')" @instance="instance"/>
    <div v-if="menu==='help'" class="veil has-menu" @click.self="menu=''">
      <div class="shortcuts floating">
        <h2>键盘快捷键<button title="关闭" @click="menu=''"><Icon name="close"/></button></h2>
        <div v-for="(key,action) in {'平移画布':'空格 + 拖动','缩放':'滚轮 / + −','适应全部 / 选区':'Shift + 1 / 2','多选':'Shift + 点击','查看间距':'Alt + 悬停','移动图层':'方向键','复制图层':'Ctrl + D','撤销 / 重做':'Ctrl + Z / Y','上移 / 下移一层':'] / [','退出当前操作':'Esc'}" :key="action">
          {{ action }}<kbd>{{ key }}</kbd>
        </div>
      </div>
    </div>
    <div v-if="message" class="toast" role="status">{{ message }}</div>
  </div>
</template>
