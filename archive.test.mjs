import {test} from 'node:test';
import assert from 'node:assert/strict';
import {openPalace} from './palace.mjs';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,unlinkSync,rmdirSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
const open=(path=':memory:')=>openPalace(path,async()=>new Float32Array([1,0]));
const insert=(p,topic,note='相同内容',room='花园')=>p.operate('edit',{topic,note,room,id:''});

test('风格可累加与撤回，普通闲聊和临时要求不修改偏好',async()=>{
 const p=open();
 try{
  for(let n=0;n<4;n++)await p.run('on_prompt',{prompt:'以后回复亲切一点'});
  assert.equal((await p.run('style_status')).warmth,2);
  const r=await p.run('on_prompt',{prompt:'帮我写个函数'});
  assert.match(r.hookSpecificOutput.additionalContext,/温暖/);
  await p.run('on_prompt',{prompt:'这次请回复直接一点'});
  assert.equal((await p.run('style_status')).warmth,2);
  assert.equal((await p.run('style_adjust',{axis:'warmth',change:0})).warmth,0);
  await assert.rejects(p.run('style_adjust',{axis:'detail',change:8}));
 } finally {p.close()}
});
test('旧库升级、重启、移动、同名保护与后台建议',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'palace-')),path=join(dir,'old.sqlite');
 const db=new DatabaseSync(path);
 db.exec("CREATE TABLE memory(id TEXT PRIMARY KEY,topic TEXT UNIQUE,note TEXT,updated TEXT); INSERT INTO memory VALUES('a','项目进度','原始内容','2025-01-01')");
 db.close();
 let p=open(path);
 try{
  assert.equal((await p.operate('state')).items[0].room,'工坊');
  await p.run('move_memory',{id:'a',room:'宝库'});
  await insert(p,'花园日记','原始内容');
  await assert.rejects(insert(p,'项目进度','意外覆盖'));
  await p.run('style_adjust',{axis:'detail',change:-1});
  await new Promise(ok=>setTimeout(ok,1500));
  assert.equal((await p.operate('state')).pairs.length,1);
  p.close();p=open(path);
  const r=await p.operate('state');
  assert.equal(r.items.find(i=>i.id==='a').room,'宝库');
  assert.equal(r.profile.detail,-1);
  const m=await p.run('remember',{topic:'项目进度',note:'更新'});
  assert.equal((await p.operate('state')).items.find(i=>i.id===m.id).room,'宝库');
  await assert.rejects(p.operate('edit',{id:'a',room:'花园',topic:'项目进度',note:'过期版本'}));
 } finally {p.close();unlinkSync(path);rmdirSync(dir)}
});
test('建立关联与解除，无重复建议，拒绝相似但不相同的合并',async()=>{
 const p=open();
 try{
  await insert(p,'雨声','轻音乐');await insert(p,'雨夜','爵士乐');
  await p.run('dream');await p.run('dream');
  const pairs=(await p.operate('state')).pairs;
  assert.equal(pairs.length,1);
  const pair=pairs[0];
  await assert.rejects(p.operate('review',{...pair,choice:'merge'}));
  await p.operate('review',{...pair,choice:'linked'});
  const hit=await p.run('recall',{query:'雨声'});
  assert.equal(hit.matches[0].related[0].topic,'雨夜');
  await p.operate('review',{...pair,choice:'ignored'});
  await p.run('dream');assert.equal((await p.operate('state')).pairs.length,0);
 }finally{p.close()}
});
test('相同正文需要确认，删除会清理关联、位置和反馈',async()=>{
 const p=open();
 try{
  await insert(p,'甲');await insert(p,'乙');await p.run('dream');
  const state=await p.operate('state');
  assert.equal(state.items.length,2);
  const pair=state.pairs[0];
  await p.operate('review',{...pair,choice:'merge'});
  const left=await p.operate('state');
  assert.equal(left.items.length,1);assert.equal(left.pairs.length,0);
  assert.equal(left.items[0].id,pair.a);
  await assert.rejects(p.operate('review',{...pair,choice:'merge'}));
 }finally{p.close()}
});
test('正反反馈满足门槛后启用微调，精确命中仍排在前面',async()=>{
 const p=open();
 try{
  for(let i=0;i<12;i++){
   const topic='主题'+String(i).padStart(2,'0');
   await insert(p,topic,'内容'+i);
   const r=await p.run('recall',{query:topic});
   assert.equal(r.learnedRanking,false);
   await p.run('feedback',{ticket:r.matches[0].ticket,helpful:i%2===0});
  }
  const r=await p.run('recall',{query:'主题01'});
  assert.equal(r.learnedRanking,true);
  assert.equal(r.matches[0].topic,'主题01');
 }finally{p.close()}
});
test('手动点亮使用现有记忆向量，旧 ID 不可写入，保留评分和正文',async t=>{
  const p=open(); t.after(()=>p.close());
  const {id}=await p.operate('edit',{id:'',topic:'明日计划',note:'仰望星空',room:'观星台'});
  const change=await p.operate('rekindle',{id});
  assert.equal(change.strength,.7);
  const s=await p.operate('state');
  assert.equal(s.items[0].note,'仰望星空');assert.equal(s.feedback.total,0);
  assert.equal(s.items[0].strength,.7);assert.equal(s.items[0].room,'观星台');
  await p.run('remember',{topic:'明日计划',note:'去图书馆'});
  await assert.rejects(p.operate('rekindle',{id}),/更新/);
  assert.equal((await p.operate('state')).items[0].strength,.6);
});

test('v1.0.0 的旧分类名可用于 move_memory 和 weave_dream',async t=>{
  const p=open();t.after(()=>p.close());
  const {id}=await p.run('remember',{topic:'出游日记',note:'在海边散步。'});
  await p.run('move_memory',{id,room:'时光回廊'});
  assert.equal((await p.operate('state')).items.find(m=>m.id===id).room,'摩涅莫绪涅回廊');
  const r=await p.run('weave_dream',{ticket:'expired',topic:'海边散步',note:'我沿着海岸走了一圈。',room:'时光回廊'});
  assert.equal(r.queued,false);
});
