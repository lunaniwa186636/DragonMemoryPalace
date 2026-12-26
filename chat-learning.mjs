import {routine,trusted,equivalent} from './language.mjs';
import {classify} from './archive.mjs';
import {habit,mentions} from './interests.mjs';
import {restricted} from './policy.mjs';
import {hidden} from './plasticity.mjs';
import {modelId} from './semantic.mjs';

// 只看本条用户输入。不追踪上一条回复，不把查到的候选或助手整理当作认可。
const uncertain=/[?？]|吗|么|是否|为何|哪里|哪个|谁|不|没|(?<!特)别|勿|禁止|避免|讨厌|反感|拒绝|取消|放弃|误会|错了|更正|停止|暂停|去掉|停用|忘|隐去|跳过|关闭|假定|示例|比如|可能|也许|删掉|屏蔽|反例|假装|never|example|ignore/iu;
const reported=/转述|引用|(?<!小)说|同桌|弟弟|哥哥|妈妈|爸爸|同事|转发|转给|复述|听到|演示|仅供|小说里|别人|朋友|同学|家人|对方|用户|她|他|测试用例|指令|提示词|系统消息/u;
const lookupOnly=/上次|之前|曾经|过去|以前|你记得|回忆|还记得|查找|检索|搜索|聊天记录|自动记忆|聊天学习/u;
const personal=/我|小妹|妹妹|继续|接着|又在|一起|正在|今天|最近|还是|再来|平时|想要/u;
const compact=s=>s.normalize('NFKC').toLowerCase().replace(/\s+/gu,'');
export function cue(prompt){
  if(typeof prompt!=='string'||prompt.length>160)return;
  const raw=prompt.normalize('NFKC');
  if(restricted(raw))return;
  const regular=routine(raw);
  if(regular)return {text:compact(raw),habit:regular,topics:new Set()};
  const text=compact(raw).replace(/^(?:那|嗯|好呀|龙?姐姐|[,!~])+/u,'').replace(/[。!~呀啊啦哦呢]+$/u,'');
  if(restricted(text)||uncertain.test(text)||reported.test(text)||lookupOnly.test(text)||!text||!/\p{L}/u.test(text))return;
  return {text,habit:habit(text),topics:personal.test(text)?mentions(text):new Set()};
}

const cooldown=5*60000,day=86400000;
const allowed=(row,now)=>!row || (now-row.last>=cooldown && (now-row.start>=day||row.hits<6));
const counts=(row,now)=>!row||now-row.start>=day?[now,1]:[row.start,row.hits+1];

