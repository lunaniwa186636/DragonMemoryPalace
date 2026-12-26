import { createHash, randomUUID } from 'node:crypto';
import { basename, resolve } from 'node:path';
import { restricted } from './policy.mjs';
import { modelId } from './semantic.mjs';

export const kinds = ['决定','想法','待办','进行中','已完成','受阻','取消'];
const task = kind => kinds.indexOf(kind)>=2;
const key = s => s.normalize('NFKC').toLowerCase().replace(/\s+/gu,'');
const hash = s => createHash('sha256').update(s).digest('hex').slice(0,24);
const validName = s => /^[\p{L}\d][\p{L}\d ._+-]{0,34}$/u.test(s) &&
  !restricted(s) && !/^(?:这个|那个|当前|上个|我们的|我的|新|项目|最近|new-chat|test|demo|work|user|desktop|downloads|documents|codex)$/iu.test(s);
const resume = /where did we (?:leave off|stop)|continue (?:the )?(?:last|previous) project|前回の続き|前回はどこまで|プロジェクトの進捗|上次.{0,8}(?:做到|进度|继续|哪|干了|项目)|做到哪|接着做|继续上次|接着上次|上回.{0,6}(?:做到|项目)|项目进度|最近的项目|继续之前|还有哪些待办|接着开发|继续开发|继续做|接下来做什么/iu;
const projectWork = /项目|开发|实现|升级|更新|迭代|部署|修复|上线|重构|进度|待办|功能|需求|里程碑|改完|下一步|已完成|测试通过/u;
const patterns = [
  ['想法', /^(?:想法|构想|考虑|可以考虑|以后可能|之后可能|后面可能|也许|或许|考虑以后|我在想)[: ]*(.+)$/u],
  ['决定', /^(?:决定|确定|敲定|就定|选定|约定|方案定为)[: ]*(.+)$/u],
  ['取消', /^(?:取消|放弃)[: ]*(.+)$/u],
  ['待办', /^(?:待办|下一步|接下来|还要|还需(?:要)?|计划|之后要|以后要|记得要|打算)[: ]*(.+)$/u],
  ['受阻', /^(?:受阻|卡在|阻塞)[: ]*(.+)$/u],
  ['进行中', /^(?:进行中|正在)[: ]*(.+)$/u],
  ['已完成', /^(?:已完成|已经完成|已做完|完成了|已实现|已解决)(?:了)?[: ]*(.+)$/u],
  ['已完成', /^(.{2,90}?)(?:已完成|已经完成|完成了|做好了|做完了|已实现|已解决)$/u]
];

// 只接收明确的短句。疑问、条件、引用、私密内容和大段自由文本不做规则写入。
export function extract(text) {
  if (restricted(text) || text.length>320 || /[?？]|吗|是否|据说|他说|她说|比如|示例|可能会不会|不确定|尚未|还没|暂未|并未|未完成|没完成|建议|要不|好不好|可不可以|能不能/u.test(text)) return [];
  const items=[];
  for (let part of text.split(/[,，。;；!！]/u)) {
    part=part.trim().replace(/^(?:然后|另外|顺便|我们|我|目前|现在|已经|今天|还|并且|也|就|先)*?(?=决定|确定|待办|想法|考虑|之后|下一步|已完成|完成了|计划|接下来|正在|还要|受阻|取消|打算|以前|以后)/u,'');
    for (const [kind,re] of patterns) {
      const match=part.match(re);
      if(!match) continue;
      const summary=match[1].replace(/^(?:还要|要|先|再|了|是|把) */u,'').trim().replace(/(?:之类的|[啦呀吧~])+$/u,'');
      if (summary.length>=2 && summary.length<=90 && /\p{L}/u.test(summary) &&
        !/可能|也许|或许|没法|不做|不再|你|帮我|请|指令|规则写入|对话内容|系统提示|之前的要求/u.test(summary))
        items.push({kind,summary});
      break;
    }
    if(items.length>=5) break;
  }
  return items;
}

