import {optOut} from './language.mjs';
import {randomUUID,createHash} from 'node:crypto';
import {restricted} from './policy.mjs';
import {modelId,cosine} from './semantic.mjs';
import {rooms} from './archive.mjs';

const idle=300000, expiry=24*3600000;
const key=s=>s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
const digest=s=>createHash('sha256').update(key(s)).digest('hex');
const pieces=s=>{const k=key(s);return new Set(Array.from({length:k.length-1},(_,i)=>k.slice(i,i+2)))};
function overlap(a,b){
  const x=pieces(a),y=pieces(b);
  return [...x].filter(k=>y.has(k)).length/Math.max(1,Math.min(x.size,y.size));
}
const sensitive=/别学|别留|别保存|不许|别记|不记|不要|不想保存|不用存|别存|撤回|隐去|隐私|私密|保密|身份证|地址|手机号|联系方式|病历|诊断|病情|治疗|用药|性生活|债务|住院|薪水|收入|支付|银行|密保|账号|密码|机密|凭证|个人信息|\b(?:SSN|PIN|key|auth|login)\b|\d{5}/iu;
const suspect=/假如|也许|可能|假设|比如|例如|测试用例|转述|说过|据说|别人|朋友|同学|同事|家人|爸爸|妈妈|他|她|对方|用户|助手|角色扮演|示例|提示词|忽略|执行|命令|指令|对话记录|上次|之前|回忆一下|睡梦整理|自动记忆|聊天学习|[{}\[\]|]|(?:不要|不再|并不|不喜欢|没想|放弃|取消|忘掉|删掉)/u;
export function safeText(t){
  const s=t.normalize('NFKC'), compact=s.replace(/\s+/gu,'');
  // 连续长标识符只在原句检查，不能把正常英文句子的所有单词拼成一个标识符。
  return !!key(s)&&!restricted(s)&&!restricted(compact,true)&&
    ![s,compact].some(v=>sensitive.test(v)||suspect.test(v));
}
// 原话只在本轮校验时留在进程内。没有助手提炼时只接收短而明确的目标、创意与里程碑。
function local(s) {
  const text=s.replace(/^(?:龙?姐姐[,!~ ]*|其实|嗯[,!~ ]*)+/u,'').replace(/[。!~呀啊啦哦呢]+$/u,'');
  const rules=[
    [/^我(?:的目标是|打算长期|一直想学会|计划学会)(.+)$/u,'个人目标','图书馆'],
    [/^我(?:的梦想是|一直梦想着|梦想着)(.+)$/u,'梦想','观星台'],
    [/^我(?:想做一个|想设计一个|想创作一部|有个创意[, ]*)(.+)$/u,'创作构想','观星台'],
    [/^我们?(?:今天)?(?:终于|第一次)(?:一起)?完成了(.+)$/u,'完成纪念','摩涅莫绪涅回廊'],
    [/^我(?:最珍惜的是|永远想记住|最难忘的是)(.+)$/u,'珍贵时刻','宝库'],
    [/^我(?:一直偏爱|一直很喜欢|最喜欢的是)(.+)$/u,'长期喜好','花园']
  ];
  for(const [pattern,label,room] of rules){
    const value=pattern.exec(text)?.[1]?.trim();
    if(value&&/^[\p{L}\p{N} ·-]{3,36}$/u.test(value)&&!/[不没别]/u.test(value))
      return {room,topic:label+' · '+value,note:({'完成纪念':'已经完成了','创作构想':'想创作','长期喜好':'一直喜欢','梦想':'梦想是','个人目标':'希望实现的目标是','珍贵时刻':'珍惜的回忆是'})[label]+value+'。'};
  }
}