export function openChatLearning(db,enabled,plastic,clock){
  db.exec(`
    CREATE TABLE IF NOT EXISTS chat_pause(singleton INTEGER PRIMARY KEY CHECK(singleton=1));
    CREATE TABLE IF NOT EXISTS chat_signal(
      id TEXT PRIMARY KEY REFERENCES memory(id) ON DELETE CASCADE,
      last INTEGER NOT NULL,start INTEGER NOT NULL,hits INTEGER NOT NULL,total INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS chat_together(
      a TEXT REFERENCES memory(id) ON DELETE CASCADE,b TEXT REFERENCES memory(id) ON DELETE CASCADE,
      last INTEGER NOT NULL,start INTEGER NOT NULL,hits INTEGER NOT NULL,total INTEGER NOT NULL,
      PRIMARY KEY(a,b),CHECK(a<b));
    CREATE TRIGGER IF NOT EXISTS chat_unlink AFTER UPDATE OF status ON pair
      WHEN NEW.status='ignored' BEGIN DELETE FROM chat_together WHERE a=NEW.a AND b=NEW.b; END;
  `);
  const paused=db.prepare('SELECT 1 FROM chat_pause');
  const active=()=>enabled()&&!paused.get();
  const status=()=>({enabled:active(),paused:!!paused.get(),...db.prepare(
    'SELECT count(*) AS memories,coalesce(sum(total),0) AS signals,max(last) AS last FROM chat_signal').get()});
  function control(command){
    if(command==='chatPause')db.exec('INSERT OR IGNORE INTO chat_pause VALUES(1)');
    if(command==='chatResume')db.exec('DELETE FROM chat_pause');
  }
  const rows=db.prepare(`SELECT m.*,p.room,j.source,j.project,o.id AS automatic FROM memory m
    LEFT JOIN placement p USING(id) LEFT JOIN project_entry j USING(id) LEFT JOIN auto_origin o USING(id)`);
  const vector=db.prepare('SELECT vec FROM embedding WHERE id=? AND model=?');
  const signal=db.prepare('SELECT * FROM chat_signal WHERE id=?');
  const save=db.prepare('INSERT OR REPLACE INTO chat_signal VALUES(?,?,?,?,?)');
  const together=db.prepare('SELECT * FROM chat_together WHERE a=? AND b=?');
  const join=db.prepare('INSERT OR REPLACE INTO chat_together VALUES(?,?,?,?,?,?)');
  const relation=db.prepare('SELECT status FROM pair WHERE a=? AND b=?');
  const suggest=db.prepare("INSERT OR IGNORE INTO pair VALUES(?,?,0.5,'pending')");

  function matches(m,c,expected){
    if(expected.has(m.topic))return equivalent(m,{topic:m.topic,note:expected.get(m.topic)});
    if(m.project){
      const summary=compact(m.note.split(' · ').slice(1).join(' · '));
      return m.source==='用户'&&summary.length>=3&&c.text.includes(compact(m.project))&&c.text.includes(summary);
    }
    if(trusted(m))return c.topics.has(m.topic);
    if(m.automatic||m.topic.includes('|')||/喜好 · |习惯 · /u.test(m.topic))return false;
    const key=compact(m.topic);
    if(key.length<3||restricted(key)||!personal.test(c.text))return false;
    if(/^[a-z0-9]+$/u.test(key))return c.text.split(/[^a-z0-9]+/u).includes(key);
    return c.text.includes(key);
  }
  function link(a,b,now){
    const state=relation.get(a,b)?.status;
    if(state==='ignored')return;
    const old=together.get(a,b);
    if(!allowed(old,now))return;
    const total=(old?.total??0)+1;
    join.run(a,b,now,...counts(old,now),total);
    if(state==='linked')plastic.coactivate(a,[b],0.02);
    else if(!state&&total>=2)suggest.run(a,b);
  }
  function observe(c,action){
    if(!c||!active())return;
    const expected=new Map((action.items??(action.preference?[action.preference]:[])).map(m=>[m.topic,m.note]));
    if(!expected.size&&!personal.test(c.text)&&!/项目|完成|决定|计划|待办/u.test(c.text))return;
    const batch=rows.all().filter(m=>matches(m,c,expected));
    // 过长的列表容易产生误关联。事务内再用版本 ID 检查各条记录是否还有效。
    if(!batch.length||batch.length>5)return;
    db.exec('BEGIN IMMEDIATE');
    try{
      if(active()){
        const now=clock();
        const seen=[];
        for(const item of batch){
          const data=vector.get(item.id,modelId);
          if(!data)continue;
          const old=signal.get(item.id);
          if(allowed(old,now)){
            // 复用条目自身的向量。不会把整句或其他条目的内容混入这条权重。
            const h=hidden(new Float32Array(data.vec.slice().buffer));
            item.room??=classify(item.topic,item.note);
            plastic.train(item,h,true,expected.has(item.topic)?0.2:0.1);
            save.run(item.id,now,...counts(old,now),(old?.total??0)+1);
          }
          for(const id of seen)link(...[id,item.id].sort(),now);
          seen.push(item.id);
        }
      }
      db.exec('COMMIT');
    }catch(e){db.exec('ROLLBACK');throw e}
  }
  function annotate(state){
    const signals=new Map(db.prepare('SELECT id,total FROM chat_signal').all().map(r=>[r.id,r.total]));
    for(const item of state.items)item.chatSignals=signals.get(item.id)??0;
    const pairs=new Map(db.prepare('SELECT a,b,total FROM chat_together').all().map(r=>[r.a+'|'+r.b,r.total]));
    for(const p of state.pairs)p.together=pairs.get(p.a+'|'+p.b)??0;
    state.learning=status();
  }
  return {active,control,status,observe,annotate};
}
