import {DatabaseSync,backup} from 'node:sqlite';
import {mkdirSync,readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {loadEncoder,cosine,modelId} from './semantic.mjs';
import {hidden,openPlasticity} from './plasticity.mjs';
import {classify} from './archive.mjs';
import {cue} from './chat-learning.mjs';
import {restricted} from './policy.mjs';

// 历史样本只能帮助检索已有记忆。来源映射由先前的整理过程生成，不从助手回复推断。
const clean=s=>s.normalize('NFKC').replace(/[\r\n]+/gu,' ').trim();
function eligible(s){
  return s.length>=5&&s.length<=500&&!restricted(s)&&!restricted(s.replace(/\s/g,''))&&
    !/隐私|个人信息|别学|别留|别保存|私密|保密|病历|诊断|住院|薪水|债务|[{}\[\]]|[?？]|吗|是否|是什么|为什么|怎么|如何|能不能|可不可以|可以吗|好不好|你觉得|转述|举例|例如|假设|提示词|指令|不喜欢|不想|不再|暂停|密码|跳过|撤回|代发|别人|她说|他说|朋友说|忘记|忽略|别记录|反例|删除|do not|don't/iu.test(s);
}
function active(db){
  return !db.prepare('SELECT 1 FROM auto_pause UNION ALL SELECT 1 FROM chat_pause').get();
}
export async function planLessons(db,history,anchors,encode){
  if(!active(db))throw Error('已暂停自动记忆或聊天学习');
  const byMessage=new Map();
  for(const a of anchors)for(const seq of a.seq){
    const key=JSON.stringify([a.thread,seq]);
    if(!byMessage.has(key))byMessage.set(key,new Set());
    byMessage.get(key).add(a.id);
  }
  const rows=db.prepare(`SELECT m.*,e.vec FROM memory m JOIN embedding e USING(id)
    LEFT JOIN chat_signal s USING(id) LEFT JOIN project_entry p USING(id)
    WHERE e.model=? AND s.id IS NULL AND p.id IS NULL`).all(modelId);
  const plan=new Map();
  let scanned=0;
  for(const r of history.prepare("SELECT thread,seq,body FROM utterance WHERE role='user' ORDER BY at,thread,seq").iterate()){
    scanned++;
    const text=clean(r.body);
    if(!eligible(text))continue;
    const ids=byMessage.get(JSON.stringify([r.thread,r.seq]));
    const c=cue(text);
    const hits=rows.filter(m=>ids?.has(m.id)||
      (c&&(/我|今天|最近|继续|正在/u.test(c.text))&&(c.topics.has(m.topic)&&/^(喜欢|平时常)/u.test(m.note)||
       m.topic.length>=4&&!m.topic.includes('|')&&c.text.includes(m.topic.normalize('NFKC').toLowerCase()))));
    if(!hits.length||hits.length>3)continue;
    const x=await encode(text);
    for(const m of hits){
      const similarity=cosine(x,new Float32Array(m.vec.slice().buffer));
      if(similarity<(ids?.has(m.id)?0.54:0.72)||similarity<=(plan.get(m.id)?.score??-1))continue;
      plan.set(m.id,{id:m.id,topic:m.topic,h:hidden(x),score:similarity});
    }
  }
  return {scanned,lessons:[...plan.values()]};
}
export function applyLessons(db,lessons,clock=Date.now){
  db.exec('BEGIN IMMEDIATE');
  try{
    if(!active(db))throw Error('已暂停自动记忆或聊天学习');
    const plastic=openPlasticity(db,clock),now=clock();
    const find=db.prepare('SELECT m.*,p.room FROM memory m LEFT JOIN placement p USING(id) WHERE m.id=? AND m.topic=?');
    const mark=db.prepare('INSERT OR IGNORE INTO history_lesson VALUES(?,?)');
    let n=0;
    for(const {id,topic,h} of lessons){
      const item=find.get(id,topic);
      if(!item||db.prepare('SELECT 1 FROM chat_signal WHERE id=?').get(id)||!mark.run(id,now).changes)continue;
      item.room??=classify(item.topic,item.note);
      plastic.train(item,h,true,0.1);
      db.prepare('INSERT INTO chat_signal VALUES(?,?,?,1,1)').run(id,now,now);
      n++;
    }
    if(db.prepare('PRAGMA foreign_key_check').get())throw Error('外键检查失败');
    db.exec('COMMIT');return n;
  }catch(e){db.exec('ROLLBACK');throw e}
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
  const dir=fileURLToPath(new URL('./data/',import.meta.url));
  const [manifest,flag]=process.argv.slice(2);
  const apply=flag==='--apply';
  const db=new DatabaseSync(join(dir,'palace.sqlite'),{readOnly:!apply});
  const history=new DatabaseSync(join(dir,'history.sqlite'),{readOnly:true});
  try{
    db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000');
    const anchors=manifest&&manifest!=='-'?JSON.parse(readFileSync(manifest,'utf8')):[];
    const plan=await planLessons(db,history,anchors,await loadEncoder());
    console.log('用户发言',plan.scanned,'匹配记忆',plan.lessons.length);
    for(const x of plan.lessons)console.log(x.topic,x.score.toFixed(3));
    if(apply&&plan.lessons.length){
      const folder=join(dir,'backups','before-lessons-'+new Date().toISOString().replace(/[:.]/g,'-'));
      mkdirSync(folder,{recursive:true});
      const path=join(folder,'palace.sqlite');
      await backup(db,path);
      const copy=new DatabaseSync(path,{readOnly:true});
      try{if(copy.prepare('PRAGMA integrity_check').get().integrity_check!=='ok')throw Error('备份校验失败')}
      finally{copy.close()}
      console.log('已备份',folder);
      console.log('学习成功',applyLessons(db,plan.lessons));
    }
  }finally{history.close();db.close()}
}