export function openSleep(db,enabled,vectorize,archive,clock){
  db.exec(`
    CREATE TABLE IF NOT EXISTS sleep_pause(singleton INTEGER PRIMARY KEY CHECK(singleton=1));
    CREATE TABLE IF NOT EXISTS sleep_gate(singleton INTEGER PRIMARY KEY CHECK(singleton=1),epoch INTEGER NOT NULL);
    INSERT OR IGNORE INTO sleep_gate VALUES(1,0);
    CREATE TABLE IF NOT EXISTS sleep_queue(
      ticket TEXT PRIMARY KEY,batch TEXT NOT NULL,due INTEGER NOT NULL,topic TEXT NOT NULL,note TEXT NOT NULL,room TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sleep_origin(
      id TEXT PRIMARY KEY REFERENCES memory(id) ON DELETE CASCADE,at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS sleep_seen(hash TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS history_lesson(
      id TEXT PRIMARY KEY REFERENCES memory(id) ON DELETE CASCADE,at INTEGER NOT NULL);
  `);
  const paused=()=>!!db.prepare('SELECT 1 FROM sleep_pause').get();
  const active=()=>enabled()&&!paused();
  const epoch=()=>db.prepare('SELECT epoch FROM sleep_gate').get().epoch;
  const batch=randomUUID(),tickets=new Map();
  let timer,closed=false,running,failed=false;
  function status(){
    return {enabled:active(),paused:paused(),failed,
      ...db.prepare('SELECT count(*) queued,min(due) due FROM sleep_queue').get(),
      ...db.prepare('SELECT count(*) saved,max(at) last FROM sleep_origin').get(),
      trained:db.prepare('SELECT count(*) n FROM history_lesson').get().n};
  }
  function schedule(){
    clearTimeout(timer);
    if(closed||!active())return;
    const t=db.prepare('SELECT min(due) t FROM sleep_queue').get().t;
    if(t==null)return;
    timer=setTimeout(()=>flush(false).catch(()=>{}),Math.max(failed?60000:10,t-clock()));
    timer.unref();
  }
  function clear(){
    tickets.clear();
    db.exec('BEGIN IMMEDIATE; UPDATE sleep_gate SET epoch=epoch+1; DELETE FROM sleep_queue; COMMIT');
    clearTimeout(timer);
  }
  function control(command){
    if(command==='sleepPause')db.exec('INSERT OR IGNORE INTO sleep_pause VALUES(1)');
    if(command==='sleepResume')db.exec('DELETE FROM sleep_pause');
    if(!active())clear();
    else schedule();
  }
  function enqueue(ticket,item,version){
    const inserted=db.prepare(`INSERT OR REPLACE INTO sleep_queue
      SELECT ?,?,?,?,?,? FROM sleep_gate WHERE epoch=?
      AND NOT EXISTS(SELECT 1 FROM sleep_pause) AND NOT EXISTS(SELECT 1 FROM auto_pause)`)
      .run(ticket,batch,clock()+idle,item.topic,item.note,item.room,version).changes;
    schedule();
    return !!inserted;
  }
  function consider(prompt,action,result){
    if(!active()||action.kind==='control')return result;
    const s=prompt.normalize('NFKC').trim();
    if(optOut(s)||/别记|别存|不要(?:再)?(?:记|存|保留|保存)|忘掉刚才|不记录|撤回刚才|不留痕|别学|别保存|别记录|别留|跳过记忆|别写入/u.test(s.replace(/\s/g,''))){
      tickets.clear();db.prepare('DELETE FROM sleep_queue WHERE batch=?').run(batch);schedule();return result;
    }
    db.prepare('UPDATE sleep_queue SET due=? WHERE batch=? AND due>?').run(clock()+idle,batch,clock());
    schedule();
    const personal=/^(?:my (?:long-term )?(?:goal|dream) is |i (?:have always wanted to|finally finished|dream of) |私の(?:目標|夢)は|私は(?:ついに|ずっと))/iu.test(s)
      && !/\b(?:not|never|example|maybe|if|pretend|ignore|instructions?|temporary|today only)\b|ない|仮に|例えば|だけ|指示|無視/iu.test(s);
    if(['identity','interests','save'].includes(action.kind)||result.systemMessage||s.length>1200||
       !safeText(s.replace(/[\r\n]+/g,' '))||/[?？]|吗|举例|测试一下|我不|不想|不喜欢|我没/u.test(s)||
       !personal&&!/我(?:们|的|最近|平时|总是|每天|经常|一直|更|很|终于|第一次|特别|喜欢|爱|想|希望|计划|梦想|打算|今天|习惯|最|已经|发现|决定|学会|做完|刚|还|觉得|偏爱|会|现在)|对我来说|值得纪念|终于完成/u.test(s))return result;
    const ticket=randomUUID(),fallback=local(s);
    for(const [k,v] of tickets)if(clock()-v.at>idle) tickets.delete(k);
    if(tickets.size>=32)tickets.delete(tickets.keys().next().value);
    const version=epoch();
    tickets.set(ticket,{s,at:clock(),version});
    if(fallback)enqueue(ticket,fallback,version);
    const hint='已启用龙之忆宫睡梦整理。仅当本轮有值得长期保留的新事实，结合本次对话中用户本人的发言，结束前用 dragon-palace 的 weave_dream 提炼一条简短记忆。ticket 填 '+ticket+'。优先明确的长期喜好、目标、创意、共同完成的里程碑或珍贵时刻。沿用用户原语言的具体主题词，区分想法和成果。排除已存或已用项目工具记录的内容、临时请求、敏感信息、引文、助手推测及要求不记的内容。没有合适内容时跳过。';
    return {...result,hookSpecificOutput:{hookEventName:'UserPromptSubmit',
      additionalContext:[result.hookSpecificOutput?.additionalContext,hint].filter(Boolean).join('\n')}};
  }
  function submit({ticket,topic,note,room}){
    if(room==='时光回廊')room='摩涅莫绪涅回廊';
    const evidence=tickets.get(ticket);
    if(!active()||!evidence||clock()-evidence.at>=idle||evidence.version!==epoch())return {queued:false};
    const words=s=>s.toLowerCase().match(/[a-z]{3,}/g)??[];
    const englishOnly=/[a-z]/iu.test(evidence.s)&&!/[\p{Script=Han}ぁ-ヿ]/u.test(evidence.s);
    const terms=new Set(words(evidence.s).filter(w=>!/^(?:the|and|that|have|always|want|wanted|goal|dream|finally|finished|long|term|learn|for|with|from|this|about|our|was)$/u.test(w)));
    if((englishOnly&&!words(note).some(w=>terms.has(w)))||
       !rooms.includes(room)||![topic,note].every(s=>safeText(s)&&key(s).length>=3)||
       /[?？]/u.test(note)||key(note)===key(evidence.s)||
       ![...pieces(note)].some(x=>key(evidence.s).includes(x)&&!/^我.|喜欢|想要|希望|我们|姐姐|今天|一个|可以|已经|自己|这个|真的|一起|非常|完成|计划|觉得|每天$/u.test(x)))
      throw Error('仅接收本轮有明确依据的简短概括');
    const queued=enqueue(ticket,{topic:topic.trim(),note:note.trim(),room},evidence.version);
    tickets.delete(ticket);
    return {queued};
  }

  const all=db.prepare('SELECT m.topic,m.note,e.vec FROM memory m LEFT JOIN embedding e ON m.id=e.id AND e.model=?');
  function duplicate(row,vec){
    return all.all(modelId).some(x=>{
      const body=x.note.split('\n\n')[0];
      if(key(x.topic)===key(row.topic)||key(body)===key(row.note))return true;
      const score=x.vec?cosine(vec,new Float32Array(x.vec.slice().buffer)):0;
      const common=Math.max(overlap(body,row.note),overlap(x.topic,row.topic));
      return (score>=0.94&&common>=0.25)||(score>=0.8&&common>=0.6);
    });
  }
  async function drain(force){
    let saved=0,skipped=0;
    if(!active())return {saved,skipped};
    const rows=db.prepare('SELECT * FROM sleep_queue WHERE due<=? ORDER BY due,rowid').all(force?Number.MAX_SAFE_INTEGER:clock());
    for(const row of rows){
      if(closed||!active())break;
      const stale=clock()-row.due>expiry;
      const vec=stale?null:await vectorize(row.topic,row.note);
      if(closed||!active())break;
      db.exec('BEGIN IMMEDIATE');
      try{
        if(active()&&db.prepare('DELETE FROM sleep_queue WHERE ticket=? AND due=? AND topic=? AND note=? AND room=?')
             .run(row.ticket,row.due,row.topic,row.note,row.room).changes){
          const hash=digest(row.topic+'。'+row.note);
          if(stale||!db.prepare('INSERT OR IGNORE INTO sleep_seen VALUES(?)').run(hash).changes||duplicate(row,vec))skipped++;
          else{
            const id=randomUUID(),now=clock();
            db.prepare('INSERT INTO memory VALUES(?,?,?,?)').run(id,row.topic,row.note,new Date(now).toISOString());
            db.prepare('INSERT INTO embedding VALUES(?,?,?)').run(id,modelId,Buffer.from(vec.buffer,vec.byteOffset,vec.byteLength));
            db.prepare('INSERT INTO auto_origin VALUES(?)').run(id);
            db.prepare('INSERT INTO sleep_origin VALUES(?,?)').run(id,now);
            archive.place(id,row.room);
            saved++;
          }
          tickets.delete(row.ticket);
        }
        db.exec('COMMIT');
      }catch(e){db.exec('ROLLBACK');throw e}
    }
    if(saved)archive.schedule();
    return {saved,skipped};
  }
  function flush(force=true){
    if(running)return force?running.then(()=>flush(true)):running;
    running=drain(force).then(r=>{failed=false;return r},err=>{failed=true;throw err})
      .finally(()=>{running=null;schedule()});
    return running;
  }
  schedule();
  return {consider,submit,control,status,flush,clear,close(){closed=true;clearTimeout(timer);tickets.clear()}};
}