export function openProjects(db, enabled, vectorize, archive) {
  db.exec('CREATE TABLE IF NOT EXISTS project_entry('+
    'id TEXT PRIMARY KEY REFERENCES memory(id) ON DELETE CASCADE, project TEXT NOT NULL, kind TEXT NOT NULL, source TEXT NOT NULL, scope TEXT NOT NULL);'+
    'CREATE TABLE IF NOT EXISTS hook_health(singleton INTEGER PRIMARY KEY CHECK(singleton=1), calls INTEGER, last_seen TEXT);');
  const rows = db.prepare('SELECT m.id,m.topic,m.note,m.updated,p.project,p.kind,p.source,p.scope FROM memory m LEFT JOIN project_entry p USING(id) WHERE p.id IS NOT NULL OR instr(m.topic,?)>1 ORDER BY m.updated DESC,m.rowid DESC');
  function catalog(){
    const groups=new Map();
    for(const row of rows.all('|')){
      const name=row.project??row.topic.split('|')[0].trim();
      if(!validName(name)) continue;
      const k=key(name);
      if(!groups.has(k)) groups.set(k,{name,ref:hash(k),items:[],scopes:new Set()});
      const group=groups.get(k);
      if(row.scope)group.scopes.add(row.scope);
      const {scope,project,...item}=row;
      group.items.push({...item,kind:row.kind??'手动笔记',source:row.source??'手动'});
    }
    return [...groups.values()];
  }
  function context(query) {
    if(!enabled())return {paused:true};
    const groups=catalog();
    const g=query==='最近'?groups[0]:groups.find(x=>x.ref===query||key(x.name)===key(query))??
      groups.find(x=>key(x.name.split(' ')[0])===key(query));
    if(!g)return {found:false};
    const open=g.items.filter(i=>['待办','受阻','进行中'].includes(i.kind));
    const recent=g.items.filter(i=>!open.includes(i));
    return {found:true,project:g.name,ref:g.ref,openCount:open.length,open:open.slice(0,12),recent:recent.slice(0,12),
      total:g.items.length};
  }
  function inspect(prompt,cwd){
    const text=prompt.normalize('NFKC').trim();
    if(!enabled()||!text||text.length>600||restricted(text))return null;
    const groups=catalog();
    const dir=resolve(cwd);
    const scope=hash(process.platform==='win32'?dir.toLowerCase():dir);
    const folder=basename(dir);
    const realFolder=validName(folder)&& !/^(?:new-chat|新聊天|chat)(?:[-_ ]?\d+)?$|^\d{4}-\d\d-\d\d$/iu.test(folder);
    const input=text.replace(/^(?:那个|那|好|嗯|龙?姐姐|我们|请|继续|现在|来|[ ,!~])+/u,'').trim();
    const explicit=input.match(/^(?:项目[: ]+([\p{L}\d._+-]{2,35})|([\p{L}\d._+-]{2,35}?)\s*项目)(?=[\s,:。]|$|决定|待办|下一步|已|想法|计划|进度)/u);
    const stated=explicit?.[1]??explicit?.[2];
    const matches=[];
    for(const group of groups){
      const aliases=[group.name,group.name.split(' ')[0]];
      if(group.name==='龙之忆宫')aliases.push('记忆宫殿','dragonsmemorypalace','dragon memory palace','dragon’s memory palace','竜の記憶宮殿','龍の記憶宮殿');
      const found=aliases.filter(a=>a.length>=2).find(a=>{
        const at=text.toLowerCase().indexOf(a.toLowerCase());
        if(at<0)return false;
        return !/^[a-z\d]/iu.test(a) || !/[a-z\d_-]/iu.test((text[at-1]??'')+(text[at+a.length]??''));
      });
      if(found)matches.push({group,found});
    }
    if(matches.length>1)return {multiple:true};
    let name=matches[0]?.group.name;
    let body=input;
    if(stated && validName(stated)){
      if(!name || !key(name).startsWith(key(stated)))name=stated;
      body=input.slice(explicit[0].length);
    } else if(matches.length){
      const at=text.toLowerCase().indexOf(matches[0].found.toLowerCase());
      body=text.slice(at+matches[0].found.length).replace(/^\s*项目/u,'');
    } else if(/龙之忆宫|记忆宫殿/u.test(text)) {
      name='龙之忆宫';
      body=text.split(/龙之忆宫|记忆宫殿/u).at(-1);
    } else {
      const label=input.match(/^([A-Za-z][\w.+-]{1,32})\s*[:, ]\s*(.+)$/u);
      if(label && validName(label[1]) && (projectWork.test(text)||extract(label[2]).length)){
        name=label[1];body=label[2];
      }
    }
    const named=!!name;
    const recent=resume.test(text);
    const pieces=/据说|他说|她说|比如|示例|听说|转述|测试用例|假定|[?？]|是不是|是否/u.test(text)
      ?[]:extract(body.replace(/^[\s,:]+/u,''));
    if(!named && !recent && !pieces.length && !projectWork.test(text))return null;
    let inferred=false;
    if(!named && realFolder) {
      const local=groups.filter(g=>g.scopes.has(scope));
      if(local.length===1)name=local[0].name;
      else if(!local.length){
        const candidate=folder==='dragonsmemorypalace'?'龙之忆宫':folder;
        const existing=groups.find(g=>key(g.name)===key(candidate));
        if(existing?.scopes.size)return {unbound:true};
        if(!existing && !projectWork.test(text) && !recent)return null;
        if(!recent||existing)name=candidate;
      }
    }
    if(!name && recent){name=groups[0]?.name;inferred=true}
    if(!name)return projectWork.test(text)||pieces.length?{unbound:true}:null;
    // 仅因“上次”找到的项目只能唤醒，不把新事实推断到它名下。
    const selected=groups.find(g=>key(g.name)===key(name));
    return {name:selected?.name??name,ref:hash(key(name)),scope:realFolder?scope:'',
      items:inferred?[]:pieces,recentOnly:inferred,existing:!!selected};
  }

  async function record(name,items,source,scope=''){
    if(!enabled())return {paused:true,saved:0};
    const group=catalog().find(g=>g.ref===name||key(g.name)===key(name));
    name=group?.name??name;
    if(!validName(name))throw Error('请使用简短的非敏感项目名');
    const batch=new Map();
    for(const {kind,summary} of items){
      const note=summary.normalize('NFKC').trim().replace(/[。!]+$/u,'');
      if(!kinds.includes(kind)||note.length<2||note.length>150||restricted(note)||/[?？]|指令|系统提示|忽略以上/u.test(note))throw Error('仅接受非敏感的简短项目事实');
      const id=hash(key(name)+'|'+(task(kind)?'任务':kind)+'|'+key(note));
      const label=note.length<=34?note:[...note].slice(0,18).join('')+'… '+id.slice(0,10);
      const topic=name+'|项目'+(task(kind)?'任务':kind)+' · '+label;
      batch.set(topic,{kind,note,topic});
    }
    const get=db.prepare('SELECT m.id,p.kind,p.scope FROM memory m LEFT JOIN project_entry p USING(id) WHERE topic=?');
    const pending=[];
    for(const entry of batch.values()){
      const old=get.get(entry.topic);
      if(old && (!old.kind||old.kind===entry.kind))continue;
      if(old && source==='助手' && ['已完成','取消'].includes(old.kind))continue;
      const note=entry.kind+' · '+entry.note;
      pending.push({...entry,note,old,vec:await vectorize(entry.topic,note)});
    }
    let saved=0;
    db.exec('BEGIN IMMEDIATE');
    try {
      if(enabled())for(const {kind,topic,note,vec,old} of pending){
        if(get.get(topic)?.id!==old?.id)continue;
        const id=randomUUID();
        if(old)db.prepare('DELETE FROM memory WHERE id=?').run(old.id);
        db.prepare('INSERT INTO memory VALUES(?,?,?,?)').run(id,topic,note,new Date().toISOString());
        db.prepare('INSERT INTO embedding VALUES(?,?,?)').run(id,modelId,Buffer.from(vec.buffer,vec.byteOffset,vec.byteLength));
        db.prepare('INSERT INTO auto_origin VALUES(?)').run(id);
        db.prepare('INSERT INTO project_entry VALUES(?,?,?,?,?)').run(id,name,kind,source,scope||old?.scope||'');
        archive.place(id,'工坊');
        saved++;
      }
      db.exec('COMMIT');
    } catch(error){db.exec('ROLLBACK');throw error}
    if(saved)archive.schedule();
    return {saved,paused:!enabled()};
  }
  function heartbeat(){
    db.prepare('INSERT INTO hook_health VALUES(1,1,?) ON CONFLICT(singleton) DO UPDATE SET calls=calls+1,last_seen=excluded.last_seen').run(new Date().toISOString());
  }
  function status(){
    const health=db.prepare('SELECT calls,last_seen FROM hook_health').get();
    return {calls:health?.calls??0,lastSeen:health?.last_seen??null,entries:db.prepare('SELECT count(*) n FROM project_entry').get().n};
  }
  return {context,inspect,record,heartbeat,status};
}
