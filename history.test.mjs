import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,unlinkSync,rmdirSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {importHistory,openHistory} from './history.mjs';
import {openPalace} from './palace.mjs';
const batches=[{source:'codex',threads:[{id:'a',title:'星空',createdAt:1,updatedAt:99,messages:[
 {id:'1',at:2,role:'user',body:'我喜欢听爵士乐'},
 {id:'2',at:3,role:'assistant',body:'XYZ 这里有 API_KEY=exampleOnlyTestValue 和 <b>HTML</b>。'}
]}]},{source:'chatgpt',threads:[{id:'b',title:'模型',createdAt:5,updatedAt:6,messages:[
 {id:'1',at:5,role:'user',body:'关于ABC 和 "OR"、星星、１００％。'}
]}]}];
function setup(t){
 const dir=mkdtempSync(join(tmpdir(),'palace-history-')),file=join(dir,'history.sqlite');
 t.after(()=>{unlinkSync(file);rmdirSync(dir)});
 importHistory(file,batches);
 return file;
}
test('导入可重跑，拒绝缺失、未知角色与重复消息并回滚',t=>{
 const file=setup(t);
 importHistory(file,batches);
 for(const change of [a=>a.pop(),a=>a.push(a[0]),a=>a[0].role='system']){
   const copy=structuredClone(batches);
   change(copy[0].threads[0].messages);
   assert.throws(()=>importHistory(file,copy));
 }
 const h=openHistory(file);
 try{
  assert.equal(h.stats().reduce((n,r)=>n+r.messages,0),3);
  assert.deepEqual(h.read('a').map(m=>m.role),['user','assistant']);
  assert.doesNotMatch(h.read('a')[1].body,/exampleOnlyTestValue/);
  for(const q of ['爵','爵士','爵士乐','100%','abc','"OR"','星星'])assert.equal(h.hits(q).length,1,q);
  assert.equal(h.browse({query:'星空'}).threads[0].n,2);
  assert.equal(h.browse({query:'星星',source:'codex'}).threads.length,0);
  assert.equal(h.browse({query:'XYZ'}).threads[0].match.seq,1);
 }finally{h.close()}
});
test('历史与个人偏好隔离，钩子不注入原文，模拟库不连接旧对话',async t=>{
 const file=setup(t);
 const p=openPalace(':memory:',null,openHistory(file));
 const isolated=openPalace(':memory:',null);
 try{
  assert.deepEqual((await p.operate('state')).items,[]);
  const hint=await p.run('on_prompt',{prompt:'之前聊过什么'});
  assert.match(JSON.stringify(hint),/search_history/);
  assert.doesNotMatch(JSON.stringify(hint),/XYZ|爵士乐/);
  assert.equal((await p.run('search_history',{query:'爵士'})).matches[0].role,'user');
  assert.equal((await p.run('search_history',{query:'爵士'})).matches[0].context,undefined);
  const around=(await p.run('search_history',{query:'爵士',context:true})).matches[0].context;
  assert.deepEqual(around.map(x=>[x.role,x.seq]),[['assistant',1]]);
  assert.doesNotMatch(JSON.stringify(around),/exampleOnlyTestValue|关于ABC/);
  await assert.rejects(p.run('search_history',{query:'爵士',context:'yes'}),/context/);
  assert.equal((await isolated.run('search_history',{query:'XYZ'})).available,false);
  assert.equal((await isolated.operate('history')).threads.length,0);
 }finally{isolated.close();p.close()}
});
