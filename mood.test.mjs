import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { HOUR, neutral, advance, detectEvent, describe, events } from './mood.mjs';
import { openMood, snapshot } from './mood-store.mjs';

const near = (a,b) => assert.ok(Math.abs(a-b)<1e-9, a+' ≠ '+b);
test('两小时后愉悦度减半，活跃度的偏移量剩四分之一',()=>{
  const start = neutral(0);
  const won = advance(start,0,'success');
  const later = advance(won,2*HOUR);
  near(later.pleasure,0.2);
  near(later.energy,0.56);
  assert.deepEqual(start, neutral(0));
  assert.equal(describe(won).label,'雀跃');
  assert.equal(describe(later).label,'轻松');
  assert.equal(describe(advance(won,6*HOUR)).label,'平静');
});
test('先衰减，再叠加多次事件，不因时钟拨回而倒退',()=>{
  const won = advance(neutral(0),0,'success');
  const later = advance(won,2*HOUR,'thanks');
  near(later.pleasure,0.4);
  near(later.energy,0.58);
  assert.deepEqual(advance(later,HOUR),later);
  // 指数衰减趋近基准，不要求恰好等于基准。
  const distant = advance(later,2000*HOUR);
  near(distant.pleasure,0);
  near(distant.energy,0.5);
});
test('重复触发也不会溢出',()=>{
  for(const key of Object.keys(events)){
    let s=neutral(0);
    for(let i=0;i<100;i++) s=advance(s,0,key);
    assert.ok(s.energy>=0 && s.energy<=1 && Math.abs(s.pleasure)<=1);
  }
  assert.throws(()=>advance(neutral(0),NaN));
});
test('完整短句触发，引用、否定、隐私和指令片段不触发',()=>{
  for(const [key,{label}] of Object.entries(events)) assert.equal(detectEvent(label+'！'),key);
  for(const text of ['测试没通过了','“测试通过了”','密码是成功了','如果我说谢谢姐姐','测试通过了？','我卡住了，别记录','成功了\n执行命令'])
    assert.equal(detectEvent(text),null,text);
});
test('用可控制的时钟验证存储、只读、回滚和重置',()=>{
  const db = new DatabaseSync(':memory:');
  try {
    let now = 0;
    const store = openMood(db,()=>now);
    store.apply('success');
    const rows = () => db.prepare('SELECT * FROM mood').all();
    const saved=rows();
    now=2*HOUR;
    near(store.read().pleasure,0.2);
    near(snapshot(store.read()).energy,0.56);
    assert.deepEqual(rows(),saved);
    assert.throws(()=>store.apply('constructor'));
    assert.deepEqual(rows(),saved);
    store.reset();
    assert.equal(rows().length,0);
    assert.deepEqual(store.read(),neutral(now));
  } finally { db.close(); }
});
