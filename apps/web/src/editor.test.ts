import assert from 'node:assert/strict'
import { test } from 'node:test'
import { makeNode, type SceneNode } from '@mypencil/scene-graph'
import { penGeometry, resizePath } from './editor.ts'

test('曲线包围盒取曲线上的极值而非远端控制点，锚点转为节点局部坐标', () => {
  // 两个控制点在 y=-50，而曲线最低坐标是 y=-25。
  const shape = penGeometry([
    {x:25,y:50,handle:{x:25,y:-50}},
    {x:125,y:50,handle:{x:125,y:150}},
  ],false)
  assert.deepEqual(shape, {
    x:25,y:-25,width:100,height:75,path:'M0 75 C0 -25 100 -25 100 75',
  })
})

test('折线接入曲线，闭合时使用首点的镜像柄，开口时不假设闭合', () => {
  const points = [
    {x:0,y:0,handle:{x:30,y:0}},
    {x:100,y:0},
    {x:100,y:100},
    {x:-100,y:100},
  ]
  const open = penGeometry(points,false)
  assert.equal(open.path,'M100 0 C130 0 200 0 200 0 L200 100 L0 100')
  const closed = penGeometry(points,true)
  assert.equal(closed.path, open.path+' C0 100 70 0 100 0 Z')
  assert.equal(penGeometry(points.slice(1),true).path,'M200 0 L200 100 L0 100 Z')
})

test('非等比缩放同步更新曲线控制点、顶点和直线，不修改源路径或未支持的绘制命令', () => {
  const source = makeNode({ type:'path',width:200,height:100,path:'M100 0 C100 -25 200 50 200 100 L0 100 Z' })
  const patch: Partial<SceneNode> = {width:100,height:300}
  resizePath(source,patch)
  assert.equal(patch.path,'M50 0 C50 -75 100 150 100 300 L0 300 Z')
  assert.equal(source.path,'M100 0 C100 -25 200 50 200 100 L0 100 Z')
  const other: Partial<SceneNode> = {width:120}
  resizePath({...source,path:'M0 0 A12 12 0 0 1 50 50'},other)
  assert.equal(other.path,undefined)
})
