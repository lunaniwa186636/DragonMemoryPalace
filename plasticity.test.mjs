import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,unlinkSync,rmdirSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {openPalace} from './palace.mjs';

const encode=async text=>new Float32Array(text==='另一问'?[0,1]:[1,0]);
const recall=async(p,query='雨天')=>(await p.run('recall',{query})).matches;
const remember=(p,topic)=>p.run('remember',{topic,note:'雨天，另一问'});
const rate=(p,{ticket},helpful=true)=>p.run('feedback',{ticket,helpful});
const setup=(t,options={})=>{
  let now=Date.now();
  const p=openPalace(':memory:',options.encode??encode,null,()=>now);
  t.after(()=>p.close());
  return {p,advance:days=>now+=days*86400000};
};
async function pair(p,a,b,choice='linked'){
  const row=(await p.operate('state')).pairs.find(x=>[x.a,x.b].includes(a)&&[x.a,x.b].includes(b));
  assert.ok(row);
  await p.operate('review',{a:row.a,b:row.b,choice});
}
const edge=(list,a,b)=>list.find(x=>x.id===a).related.find(x=>x.id===b);
async function two(p){
  const {id:a}=await remember(p,'雨声'),{id:b}=await remember(p,'钢琴');
  await p.run('dream');
  return {a,b};
}

