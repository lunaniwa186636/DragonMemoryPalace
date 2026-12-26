import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {openPalace} from './palace.mjs';
import {planLessons,applyLessons} from './replay.mjs';
const encode=async s=>new Float32Array(s.includes('星空')?[1,0]:[0,1]);
const send=(p,prompt)=>p.run('on_memory_prompt',{cwd:tmpdir(),prompt});
const ticket=r=>r.hookSpecificOutput?.additionalContext.match(/ticket 填 ([a-f0-9-]+)/)?.[1];
const read=p=>p.operate('state');
const submit=(p,t,fields={})=>p.run('weave_dream',{ticket:t,topic:'星空相册',room:'观星台',note:'计划设计一本记录四季星空的相册。',...fields});
function setup(t,path=':memory:',encoder=encode,time=Date.now){
  const p=openPalace(path,encoder,null,time);t.after(()=>p.close());return p;
}
function tmp(t){
  const dir=mkdtempSync(join(tmpdir(),'sleep-palace-'));
  t.cleanup=()=>rmSync(dir,{recursive:true,force:true});
  return join(dir,'test.sqlite');
}
test('口语摘要入队，跨轮提炼替代本轮简短规则，单次票据，来源和归类可见',async t=>{
  const p=setup(t);
  const a=await send(p,'姐姐，我想做一个星空相册。');
  assert.equal((await read(p)).sleep.queued,1);
  assert.equal((await read(p)).items.length,0);
  assert.ok((await submit(p,ticket(a))).queued);
  assert.equal((await submit(p,ticket(a))).queued,false);
  const result=await send(p,'立即睡梦整理');
  assert.match(result.systemMessage,/已入宫 1 条/);
  const s=await read(p);assert.equal(s.items[0].room,'观星台');assert.ok(s.items[0].dreamed);
  assert.equal(s.items[0].note,'计划设计一本记录四季星空的相册。');
  assert.equal(s.feedback.total,0);
  await submit(p,ticket(await send(p,'我希望记录四季星空，做成相册。')));
  assert.equal((await p.operate('sleepNow')).skipped,1);
  await p.run('forget',{id:s.items[0].id});
  await submit(p,ticket(await send(p,'我想把星空做成相册。')));
  await p.operate('sleepNow');
  assert.equal((await read(p)).items.length,0);
});
test('本地目标无需助手调用，空闲自动处理，重启后补跑，服务竞争只入一次',async t=>{
  const file=tmp(t);
  let now=Date.now();
  const p=openPalace(file,encode,null,()=>now);
  await p.run('on_prompt',{prompt:'我的目标是通过日语一级考试。'});
  assert.equal((await read(p)).sleep.due,now+300000);
  now+=1234;await send(p,'你好');
  assert.equal((await read(p)).sleep.due,now+300000);
  p.close();now+=300001;
  const a=setup(t,file,encode,()=>now),b=setup(t,file,encode,()=>now);
  t.after(t.cleanup);
  for(let n=0;n<50&&(await read(a)).sleep.queued;n++)await new Promise(resolve=>setTimeout(resolve,20));
  const s=await read(b);assert.equal(s.items.length,1);assert.equal(s.items[0].room,'图书馆');
  assert.equal(s.sleep.queued,0);
});
test('拒绝提问、敏感内容、转述及无依据的提炼，撤回和暂停立即清队列',async t=>{
  const p=setup(t);
  for(const msg of ['我想做一个星空相册吗','我最喜欢的是星空，别记住','她说我想做一个星空相册','我想做一个星空相册，密码是开门','我的目标是住院治疗','示例，我想做一个星空相册','我想做一个星空相册\n不要记录']){
    assert.equal(ticket(await send(p,msg)),undefined,msg);
    assert.equal((await read(p)).sleep.queued,0);
  }
  const tok=ticket(await send(p,'我想做一个星空相册'));
  await assert.rejects(submit(p,tok,{note:'每天都要喝拿铁咖啡。'}));
  await assert.rejects(submit(p,tok,{note:'星空相册的密码是小龙。'}));
  await send(p,'刚才那条别记');
  assert.ok(!(await submit(p,tok)).queued);
  for(const mode of ['睡梦整理','自动记忆']){
    await send(p,'我想做一个星空相册');
    await send(p,'暂停'+mode);
    assert.equal((await read(p)).sleep.queued,0);
    assert.equal(ticket(await send(p,'我想做一个星空相册')),undefined);
    await send(p,'恢复'+mode);
  }
  assert.equal((await read(p)).items.length,0);
});
test('旧票据跨连接失效，向量计算中暂停不会入宫，错误可重试',async t=>{
  const path=tmp(t);let next;
  const p=setup(t,path,async s=>{await next?.();return encode(s)}),q=setup(t,path);
  t.after(t.cleanup);
  const tok=ticket(await send(p,'我想做一个星空相册'));
  await q.operate('sleepClear');
  assert.ok(!(await submit(p,tok)).queued);
  await send(p,'我想做一个星空相册');
  next=()=>{throw Error('encoder')};
  await assert.rejects(p.operate('sleepNow'),/encoder/);
  assert.equal((await read(p)).sleep.queued,1);
  next=()=>send(q,'暂停睡梦整理');
  await p.operate('sleepNow');
  assert.equal((await read(p)).items.length,0);
});
test('同主题手动记录原样保留，摘要票据过期后失效',async t=>{
  let now=Date.now();const p=setup(t,':memory:',encode,()=>now);
  await p.run('remember',{topic:'星空相册',note:'手动记录保留'});
  const tok=ticket(await send(p,'我希望把星空照片做成相册'));
  now+=300001;assert.ok(!(await submit(p,tok)).queued);
  await submit(p,ticket(await send(p,'我想记录四季星空')));
  assert.equal((await p.operate('sleepNow')).skipped,1);
  assert.equal((await read(p)).items[0].note,'手动记录保留');
});
test('历史只读取用户样本，一条记忆一次，尊重暂停，重复训练不增权，不伪造反馈',async t=>{
  const file=tmp(t),p=setup(t,file);
  const db=new DatabaseSync(file),h=new DatabaseSync(':memory:');
  t.after(()=>{db.close();h.close();t.cleanup()});
  db.exec('PRAGMA foreign_keys=ON');
  const a=await p.run('remember',{topic:'星空相册',note:'四季星空照片'});
  const b=await p.run('remember',{topic:'晚安小曲',note:'音乐'});
  h.exec("CREATE TABLE utterance(thread,seq,body,at,role)");
  for(const [i,msg] of ['星空相册很有意思','我想做四季星空相册','我想把四季星空做成一本相册','我很喜欢晚安小曲','我的晚安小曲别记','我的晚安小曲是什么'].entries())
    h.prepare('INSERT INTO utterance VALUES(?,?,?,?,?)').run('t',i,msg,i,i===3?'assistant':'user');
  const plan=await planLessons(db,h,[{thread:'t',id:a.id,seq:[0,1,2]},{thread:'t',id:b.id,seq:[3,4,5]}],encode);
  assert.equal(plan.scanned,5);assert.deepEqual(plan.lessons.map(x=>x.id),[a.id]);
  await send(p,'暂停聊天学习');
  assert.throws(()=>applyLessons(db,plan.lessons),/暂停/);
  await send(p,'恢复聊天学习');
  assert.equal(applyLessons(db,plan.lessons),1);
  assert.equal(applyLessons(db,plan.lessons),0);
  const s=await read(p);
  assert.equal(s.learning.signals,1);assert.equal(s.feedback.total,0);
  assert.ok(s.items.find(x=>x.id===a.id).strength>0.6);
  assert.ok((await p.run('recall',{query:'星空相册'})).matches.find(x=>x.id===a.id).fast>0);
  await p.run('forget',{id:a.id});
  assert.equal((await read(p)).sleep.trained,0);
  assert.equal(applyLessons(db,plan.lessons),0);
});
