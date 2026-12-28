import { cosine, modelId } from './semantic.mjs';

export const rooms = ['王座厅','图书馆','花园','工坊','摩涅莫绪涅回廊','宝库','观星台','迎宾厅'];
export const traits = {
  warmth:['语气克制直接。','语气自然。','语气亲切温暖。'],
  detail:['优先简短回答。','按问题的需要展开。','尽量说明原因并给出例子。'],
  initiative:['专注回答当前问题。','按需提供建议。','合适时提出一个可行的下一步。']
};
export function classify(topic,note) {
  const text=topic+' '+note;
  if(/永久|纪念日|约定|宝贵/.test(text)) return rooms[5];
  if(/偏好|讲解方式|回复语言|称呼|人设/.test(topic)) return rooms[0];
  if(/代码|项目|编程|开发|程序|计划|进度|插件|调试/.test(text)) return rooms[3];
  if(/技能|知识|学习|笔记|教程|算法|原理|公式/.test(text)) return rooms[1];
  if(/昨天|今天|上周|去年|经历|回忆|日记|\d{4}年/.test(text)) return rooms[4];
  return rooms[2];
}
const styleCues = new Map([
  ['以后回复亲切一点',['warmth',1]],['以后回复直接一点',['warmth',-1]],
  ['以后讲详细一点',['detail',1]],['以后回答简短一点',['detail',-1]],
  ['以后多给些建议',['initiative',1]],['以后少给些建议',['initiative',-1]]
]);