test('一次评价即改变同分排序，快权重区分不同输入，只读不强化',async t=>{
  const {p}=setup(t);
  await two(p);
  const [first,last]=await recall(p);
  assert.equal(last.fast,0);assert.equal(last.strength,0.6);
  await rate(p,last);
  await assert.rejects(rate(p,last),/失效/);
  const [good,other]=await recall(p);
  assert.equal(good.id,last.id);assert.equal(other.id,first.id);
  assert.equal(good.strength,0.7);assert.equal(good.fast,0.3799);
  assert.equal(other.fast,0);
  const alt=(await recall(p,'另一问')).find(m=>m.id===good.id);
  assert.equal(alt.fast,0);assert.equal(alt.strength,good.strength);
  for(let i=0;i<10;i++)assert.equal((await recall(p))[0].fast,good.fast);
  await rate(p,good,false);
  const changed=(await recall(p)).find(m=>m.id===good.id);
  assert.ok(changed.fast<0&&changed.strength<0.6);
});
test('单向加强、逆向独立，解除关联令旧票失效',async t=>{
  const {p}=setup(t),{a,b}=await two(p);
  assert.equal(edge(await recall(p),a,b),undefined);
  await pair(p,a,b);
  const before=await recall(p);
  const original=edge(before,a,b);
  assert.equal(original.weight,0.7);
  await rate(p,original);
  const after=await recall(p);
  assert.equal(edge(after,a,b).weight,0.805);
  assert.equal(edge(after,b,a).weight,0.7);
  assert.equal(after[0].strength,0.6);
  await rate(p,edge(after,b,a),false);
  assert.equal(edge(await recall(p),b,a).weight,0.455);
  await pair(p,a,b,'ignored');
  await assert.rejects(rate(p,edge(after,a,b)),/失效/);
  assert.equal(edge(await recall(p),b,a),undefined);
});
test('只有同一批双认可才强化已确认的关联',async t=>{
  const {p}=setup(t),{a,b}=await two(p);
  await pair(p,a,b);
  await rate(p,(await recall(p))[0]);
  await rate(p,(await recall(p))[1]);
  const both=await recall(p);
  assert.equal(edge(both,a,b).weight,0.7);
  for(const item of both)await rate(p,item);
  assert.equal(edge(await recall(p),a,b).weight,0.724);
  assert.equal(edge(await recall(p),b,a).weight,0.724);
});
test('两跳可解释、不会回环，不越过已拒绝的关系或召回门槛',async t=>{
  const vec=async s=>new Float32Array(s.startsWith('甲')?[1,0]:s.startsWith('乙')?[0.8,0.6]:[0.28,0.96]);
  const {p}=setup(t,{encode:vec});
  const add=async topic=>(await p.run('remember',{topic,note:topic+'的故事'})).id;
  const a=await add('甲云'),b=await add('乙风'),c=await add('丙星');
  await p.run('dream');await pair(p,a,b);await pair(p,b,c);
  const hit=await recall(p,'甲云');
  assert.equal(hit[0].id,a);assert.ok(hit.find(m=>m.id===b).association>0);
  assert.ok(!hit.some(m=>m.id===c));
  assert.equal(edge(hit,a,c).via,b);
  assert.equal(edge(hit,a,c).ticket,undefined);
  assert.ok(!edge(hit,a,a));
  await pair(p,a,b,'ignored');
  assert.equal(edge(await recall(p,'甲云'),a,c),undefined);
});
test('待审或忽略的端点不被间接联想绕过',async t=>{
  const {p}=setup(t),{a,b}=await two(p),c=(await remember(p,'水滴')).id;
  await p.run('dream');await pair(p,a,b);await pair(p,b,c);
  assert.equal(edge(await recall(p),a,c),undefined);
  await pair(p,a,c,'ignored');
  assert.equal(edge(await recall(p),a,c),undefined);
});
test('三种半衰期独立，宝库保留强度，重复评价有界',async t=>{
  const {p,advance}=setup(t),{a,b}=await two(p);
  await pair(p,a,b);
  await p.run('move_memory',{id:a,room:'宝库'});
  for(let i=0;i<50;i++)await rate(p,(await recall(p)).find(m=>m.id===a));
  const original=(await recall(p)).find(m=>m.id===a);
  assert.equal(original.strength,1);assert.equal(original.fast,0.7616);
  advance(14);
  assert.equal((await recall(p)).find(m=>m.id===a).fast,0.4621);
  advance(76);
  const hit=await recall(p);
  assert.equal(hit.find(m=>m.id===a).strength,1);
  assert.equal(hit.find(m=>m.id===b).strength,0.3);
  advance(30);
  assert.equal(edge(await recall(p),a,b).weight,0.35);
});
test('模拟旧库迁移、跨连接更新、重启保留、更正和遗忘级联清理',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'adaptive-')),path=join(dir,'sample.sqlite');
  let p=openPalace(path,encode),other;
  const inspect=fn=>{
    const db=new DatabaseSync(path);
    try{return fn(db)}finally{db.close()}
  };
  try{
    const {a,b}=await two(p);
    await pair(p,a,b);p.close();p=null;
    inspect(db=>db.exec('DROP TRIGGER unlink_weights; DROP TABLE adaptive_link; DROP TABLE adaptive_memory;'));
    p=openPalace(path,encode);other=openPalace(path,encode);
    const hit=await recall(p),next=await recall(other);
    await rate(p,edge(hit,a,b));
    await rate(other,edge(next,a,b));
    await rate(p,hit.find(m=>m.id===a));
    await rate(other,next.find(m=>m.id===a));
    p.close();p=openPalace(path,encode);
    const saved=await recall(p);
    assert.equal(edge(saved,a,b).weight,0.8732);
    assert.equal(saved.find(m=>m.id===a).strength,0.775);
    assert.ok(saved.find(m=>m.id===a).fast>0.5);
    await other.run('remember',{topic:'雨声',note:'雨天已结束'});
    await assert.rejects(rate(p,saved.find(m=>m.id===a)),/失效/);
    await assert.rejects(rate(p,edge(saved,a,b)),/失效/);
    await rate(p,(await recall(p)).find(m=>m.id===b));
    await other.run('forget',{id:b});
    inspect(db=>{
      for(const table of ['adaptive_link','adaptive_memory','rating'])
        assert.equal(db.prepare('SELECT count(*) n FROM '+table).get().n,0);
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
    });
  }finally{p?.close();other?.close();unlinkSync(path);rmdirSync(dir)}
});
