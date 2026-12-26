import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applyActions, bounds, children, hitTest, localToWorld, makeNode, reorder, resolveScene, validateScene, worldToLocal } from './index.ts'

test('父级矩阵、命中和包围盒共享顺时针中心旋转',()=>{
  const frame=makeNode({id:'f',type:'frame',x:100,y:150,rotation:90})
  const child=makeNode({id:'e',parentId:'f',type:'ellipse',x:10,y:20,width:60,height:20})
  const scene={nodes:[frame,child],variables:{}}
  const position=localToWorld(scene,'e',{x:30,y:10})
  assert.deepEqual(position,{x:170,y:190})
  const p=worldToLocal(scene,'e',position)
  assert.ok(Math.abs(p.x-30)<1e-6 && Math.abs(p.y-10)<1e-6)
  assert.equal(hitTest(scene,position)?.id,'e')
  assert.equal(hitTest(scene,{x:179,y:161})?.id,'f')
  const b=bounds(scene,'e')
  assert.equal(b.x,160)
  assert.equal(b.height,60)
})

test('非法动作组、环和未知属性均不损坏检查点',()=>{
  const frame=makeNode({id:'f',type:'frame'})
  const scene={nodes:[frame],variables:{}}
  assert.throws(()=>applyActions(scene,[{kind:'update',id:'f',patch:{x:30}},{kind:'update',id:'f',patch:{parentId:'f'}}]))
  assert.equal(scene.nodes[0].x,0)
  assert.throws(()=>validateScene({nodes:[{...frame,active:true}],variables:{}}))
  assert.throws(()=>makeNode({type:'rect',width:Infinity}))
  assert.throws(()=>applyActions(scene,[{kind:'update',id:'f',patch:{fill:'pink'}}]))
})

test('填充切换清理旧图片、渐变或变量，显式底色在变量删除后仍可回退',()=>{
  const gradient={start:{x:0,y:0},end:{x:1,y:0},stops:[
    {offset:0,color:'#000000'},{offset:1,color:'#ffffff'}
  ]}
  const image={key:'photo.png',fit:'cover' as const,opacity:1}
  const solid=makeNode({id:'r',type:'rect',fill:'#112233'})
  let scene=validateScene({nodes:[{...solid,gradient}],variables:{主题:'#00ff00'}})
  function update(patch:Partial<typeof solid>) {
    scene=applyActions(scene,[{kind:'update',id:'r',patch}])
    return scene.nodes[0]
  }
  assert.deepEqual(update({image}),{...solid,image})
  assert.deepEqual(update({fill:solid.fill}),solid)
  assert.deepEqual(update({fillVariable:'主题'}),{...solid,fillVariable:'主题'})
  assert.deepEqual(update({gradient}),{...solid,gradient})
  assert.deepEqual(update({image:undefined}),{...solid,gradient})
  assert.deepEqual(update({fill:'#abcdef',image}),{...solid,fill:'#abcdef',image})
  assert.deepEqual(update({fill:solid.fill,fillVariable:'主题'}),{...solid,fillVariable:'主题'})
  assert.equal(resolveScene(scene).nodes[0].fill,'#00ff00')
  scene=applyActions(scene,[{kind:'variable',name:'主题',value:null}])
  assert.equal(resolveScene(scene).nodes[0].fill,solid.fill)
  assert.deepEqual(update({image}),{...solid,image})
  assert.deepEqual(update({gradient}),{...solid,gradient})
})

test('自动布局允许零间距，创建和修改都拒绝负间距',()=>{
  const frame=makeNode({type:'frame',id:'f',layout:'row',gap:0})
  assert.equal(frame.gap,0)
  assert.throws(()=>makeNode({...frame,gap:-1}))
  assert.throws(()=>applyActions({nodes:[frame],variables:{}},[{kind:'update',id:'f',patch:{gap:-0.5}}]))
})

test('实例覆盖优先于变量；解析不改变源组件，阻止递归引用',()=>{
  const component=makeNode({id:'c',type:'component'})
  const text=makeNode({id:'t',parentId:'c',type:'text',text:'原文',fillVariable:'主题'})
  const instance=makeNode({id:'i',type:'instance',componentId:'c',overrides:{t:{text:'新文',fill:'#ffff00'}}})
  const scene=validateScene({nodes:[component,text,instance],variables:{主题:'#0000ff'}})
  const output=resolveScene(scene)
  assert.equal(output.nodes[1].fill,'#0000ff')
  assert.equal(output.nodes[3].fill,'#ffff00')
  assert.equal(output.nodes[3].text,'新文')
  assert.equal(scene.nodes[1].text,'原文')
  assert.throws(()=>applyActions(scene,[{kind:'update',id:'i',patch:{parentId:'c'}}]),/循环/)
})

test('相同排序键也能调整层次，删除画框连同子树',()=>{
  const scene={nodes:['a','b','c'].map(id=>makeNode({type:'frame',id,orderKey:'1'})),variables:{}}
  const moved=applyActions(scene,reorder(scene,'b',1))
  assert.deepEqual(children(moved,null).map(n=>n.id),['a','c','b'])
  const remaining=applyActions(moved,[{kind:'update',id:'c',patch:{parentId:'b'}},{kind:'delete',id:'b'}])
  assert.deepEqual(remaining.nodes.map(n=>n.id),['a'])
})
