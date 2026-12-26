import { makeNode, type Scene, type NodeInput, type SceneNode } from '@mypencil/scene-graph'

/** 主房间的初始稿：所有文字、几何和颜色均为普通可编辑图层。 */
export function posters():Scene {
  const nodes:SceneNode[]=[]
  const blue='#2347F4', paper='#FFFDF3', ink='#17181C', lime='#D6FF4A'
  const add=(input:NodeInput)=>{
    const k=String(nodes.length).padStart(3,'0')
    nodes.push(makeNode({orderKey:k,id:'track-'+k,...input}))
  }
  for (const side of ['a','b']) {
    const first=side==='a'
    const parentId='poster-'+side
    const fg=first?paper:lime
    const bg=first?blue:ink
    add({id:parentId,type:'frame',name:first?'01   频率 · Frequency':'02   脉冲 · Pulse',
      width:366,height:500,x:first?0:414,fill:bg,fillVariable:first?'群青':undefined})
    function label(text:string,x:number,y:number,width:number,fontSize:number,fontWeight=600) {
      add({type:'text',name:text,parentId,x,y,width,height:Math.ceil(fontSize*1.25),
        text,fontWeight,fontSize,fill:fg})
    }
    function rule(y:number) {
      add({parentId,type:'rect',name:'分隔线',x:22,y,width:322,height:1,fill:fg})
    }
    label('SOUND SERIES',22,19,150,11,700)
    label('VOL.  0'+(first?'1':'2'),294,19,60,11,700)
    rule(43)
    label(first?'Echo':'Pulse',19,41,288,82,700)
    label('®',first?223:243,59,25,20,400)
    if (first) {
      // 将波形放进透明子画框，整组可移动，展开后仍可单独编辑椭圆。
      add({id:'waves',parentId,type:'frame',name:'声波 · 29 条曲线',x:10,y:132,width:346,height:275,fill:'#00000000'})
      for(let i=0;i<29;i++) {
        add({parentId:'waves',type:'ellipse',name:'波形 '+(i+1),x:24+i*4.55,y:13+i*1.28,
          width:150,height:222,rotation:-32+i*3.6,fill:'#00000000',stroke:paper,strokeWidth:2.1})
      }
    } else {
      const points:string[]=[]
      for(let i=0;i<96;i++){
        const theta=i*Math.PI/48-Math.PI/2
        const r=i%4===1 || i%4===2 ? 126 : 52
        points.push((i===0?'M':'L')+(126+r*Math.cos(theta)).toFixed(3)+' '+(126+r*Math.sin(theta)).toFixed(3))
      }
      add({type:'path',name:'脉冲',parentId,x:57,y:143,width:252,height:252,fill:lime,fillVariable:'荧光黄',path:points.join(' ')+' Z'})
      add({type:'ellipse',name:'唱片内圈',parentId,x:155,y:241,width:56,height:56,fill:ink})
      add({type:'ellipse',name:'唱片中心',parentId,x:176,y:262,width:14,height:14,fill:lime,fillVariable:'荧光黄'})
    }
    rule(421)
    label(first?'SYNTH WAVES':'NIGHT SIGNAL',22,432,235,17,700)
    label('LIVE   /   SHANGHAI',22,460,240,11,500)
    label(first?'08.16':'08.17',267,434,85,29,700)
  }
  return {nodes,variables:{'荧光黄':lime,'群青':blue}}
}