export function openArchive(db) {
  db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;');
  db.exec('CREATE TABLE IF NOT EXISTS placement(id TEXT PRIMARY KEY REFERENCES memory(id) ON DELETE CASCADE, room TEXT NOT NULL);'+
    'CREATE TABLE IF NOT EXISTS style(axis TEXT PRIMARY KEY, level INTEGER NOT NULL CHECK(level BETWEEN -2 AND 2));'+
    'CREATE TABLE IF NOT EXISTS pair(a TEXT REFERENCES memory(id) ON DELETE CASCADE, b TEXT REFERENCES memory(id) ON DELETE CASCADE, score REAL NOT NULL, status TEXT NOT NULL, PRIMARY KEY(a,b),CHECK(a<b));');
  // Only migrate placement keys. Memory IDs, versions and links stay intact.
  const legacy='时光回廊', hall='摩涅莫绪涅回廊';
  if(db.prepare('SELECT 1 FROM placement WHERE room=? LIMIT 1').get(legacy))
    db.prepare('UPDATE placement SET room=? WHERE room=?').run(hall,legacy);
  const put=db.prepare('INSERT OR REPLACE INTO placement VALUES(?,?)');
  function place(id,room) {
    if(room===legacy)room=hall;
    if (!rooms.includes(room)) throw Error('未知房间');
    if (!db.prepare('SELECT 1 FROM memory WHERE id=?').get(id)) throw Error('记忆已变更，请刷新');
    put.run(id,room);
    return {id,room};
  }
  // 不重写旧版记忆。尚未手动分类的条目在读取时推断房间。
  const list=()=>db.prepare('SELECT m.*,p.room FROM memory m LEFT JOIN placement p ON m.id=p.id ORDER BY m.updated DESC')
    .all().map(m=>({...m,room:m.room===legacy?hall:m.room??classify(m.topic,m.note)}));
  function profile(){
    const values={warmth:0,detail:0,initiative:0};
    for(const row of db.prepare('SELECT * FROM style').all()) if(Object.hasOwn(traits,row.axis)) values[row.axis]=row.level;
    return values;
  }
  function adjust(axis,change){
    if(!Object.hasOwn(traits,axis)||![-1,0,1].includes(change))throw Error('无效的风格调整');
    if(!change) db.prepare('DELETE FROM style WHERE axis=?').run(axis);
    else db.prepare('INSERT INTO style VALUES(?,?) ON CONFLICT(axis) DO UPDATE SET level=max(-2,min(2,level+excluded.level))').run(axis,change);
    return profile();
  }
  function styleHint(prompt,eligible){
    const cue=styleCues.get(prompt.trim().replace(/[！。!]+$/,''));
    if(!eligible&&!cue)return {};
    const values=cue?adjust(...cue):profile();
    const text=Object.entries(values).filter(([,v])=>v).map(([k,v])=>
      (Math.abs(v)===2?'明确偏好':'轻微偏好')+' '+traits[k][1+Math.sign(v)]).join(' ');
    return {text:text?'交流风格参考，当前要求及已明确的具体偏好优先。'+text:'',changed:!!cue};
  }
  const allPairs = () => db.prepare("SELECT * FROM pair WHERE status<>'ignored' ORDER BY score DESC,a,b").all();
  // 召回不需要待审列表。稀疏索引只为已确认边付出空间。
  db.exec("CREATE INDEX IF NOT EXISTS pair_linked ON pair(a,b) WHERE status='linked'");
  const links=db.prepare("SELECT * FROM pair WHERE status='linked'");
  const recallState=()=>({items:list(),pairs:links.all()});
  // 每轮只处理一小批向量对，主动让出事件循环，避免阻塞工具请求。
  let running,dirty=false,timer,closed=false;
  async function scan(){
    const rows=db.prepare('SELECT m.id,m.note,e.vec FROM memory m LEFT JOIN embedding e ON m.id=e.id AND e.model=? ORDER BY m.id').all(modelId);
    for(const r of rows) r.v=r.vec?new Float32Array(r.vec.slice().buffer):null;
    const add=db.prepare("INSERT OR IGNORE INTO pair SELECT ?,?,?,'pending' WHERE EXISTS(SELECT 1 FROM memory WHERE id=?) AND EXISTS(SELECT 1 FROM memory WHERE id=?)");
    let checked=0,created=0;
    for(let i=0;i<rows.length;i++)for(let j=i+1;j<rows.length;j++){
      if(++checked%512===0) await new Promise(resolve=>setImmediate(resolve));
      if(closed) return;
      const a=rows[i],b=rows[j];
      const score=a.note===b.note?1:a.v&&b.v?cosine(a.v,b.v):0;
      if(score>=0.68) created+=add.run(a.id,b.id,score,a.id,b.id).changes;
    }
    return {checked,created};
  }
  function dream(){
    clearTimeout(timer);
    if(running){dirty=true;return running}
    running=(async()=>{
      let report;
      do { dirty=false; report=await scan(); } while(dirty&&!closed);
      return report;
    })().finally(()=>{ running=null; });
    return running;
  }
  function schedule(){
    clearTimeout(timer);
    timer=setTimeout(()=>dream().catch(err=>console.error('整理未完成',err.message)),1200);
    timer.unref();
  }
  function review(a,b,choice,onLink){
    if(!['linked','ignored','merge'].includes(choice))throw Error('未知操作');
    db.exec('BEGIN IMMEDIATE');
    try{
      const row=db.prepare('SELECT x.note AS noteA,y.note AS noteB,p.status FROM pair p JOIN memory x ON x.id=p.a JOIN memory y ON y.id=p.b WHERE p.a=? AND p.b=?').get(a,b);
      if(!row||row.status==='ignored')throw Error('建议已失效，请刷新');
      if(choice==='merge'){
        if(row.noteA!==row.noteB)throw Error('正文不完全一致，不能合并');
        // 保留 A。B 的评分、关联和位置随其版本删除，界面中先明确提示。
        db.prepare('DELETE FROM memory WHERE id=?').run(b);
      }else db.prepare('UPDATE pair SET status=? WHERE a=? AND b=?').run(choice,a,b);
      if(choice==='linked')onLink?.(a,b);
      db.exec('COMMIT');
      return {choice};
    }catch(e){db.exec('ROLLBACK');throw e}
  }
  function state(){
    return {rooms,items:list(),pairs:allPairs(),profile:profile(),
      feedback:db.prepare('SELECT count(*) AS total,coalesce(sum(helpful),0) AS useful FROM rating').get()};
  }
  return {state,recallState,place,profile,adjust,styleHint,review,dream,schedule,
    close(){closed=true;clearTimeout(timer)}};
}
