// Extra information belongs to one version of a memory. Never read the private history database here.
export const maxSource=131072;
const clean=s=>s.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu,' ');
export function instant(value,end=false){
  if(typeof value!=='string'||!/^\d{4}-\d\d-\d\d(?:T\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d))?$/.test(value))throw Error('时间须为日期或带时区的 ISO 时间');
  const day=value.slice(0,10),ms=Date.parse(value);
  if(!Number.isFinite(ms)||new Date(day).toISOString().slice(0,10)!==day||value.slice(11,13)==='24')throw Error('日期无效');
  return new Date(ms+(end&&value.length===10?86399999:0)).toISOString();
}
function dateInTitle(topic){
  const match=topic.match(/(?:^|\s)(\d{4})[/-](\d\d)[/-](\d\d)(?: \([^)]{1,12}\))?(?: (\d\d:\d\d))?\s*$/);
  if(!match)return;
  try{return instant(match.slice(1,4).join('-')+(match[4]?'T'+match[4]+'Z':''))}catch{return}
}
function infer(note){
  // Only unambiguous first-person statements, never quoted or partial history.
  const s=note.trim().replace(/[.。！!]$/u,'');
  for(const [facet,re] of [
    ['居住城市',/^(?:我(?:现在|目前)?住在|I (?:now |currently )?live in )([\p{L}· -]{1,40})$/iu],
    ['称呼',/^(?:以后请叫我|请叫我|please call me )([\p{L}\p{N}_ -]{1,30})$/iu],
    ['最喜欢的颜色',/^(?:我最喜欢的颜色是|my favou?rite colou?r is )([\p{L} -]{1,20})$/iu]
  ]){
    const m=s.match(re);
    if(m&&m[1].trim())return {factKey:facet,factValue:m[1].trim(),inferred:true};
  }
  return {};
}
export function details(args){
  const result={};
  for(const [field,max] of [['source',maxSource],['factKey',80],['factValue',256]]){
    const value=args[field];
    if(value===undefined)continue;
    if(typeof value!=='string'||value.length>max||!value.trim()||value.includes('\0'))throw Error('请检查 '+field);
    result[field]=field==='source'?value:value.trim();
  }
  if(Boolean(result.factKey)!==Boolean(result.factValue))throw Error('factKey 和 factValue 须同时填写');
  if(args.at!==undefined)result.at=instant(args.at);
  return result;
}
export function openEvidence(db){
  db.exec('CREATE TABLE IF NOT EXISTS memory_evidence(id TEXT PRIMARY KEY REFERENCES memory(id) ON DELETE CASCADE,source TEXT,at TEXT,factKey TEXT,factValue TEXT)');
  const get=db.prepare('SELECT source,at,factKey,factValue FROM memory_evidence WHERE id=?');
  const add=db.prepare('INSERT INTO memory_evidence(id,source,at,factKey,factValue) VALUES(?,?,?,?,?)');
  const has=db.prepare('SELECT 1 FROM memory WHERE id=?');
  function write(id,data){
    if(Object.keys(data).length)add.run(id,data.source??null,data.at??null,data.factKey??null,data.factValue??null);
  }
  function same(id,data){
    const prior=get.get(id);
    return ['source','at','factKey','factValue'].every(k=>(prior?.[k]??null)===(data[k]??null));
  }
  function read(id,offset=0){
    if(!has.get(id))throw Error('记忆版本已失效');
    const {source,at,factKey,factValue}=get.get(id)??{};
    const text=source??'';
    if(offset>text.length||/[\uDC00-\uDFFF]/.test(text[offset]))throw Error('原文位置无效');
    let end=Math.min(text.length,offset+4000);
    if(end<text.length&&/[\uD800-\uDBFF]/.test(text[end-1]))end--;
    return {id,at,factKey,factValue,source:text.slice(offset,end),offset,next:end<text.length?end:null,total:text.length};
  }
  return {write,same,read,exists:id=>!!get.get(id)};
}
export function timeline(rows,query,cutoff){
  const groups=new Map(),info=new Map();
  const past=/以前|原先|最初|曾经|之前|过去|当时|以前の|かつて|\b(previous(?:ly)?|before|formerly|original(?:ly)?|initial(?:ly)?|used to|first)\b/iu.test(query);
  const latest=!past&&/现在|最近|最新|如今|目前|現在|最新の|\b(current(?:ly)?|now|today|newest|latest|most recent(?:ly)?)\b/iu.test(query);
  const visible=[];
  for(const row of rows){
    const headingDate=!row.at&&dateInTitle(row.topic);
    const at=row.at||headingDate||row.updated;
    if(cutoff&&at>cutoff)continue;
    visible.push(row);
    const fact=row.factKey?{factKey:row.factKey,factValue:row.factValue}:infer(row.note);
    const value={id:row.id,at,timeSource:row.at?'explicit':headingDate?'title':'saved',...fact};
    info.set(row.id,value);
    if(!fact.factKey)continue;
    const key=clean(fact.factKey);
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(value);
  }
  const cohorts=new Map();
  for(const group of groups.values()){
    group.sort((a,b)=>b.at.localeCompare(a.at));
    const varied=new Set(group.map(x=>clean(x.factValue))).size>1;
    const disputed=new Set(group.filter(x=>x.at===group[0].at).map(x=>clean(x.factValue))).size>1;
    for(const x of group){
      x.status=x.at!==group[0].at?'earlier':disputed?'conflict':'latest';
      x.changed=varied;
      cohorts.set(x.id,group);
    }
  }
  function adjust(candidates){
    // Event dates can break near ties. A named historical fact stays searchable.
    const dated=candidates.map(c=>info.get(c.row.id)).filter(x=>x.timeSource!=='saved');
    const newest=dated.reduce((s,x)=>Math.max(s,Date.parse(x.at)),0);
    for(const c of candidates){
      const v=info.get(c.row.id);
      if(latest&&v.timeSource!=='saved')c.score+=.75/(1+Math.max(0,newest-Date.parse(v.at))/864000000);
      if(!v.changed)continue;
      if(past)c.score+=v.status==='earlier' ? .85 : 0;
      else if(v.status==='earlier')c.score-=latest?1.7:.6;
      else c.score+=latest ? 1.7 : .4;
    }
  }
  function describe(id){
    const v=info.get(id),group=cohorts.get(id);
    if(!group&&v.timeSource==='saved')return {};
    const others=group?.filter(x=>x.id!==id).slice(0,4);
    return {timeline:{...v,...(others?.length?{otherVersions:others}:{} )}};
  }
  return {visible,info,cohorts,adjust,describe,past,latest};
}
