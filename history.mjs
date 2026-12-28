import {DatabaseSync} from 'node:sqlite';
import {existsSync,readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';

const sources=['codex','chatgpt'];
export const historyFile=fileURLToPath(new URL('./data/history.sqlite',import.meta.url));
const fold=s=>s.normalize('NFKC').toLowerCase();
const check=(ok,msg)=>{if(!ok)throw Error(msg)};
const valid=s=>typeof s==='string' && s.trim().length>0 && !s.includes('\0');
const when=s=>{check(Number.isFinite(s)&&s>0,'时间格式错误');return new Date(s*1000).toISOString()};

function scrub(s){
 return s.replace(/-----BEGIN [^-\r\n]*PRIVATE KEY-----[\s\S]*?-----END [^-\r\n]*PRIVATE KEY-----/gi,'[私钥已隐藏]')
 .replace(/\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|AKIA|AIza)[\w-]{12,}/g,'[密钥已隐藏]')
 .replace(/((?:password|passwd|api[_ -]?key|access[_ -]?token|refresh[_ -]?token|client_secret|密码|口令|验证码|密钥|令牌)["']?\s*(?:[=:：]|是|为)\s*["']?)[^\s"'，。；,;]{4,}/gi,'$1[已隐藏]')
 .replace(/(bearer\s+)[\w.+\/=-]{8,}/gi,'$1[已隐藏]')
 .replace(/(https?:\/\/[^/:\s]+:)[^@\s/]+@/gi,'$1[已隐藏]@')
 .replace(/([?&](?:sig|token|key|auth|signature|access_token)=)[^&#\s)]+/gi,'$1[已隐藏]')
}

// 导入只读用户选择的会话快照。单独的库，不对对话逐条计算向量或建立梦境关联。
export function importHistory(file,batches) {
  const db=new DatabaseSync(file);
  try{
    db.exec(`PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS conversation(
        id TEXT PRIMARY KEY,source TEXT NOT NULL,title TEXT NOT NULL,started TEXT NOT NULL,
        updated TEXT NOT NULL,attachments INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS utterance(
        thread TEXT NOT NULL REFERENCES conversation(id) ON DELETE CASCADE,
        id TEXT NOT NULL,seq INTEGER NOT NULL,role TEXT NOT NULL,at TEXT NOT NULL,
        phase TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(thread,id),UNIQUE(thread,seq));
      CREATE INDEX IF NOT EXISTS by_date ON utterance(at DESC);
      CREATE VIRTUAL TABLE IF NOT EXISTS terms USING fts5(body,tokenize='trigram');
      CREATE TRIGGER IF NOT EXISTS drop_term AFTER DELETE ON utterance BEGIN
        DELETE FROM terms WHERE rowid=old.rowid;
      END;`);
    const add=db.prepare('INSERT INTO conversation VALUES(?,?,?,?,?,?)');
    const say=db.prepare('INSERT INTO utterance VALUES(?,?,?,?,?,?,?)');
    const index=db.prepare('INSERT INTO terms(rowid,body) VALUES(?,?)');
    const prior=db.prepare('SELECT source,updated,(SELECT count(*) FROM utterance WHERE thread=conversation.id) AS n FROM conversation WHERE id=?');
    db.exec('BEGIN IMMEDIATE');
    try{
      const seen=new Set();
      for (const {source,threads} of batches) {
        check(sources.includes(source)&&Array.isArray(threads)&&threads.length,'无效来源');
        for (const t of threads){
          check(valid(t.id)&&!seen.has(t.id)&&Array.isArray(t.messages)&&t.messages.length,'会话缺失或重复');
          seen.add(t.id);
          const old=prior.get(t.id);
          const updated=when(t.updatedAt);
          check(!old||(old.source===source&&old.updated<=updated&&old.n<=t.messages.length),'拒绝用旧版或不完整快照覆盖会话');
          if(old) {
            const ids=new Set(t.messages.map(m=>m.id));
            check(db.prepare('SELECT id FROM utterance WHERE thread=?').all(t.id).every(r=>ids.has(r.id)),'已有消息缺失');
            db.prepare('DELETE FROM conversation WHERE id=?').run(t.id);
          }
          add.run(t.id,source,scrub(t.title||'未命名会话'),when(t.createdAt),updated,t.attachments||0);
          for(const [seq,m] of t.messages.entries()){
            check(valid(m.id)&&valid(m.body)&&['user','assistant'].includes(m.role),'只接受可见的对话消息');
            const body=scrub(m.body);
            const row=say.run(t.id,m.id,seq,m.role,when(m.at),m.phase||'',body);
            index.run(row.lastInsertRowid,fold(body));
          }
        }
      }
      check(db.prepare('PRAGMA integrity_check').get().integrity_check==='ok','库完整性检查失败');
      check(!db.prepare('PRAGMA foreign_key_check').get(),'存在孤立消息');
      check(!db.prepare('SELECT 1 FROM utterance u LEFT JOIN terms f ON u.rowid=f.rowid WHERE f.rowid IS NULL LIMIT 1').get(),'索引不完整');
      db.exec('COMMIT');
    }catch(e){db.exec('ROLLBACK');throw e}
  }finally{db.close()}
}

export function openHistory(file=historyFile){
  if(!existsSync(file))return null;
  const db=new DatabaseSync(file,{readOnly:true});
  db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=3000');
  db.function('fold',{deterministic:true},fold);
  function stats(){
    return db.prepare(`SELECT source,count(DISTINCT thread) AS threads,count(*) AS messages,
      sum(role='user') AS users,min(at) AS first,max(at) AS last FROM utterance JOIN conversation ON thread=conversation.id GROUP BY source`).all();
  }
  const neighbors=db.prepare('SELECT seq,role,at,substr(body,1,320) AS excerpt FROM utterance WHERE thread=? AND seq IN (?,?) ORDER BY seq');
  function hits(query,source='',limit=6,context=false){
    check(valid(query)&&query.length<=120&&(!source||sources.includes(source)),'请输入 1 至 120 字的关键词');
    const q=fold(query.trim());
    // FTS5 的三元索引不能检索一两个汉字，短词用字面包含匹配。
    const long=[...q].length>=3;
    const condition=long?'u.rowid IN (SELECT rowid FROM terms WHERE terms MATCH ?)':'instr(fold(u.body),?)>0';
    const param=long?'"'+q.replaceAll('"','""')+'"':q;
    return db.prepare(`SELECT c.source,c.title,u.thread,u.seq,u.at,u.role,u.body FROM utterance u
      JOIN conversation c ON u.thread=c.id WHERE (?='' OR c.source=?) AND ${condition}
      ORDER BY u.at DESC,u.seq DESC LIMIT ?`).all(source,source,param,limit).map(({body,...rest})=>{
        const start=Math.max(0,fold(body).indexOf(q)-85);
        if(context)rest.context=neighbors.all(rest.thread,rest.seq-1,rest.seq+1);
        return {...rest,excerpt:(start?'…':'')+body.slice(start,start+320)+(body.length>start+320?'…':'')};
      });
  }
  function browse({source='',query=''}={}){
    check(typeof source==='string'&&(!source||sources.includes(source))&&typeof query==='string'&&query.length<=120,'筛选条件无效');
    const q=fold(query.trim());
    const rows=db.prepare(`SELECT c.*,count(*) AS n FROM conversation c JOIN utterance u ON c.id=u.thread
      WHERE (?='' OR source=?) GROUP BY c.id ORDER BY updated DESC`).all(source,source);
    const matches=q?hits(query,source,-1):[];
    const first=new Map();
    for(const hit of matches)if(!first.has(hit.thread))first.set(hit.thread,hit);
    return {stats:stats(),threads:rows.filter(t=>!q||fold(t.title).includes(q)||first.has(t.id)).map(t=>({...t,match:first.get(t.id)}))};
  }
  function read(id){
    check(valid(id),'会话编号无效');
    return db.prepare('SELECT seq,role,at,body,phase FROM utterance WHERE thread=? ORDER BY seq').all(id);
  }
  return {stats,hits,browse,read,close:()=>db.close()};
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [codex,chatgpt,file]=process.argv.slice(2);
  check(codex&&chatgpt&&file,'用法：node history.mjs codex.ndjson chatgpt.ndjson 目标.sqlite');
  importHistory(file,[codex,chatgpt].map((path,i)=>({source:sources[i],threads:readFileSync(path,'utf8').trim().split(/\r?\n/).map(JSON.parse)})));
  const h=openHistory(file);
  try{console.log(h.stats())}finally{h.close()}
}
