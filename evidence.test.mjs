import {test} from 'node:test';
import assert from 'node:assert/strict';
import {openPalace} from './palace.mjs';
import {instant} from './evidence.mjs';
function setup(t){
  const vec=async s=>new Float32Array(/[?？]$/.test(s)?[0,1]:[1,0]);
  const p=openPalace(':memory:',vec,null,Date.now,vec);
  t.after(()=>p.close());
  return p;
}

test('原文按需回读，保护代理对，摘录位置可核对',async t=>{
  const p=setup(t),source='x'.repeat(3999)+'🌻'+'\r\n'+'  sapphire flower  '+ '\n'+'y'.repeat(4000);
  const {id}=await p.run('remember',{topic:'garden',note:'notes',source});
  let text='',offset=0;
  do{
    const page=await p.run('read_memory',{id,offset});
    assert.ok(page.source.length<=4000&&page.source.isWellFormed());
    text+=page.source;offset=page.next;
  }while(offset!==null);
  assert.equal(text,source);
  const state=await p.operate('state');
  assert.equal(state.items[0].hasEvidence,true);
  assert.ok(!JSON.stringify(state).includes('sapphire'));
  const {matches:[hit]}=await p.run('recall',{query:'sapphire flower'});
  assert.equal(hit.id,id);assert.equal(hit.source,undefined);
  assert.equal(hit.sourceLength,source.length);
  const span=hit.evidence[0];
  assert.equal(span.text,source.slice(span.offset,span.offset+span.text.length));
  assert.match(span.text,/sapphire/);
  for(const offset of [-1,1.1,4000,source.length+1])await assert.rejects(p.run('read_memory',{id,offset}));
  const line='sapphire '.padEnd(359,'a')+'🌻';
  await p.run('remember',{topic:'garden',note:'notes',source:line});
  const [second]=(await p.run('recall',{query:'sapphire'})).matches;
  assert.equal(second.evidence[0].text,line.slice(0,359));
});
test('更正、遗忘和编辑保护',async t=>{
  const p=setup(t),note={topic:'test',note:'hello'},first=await p.run('remember',{...note,source:'prior'});
  assert.equal((await p.run('remember',note)).id,first.id);
  await assert.rejects(p.operate('edit',{...note,id:first.id,room:'花园'}),/核对原文/);
  const {id}=await p.run('remember',{...note,source:'new'});
  assert.notEqual(first.id,id);
  await assert.rejects(p.run('read_memory',{id:first.id}));
  assert.equal((await p.operate('read_memory',{id})).source,'new');
  const next=await p.operate('edit',{...note,id,room:'花园',replaceEvidence:true});
  assert.notEqual(next.id,id);
  assert.equal((await p.run('read_memory',{id:next.id})).total,0);
  const saved=await p.run('remember',{...note,source:'removed'});
  await p.run('forget',{id:saved.id});
  await assert.rejects(p.run('read_memory',{id:saved.id}));
  assert.deepEqual((await p.run('recall',{query:'removed'})).matches,[]);
});
test('日期截止包含当天，旧时视图不返回未来事实，最新冲突保留两条',async t=>{
  const p=setup(t),put=(topic,at,factValue)=>p.run('remember',{topic,note:'登记',factKey:'居住城市',factValue,at});
  await put('甲','2024-01-01T23:59:59Z','杭州');
  await put('乙','2025-01-01','宁波');
  const ask=(query,asOf)=>p.run('recall',asOf?{query,asOf}:{query});
  const then=await ask('居住城市','2024-01-01');
  assert.equal(then.matches.length,1);assert.ok(!JSON.stringify(then).includes('宁波'));
  assert.equal(then.matches[0].timeline.changed,false);
  assert.equal((await ask('现在居住城市')).matches[0].timeline.factValue,'宁波');
  assert.equal((await ask('以前居住城市')).matches[0].timeline.status,'earlier');
  await put('丙','2025-01-01T08:00:00+08:00','绍兴');
  const now=await ask('居住城市');
  assert.deepEqual(now.matches.map(m=>m.timeline.status),['conflict','conflict','earlier']);
  assert.equal(now.matches[0].timeline.otherVersions.length,2);
});
test('普通记录按标题日期及简单陈述生成提示，缺少证据不会编造原文',async t=>{
  const p=setup(t);
  const {id}=await p.run('remember',{topic:'旅行 2023/02/20 (Mon) 12:20',note:'I live in London.'});
  const {matches:[m]}=await p.run('recall',{query:'London',asOf:'2023-02-20'});
  assert.equal(m.timeline.timeSource,'title');assert.equal(m.timeline.inferred,true);
  assert.equal(m.timeline.factValue,'London');assert.equal((await p.run('read_memory',{id})).total,0);
});
test('二次查找会补回关键词，数字不会单独触发扩展',async t=>{
  const p=setup(t);
  for(let i=0;i<12;i++)await p.run('remember',{topic:'case '+i,note:i<2?'amber stone':'cloudy sky'});
  const {matches}=await p.run('recall',{query:'Which amber minerals?'});
  assert.equal(matches.length,2);
  assert.ok(matches.every(m=>m.followUp==='missing-term'));
  assert.deepEqual((await p.run('recall',{query:'Is 11 correct?'})).matches,[]);
});
test('时间、原文和成对事实校验',async t=>{
  const p=setup(t);
  for(const at of ['2024-02-31','2024-01-01T12:12','2023-02-29','bad',null])assert.throws(()=>instant(at));
  for(const bad of [{source:'a'.repeat(131073)},{source:'  '},{source:'a\0b'},{factKey:'city'},{factValue:'x'},{at:'2024-02-31'}])
    await assert.rejects(p.run('remember',{topic:'save',note:'x',...bad}));
  await assert.rejects(p.run('recall',{query:'save',asOf:'never'}));
});
