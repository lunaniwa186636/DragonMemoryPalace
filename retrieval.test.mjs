import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {openPalace} from './palace.mjs';
import {lexicalSearch} from './retrieval.mjs';

const same=async()=>new Float32Array([1,0]);
function memory(t,encode=same,cross=null){
  const p=openPalace(':memory:',encode,null,Date.now,cross);
  t.after(()=>p.close());
  return p;
}
const put=(p,topic,note)=>p.run('remember',{topic,note});
const find=async(p,query,limit=3)=>(await p.run('recall',{query,limit})).matches;

test('稀有英文术语可补回向量漏检；常见虚词、日期不单独放行',async t=>{
  const vec=async s=>new Float32Array(s.includes('。')?[1,0]:[0,1]);
  const p=memory(t,vec,vec);
  await put(p,'workshop','Galvanometer calibration on Friday');
  for(let i=0;i<20;i++)await put(p,'office '+i,'the weekly review');
  assert.equal((await find(p,'Where is my galvanometer?'))[0].topic,'workshop');
  assert.deepEqual(await find(p,'What did she do in 2049?'),[]);
  assert.deepEqual(await find(p,'Who are they?'),[]);
});

test('按同会话序号补上下文，不跨会话，不在更正或遗忘后返回旧正文',async t=>{
  const p=memory(t);
  await put(p,'班会:1 春季','张三：谁在值班？');
  const old=await put(p,'班会:2 春季','小明：周五是我。');
  await put(p,'班会:2 夏季','小明：另一班。');
  await put(p,'其他:2 春季','小明：别处。');
  const one=async()=> (await find(p,'班会:1 春季',1))[0];
  assert.deepEqual((await one()).context.map(x=>x.id),[old.id]);
  const fresh=await put(p,'班会:2 春季','小明：周四是我。');
  assert.deepEqual((await one()).context.map(x=>x.id),[fresh.id]);
  await p.run('forget',{id:fresh.id});
  assert.equal((await one()).context,undefined);
});

test('普通独立笔记、序号歧义和非连续发言不自动拼接',()=>{
  const rows=['日志','日志2','讨论:1','讨论:2','讨论:02','讨论:4'].map(topic=>({id:topic,topic,note:'小林：记录'}));
  const lex=lexicalSearch(rows,'日志');
  for(const row of rows)assert.equal(lex.context([{row}]).size,0);
});

test('补充缺失关键词，避免把相同正文重复排在前列',()=>{
  const rows=['Mars','Mars','Orion'].map((note,i)=>({id:String(i),topic:'memo',note}));
  const lex=lexicalSearch(rows,'Mars Orion');
  const top=lex.select(rows.map(row=>({row,score:1})),2);
  assert.deepEqual(top.map(x=>x.row.note),['Mars','Orion']);
});

test('多线索扩展可选，默认前三不变；长度有界，主结果与上下文不重复',async t=>{
  const p=memory(t);
  for(let i=0;i<14;i++)await put(p,'chat:'+i,'Bea: telescope '+i);
  const args={query:'telescope'};
  const {matches}=await p.run('recall',args),more=await find(p,'telescope',12);
  assert.equal(matches.length,3);assert.equal(more.length,12);
  assert.deepEqual(matches.map(x=>x.id),more.slice(0,3).map(x=>x.id));
  const ids=more.flatMap(x=>[x.id,...(x.context??[]).map(y=>y.id)]);
  assert.equal(new Set(ids).size,ids.length);
  for(const limit of [-1,0,1.5,13,'3',null])await assert.rejects(p.run('recall',{...args,limit}),/limit/);
  await assert.rejects(p.run('recall',{limit:3}),/query/);
});

test('密集待审关联不进召回快照，仍可单独审核',async t=>{
  const p=memory(t);
  for(let i=0;i<24;i++)await put(p,'场次'+i,'会议记录');
  assert.equal((await p.run('dream')).pending,276);
  const original=DatabaseSync.prototype.prepare;
  let rows=0;
  try{
    DatabaseSync.prototype.prepare=function(sql,...args){
      const stmt=original.call(this,sql,...args);
      if(/\bfrom\s+pair\b/i.test(sql)){
        const all=stmt.all;
        stmt.all=function(...params){const result=all.apply(this,params);rows+=result.length;return result};
      }
      return stmt;
    };
    const found=await find(p,'会议记录');
    assert.equal(found.length,3);
    assert.ok(found.every(m=>m.related.length===0));
    assert.equal(rows,0);
  }finally{DatabaseSync.prototype.prepare=original}
  assert.equal((await p.operate('state')).pairs.length,276);
});
