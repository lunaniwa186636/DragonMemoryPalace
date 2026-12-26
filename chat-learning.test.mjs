import {test} from 'node:test';
import assert from 'node:assert/strict';
import {openPalace} from './palace.mjs';
import {mkdtempSync,unlinkSync,rmdirSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';

const encode=async s=>new Float32Array(s.includes('爵士')?[0,1]:[1,0]);
const send=(p,prompt)=>p.run('on_memory_prompt',{prompt,cwd:'D:/new-chat'});
const state=p=>p.operate('state');
const recall=async(p,query='咖啡')=>(await p.run('recall',{query})).matches[0];
const together='今天我一边喝咖啡一边听爵士乐';
function setup(t){
  let now=Date.now();
  const p=openPalace(':memory:',encode,null,()=>now);
  t.after(()=>p.close());
  return {p,s:prompt=>send(p,prompt),advance:(minutes=6)=>now+=minutes*60000};
}

test('日常习惯、再次提及与一次性选择分开处理，不要求评价，不伪造显式样本',async t=>{
  const {p,s,advance}=setup(t);
  await s('我今天喝了杯咖啡');
  assert.equal((await state(p)).items.length,0);
  await s('姐姐，我每天早上都喝咖啡。');
  const first=await recall(p);
  assert.equal(first.note,'平时常喝咖啡。');
  assert.equal(first.strength,0.62);assert.ok(first.fast>0);
  assert.match((await s('推荐喝点什么？')).hookSpecificOutput.additionalContext,/常喝咖啡/);
  advance();
  await p.run('on_prompt',{prompt:'今天我又喝了杯咖啡'});
  const next=await recall(p);
  assert.ok(next.strength>first.strength&&next.fast>first.fast);
  assert.equal((await state(p)).feedback.total,0);
  const info=await p.run('memory_status');
  assert.equal(info.learning.signals,2);
  assert.match((await s('聊天学习状态')).systemMessage,/累计学习 2 次/);
});
test('普通聊天里的已存主题会学习，助手整理、单纯查询和不确定消息不训练',async t=>{
  const {p,s,advance}=setup(t);
  await p.run('remember',{topic:'雨天歌单',note:'窗边听钢琴曲'});
  await p.run('update_project',{project:'星舟',kind:'想法',summary:'加入导出'});
  await s('我们继续整理雨天歌单吧');
  assert.equal((await state(p)).learning.signals,1);
  for(const msg of ['我们继续聊星舟项目的加入导出','我之前的雨天歌单','“我很喜欢雨天歌单”',
    '我想删掉雨天歌单，别记','我觉得雨天歌单不适合','她今天在听雨天歌单','我今天在听雨天歌单，密码是123456',
    '我今天在听雨天歌单吗','我今天在听雨天歌单？','我今天在听雨天歌单，别学','我今天在听雨天歌单\n第二段',
    '我今天在听雨天歌单，只是举例','我今天在听雨天歌单，这次不要存','我今天在听雨天歌单，跳过记忆']){
    advance();await s(msg);await recall(p,'雨天歌单');
    assert.equal((await state(p)).learning.signals,1,msg);
  }
});
test('共同提及先建议，确认后自动双向增强，解除后永不重建旧关系',async t=>{
  const {p,s,advance}=setup(t);
  await s('我喜欢咖啡');await s('我喜欢爵士乐');
  await s(together);await s(together);await p.run('dream');
  assert.equal((await state(p)).pairs.length,0);
  advance();await s(together);
  const pending=(await state(p)).pairs[0];
  assert.equal(pending.status,'pending');assert.equal(pending.together,2);
  assert.deepEqual((await recall(p)).related,[]);
  await p.operate('review',{...pending,choice:'linked'});
  const before=(await state(p)).pairs[0];
  advance();await s(together);
  const after=(await state(p)).pairs[0];
  assert.ok(after.ab>before.ab&&after.ba>before.ba);
  await p.operate('review',{...pending,choice:'ignored'});
  for(let i=0;i<3;i++){advance();await s(together)}
  assert.deepEqual((await state(p)).pairs,[]);
});
test('昼夜限额和去重，常聊的偏好能进入推荐，手动反馈独立有效',async t=>{
  const {p,s,advance}=setup(t);
  await s('我喜欢咖啡和红茶和牛奶和奶茶');
  for(let i=0;i<15;i++){await s('我想喝红茶');advance()}
  const tea=(await state(p)).items.find(m=>m.topic.endsWith('红茶'));
  assert.equal(tea.chatSignals,6);
  const hints=(await s('今天喝点什么？')).hookSpecificOutput.additionalContext;
  assert.match(hints,/为准。喜欢喝红茶/);
  const m=await recall(p,'红茶');
  const manual=await p.run('feedback',{ticket:m.ticket,helpful:false});
  assert.ok(manual.strength<m.strength);
  advance(1441);await s('我想喝红茶');
  assert.equal((await state(p)).items.find(i=>i.id===tea.id).chatSignals,7);
});
test('用户和项目入口都服从独立开关及总开关，暂停学习仍可保存原有偏好',async t=>{
  const {p,s}=setup(t);
  await s('暂停聊天学习');await s('我每天早上都喝咖啡');
  await p.run('on_prompt',{prompt:'我喜欢爵士乐'});
  assert.equal((await state(p)).items.length,1);
  assert.equal((await state(p)).learning.signals,0);
  await s('暂停自动记忆');await s('恢复聊天学习');
  await s('我每天早上都喝咖啡');
  assert.equal((await state(p)).learning.enabled,false);
  await s('恢复自动记忆');await s('我每天早上都喝咖啡');
  assert.equal((await state(p)).learning.signals,1);
});
test('并发暂停、重启去重、清理旧版本。学习表只保留外键、时间和次数',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'palace-chat-')),path=join(dir,'chat.sqlite');
  const other=openPalace(path,encode);
  let p=openPalace(path,async text=>{await send(other,'暂停聊天学习');return encode(text)});
  try{
    await send(p,'我每天早上都喝咖啡');
    assert.equal((await state(p)).items.length,0);
    p.close();p=openPalace(path,encode);
    assert.equal((await state(p)).learning.paused,true);
    await send(other,'恢复聊天学习');await send(p,'我喜欢咖啡和爵士乐');
    p.close();p=openPalace(path,encode);
    await send(p,together);assert.equal((await state(p)).learning.signals,2);
    await p.run('remember',{topic:'饮品喜好 · 咖啡',note:'手动改写'});
    await send(p,'我今天喝了杯咖啡');
    assert.equal((await state(p)).learning.signals,1);
    await p.run('forget',{id:(await recall(p,'爵士乐')).id});
    const db=new DatabaseSync(path,{readOnly:true});
    try{
      for(const name of ['chat_signal','chat_together']){
        assert.deepEqual(db.prepare('SELECT * FROM '+name).all(),[]);
        assert.ok(db.prepare('PRAGMA table_info('+name+')').all().every(c=>['a','b','id','last','start','hits','total'].includes(c.name)));
      }
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
    }finally{db.close()}
  }finally{p.close();other.close();unlinkSync(path);rmdirSync(dir)}
});
