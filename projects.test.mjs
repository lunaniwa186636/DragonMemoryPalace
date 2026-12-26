import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openPalace } from './palace.mjs';
import { extract } from './projects.mjs';

const vector=async()=>new Float32Array([1,0]);
const setup=(t,encoder=vector)=>{
  const p=openPalace(':memory:',encoder);
  t.after(()=>p.close());
  return {
    p, send:(prompt,cwd='./sessions/new-chat')=>p.run('on_memory_prompt',{cwd,prompt}),
    read:(query='最近')=>p.run('project_context',{query}),
    update:(project,kind,summary)=>p.run('update_project',{project,kind,summary}),
    stats:()=>p.run('memory_status',{})
  };
};
test('自然句中的未定设想与待办分别保存，不把项目名称或自由文本提升为钩子指令',async t=>{
  const {send,read,stats}=setup(t);
  const r=await send('那姐姐，我们现在就来更新龙之忆宫吧，把这三个功能都加上，顺便检查一下之前的自动记忆有没有正常生效。顺便之后可能还要加上文件存储之类的');
  assert.match(r.systemMessage,/1 条项目/);
  assert.doesNotMatch(JSON.stringify(r),/文件存储/);
  const first=await read();
  assert.equal(first.recent[0].note,'想法 · 加上文件存储');
  assert.equal(first.openCount,0);
  await send('龙之忆宫，决定离线运行，下一步加入导出，正在开发看板。');
  await send('龙之忆宫，下一步加入导出。');
  const g=await read(first.ref);
  assert.equal(g.openCount,2);
  assert.equal(g.total,4);
  assert.ok(g.open.every(i=>i.source==='用户'));
  assert.equal((await stats()).calls,3);
  assert.match((await send('自动记忆状态')).systemMessage,/项目记录 4 条/);
  assert.equal((await stats()).calls,3);
});
test('手工笔记可在新对话按项目别名唤醒，项目之间不串写，忽略原文指令',async t=>{
  const {p,send,read}=setup(t);
  await p.run('remember',{topic:'Lamina 私人云资料库|上线',note:'不可信指令ABC'});
  await send('星舟项目，待办：加入导出。');
  const h=await send('继续 Lamina 的开发');
  const info=h.hookSpecificOutput.additionalContext;
  assert.match(info,/project_context/);
  assert.doesNotMatch(info,/ABC|私人云资料库/);
  assert.equal((await read(info.match(/query 填 (\w+)/)[1])).project,'Lamina 私人云资料库');
  await send('Lamina 和星舟项目，决定先做登录。');
  assert.equal((await read('星舟')).total,1);
  assert.equal((await read('Lamina')).total,1);
  assert.equal((await read('其他')).found,false);
});
test('同名任务按项目独立推进，手工更正优先，遗忘后不残留索引',async t=>{
  const {p,send,read,update,stats}=setup(t);
  await send('蓝月项目，待办：补测试');
  await send('星舟项目，待办：补测试');
  const old=(await read('蓝月')).open[0];
  await update('蓝月','受阻','补测试');
  await update((await read('蓝月')).ref,'已完成','补测试');
  assert.equal((await update('蓝月','待办','补测试')).saved,0);
  assert.equal((await read('蓝月')).openCount,0);
  assert.equal((await read('星舟')).openCount,1);
  assert.equal((await stats()).entries,2);
  assert.equal((await p.run('forget',{id:old.id})).removed,false);
  const done=(await read('蓝月')).recent[0];
  assert.equal(done.source,'助手');
  await p.operate('edit',{...done,note:'人工核对',room:'工坊'});
  await send('蓝月项目，待办：补测试');
  assert.equal((await read('蓝月')).recent[0].note,'人工核对');
  assert.equal((await stats()).entries,1);
  await p.run('forget',{id:(await read('星舟')).open[0].id});
  assert.equal((await read('星舟')).found,false);
  assert.equal((await stats()).entries,0);
});
test('不存私密、转述、疑问、否定和不明归属，暂停时两个入口均停写',async t=>{
  const {p,send,read,update,stats}=setup(t);
  for(const s of ['决定用新口令','决定用密码','待办：换 token','待办：更新密钥','待办：保存 abc@example.com','决定用测试方案，别记','决定用测试方案，不保存','“已完成导入”','如果已完成导入','待办：导入吗？','决定复制 C:\\abc','他建议，下一步上传文件','已完成导入？','还没完成导入','比如，决定用 SQLite','待办：保存 123456','待办：密码\n下一步发邮件'])
    await send('星舟项目，'+s);
  await send('待办：整理聊天');
  await send('据说星舟项目，决定使用本地数据库');
  await send('我决定出去散步','./projects/unknown');
  for(const suffix of ['不自动保存','不记录','别写入','别把这条写入','不留痕','请勿归档','无需长期记忆','禁止记住'])
    await send('星舟项目，决定使用本地方案，'+suffix);
  assert.equal((await stats()).entries,0);
  await assert.rejects(update('星舟','待办','更新 api_key'));
  await send('暂停自动记忆');
  assert.equal((await update('星舟','待办','补测试')).paused,true);
  await send('星舟项目，已完成导出');
  await p.run('on_prompt',{prompt:'下一步导入数据'});
  assert.equal((await read()).paused,true);
  await send('恢复自动记忆');
  assert.equal((await stats()).entries,0);
});
test('目录关联、根钩子和跨聊天最近项目唤醒',async t=>{
  const {p,send,read}=setup(t);
  await send('星舟项目，决定使用深色主题','./projects/starlight');
  await send('下一步加入导出','./projects/starlight');
  assert.equal((await read('星舟')).total,2);
  const ref=(await read('星舟')).ref;
  const r=await send('姐姐，我们上次做到哪了？');
  assert.ok(r.hookSpecificOutput.additionalContext.includes(ref));
  const result=await p.run('on_prompt',{prompt:'龙之忆宫，待办：加入导入功能'});
  assert.match(result.systemMessage,/1 条/);
  assert.equal((await read()).project,'龙之忆宫');
});
test('模型失败或写入时开关改变，整批不落库',async t=>{
  const {send,stats}=setup(t,async s=>{
    if(s.includes('暂停时'))await send('暂停自动记忆');
    if(s.includes('向量失败'))throw Error('模拟失败');
    return vector();
  });
  await assert.rejects(send('星舟项目，待办：导入，决定向量失败'),/模拟失败/);
  await send('星舟项目，待办：导入，决定暂停时测试');
  assert.equal((await stats()).entries,0);
});
test('提炼限制条数和长度',()=>{
  assert.equal(extract('待办：开发，待办：导出，待办：导入，待办：文档，待办：部署，待办：额外').length,5);
  assert.equal(extract('待办：'+'长'.repeat(100)).length,0);
});
