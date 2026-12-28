// BM25 与补充证据只使用当前事务里的有效版本，不在数据库外缓存正文。
const stop=new Set(('a an the in of by to and or for with at from as is am are was were be being been '+
  'do does did will would can could should have has had when where why how which what who whom whose '+
  'my i me your you it its he she him her his their them they we our this that these those on about '+
  '我想 什么 么是 你的 我的 怎么 如何 哪个 时候 です ます した する こと').split(/\s+/));
function terms(s){
  const words=[];
  for(const part of s.normalize('NFKC').toLowerCase().match(/[\p{Script=Han}ぁ-ヿ]+|[\p{Script=Latin}\p{N}]+/gu)??[]){
    if(/[\p{Script=Han}ぁ-ヿ]/u.test(part)){
      const chars=[...part];
      for(let i=1;i<chars.length;i++)words.push(chars[i-1]+chars[i]);
    }else if(part.length>1||/\d/.test(part)) words.push(part);
  }
  return words.filter(w=>!stop.has(w));
}

// 支持显式编号的会话，如 “会议甲:12 早班” 配 “小林: …”。不靠插入时间猜相邻关系。
function turn({topic,note}){
  const t=/^([\p{L}\p{N}_-]{1,48})[:#](\d{1,9})(?:\s+(.*))?$/u.exec(topic);
  const speaker=/^([^:\n：]{1,40})[:：]\s*(\S[\s\S]*)$/u.exec(note);
  if(!t||!speaker)return null;
  return {scope:JSON.stringify([t[1],t[3]??'']),seq:Number(t[2]),speaker:speaker[1].trim(),text:speaker[2]};
}

export function lexicalSearch(rows,query,times){
  const wanted=new Set(terms(query)),df=new Map(),sessions=new Map(),docs=new Map();
  let total=0;
  for(const row of rows){
    const turnInfo=turn(row);
    if(turnInfo){
      const {scope,seq}=turnInfo;
      if(!sessions.has(scope))sessions.set(scope,new Map());
      const group=sessions.get(scope);
      group.set(seq,group.has(seq)?null:row); // 位置有歧义时不拼接
    }
    const fact=times?.info.get(row.id);
    const label=fact?.factKey?' '+fact.factKey+' '+fact.factValue:'';
    // Count complete evidence once, even when the note was excerpted from it.
    const tokens=terms(row.topic+label+' '+(row.source||row.note)),tf=new Map();
    const summary=row.source?new Set(terms(row.note)):null;
    if(summary)for(const w of wanted)if(summary.has(w)&&!tokens.includes(w))tokens.push(w);
    for(const token of tokens)if(wanted.has(token))tf.set(token,(tf.get(token)??0)+1);
    for(const token of tf.keys())df.set(token,(df.get(token)??0)+1);
    docs.set(row.id,{tf,length:tokens.length,turn:turnInfo,score:0,source:!!row.source});
    total+=tokens.length;
  }
  const avg=total/rows.length||1;
  for(const doc of docs.values()){
    const k=1.5*(.25+.75*doc.length/avg);
    for(const [token,n] of doc.tf){
      const idf=Math.log((rows.length+1)/(df.get(token)+.5));
      doc.score+=idf*n*2.5/(n+k);
    }
    // 稀有词允许补回语义模型漏掉的名字、术语。单独的日期、常用词不足以放行。
    doc.strong=doc.score>=2.5&&[...doc.tf.keys()].some(t=>/\p{L}/u.test(t)&&df.get(t)<=rows.length*.2&&
      (doc.tf.size>=2||t.length>=4&&df.get(t)<=rows.length*.05));
  }
  // Targeted second pass. Search for missing terms, separate clauses, or an alternative
  // observation of a matched fact. Never expand solely from an embedding or a numeric date.
  function follow(candidates,reserve){
    const leaders=candidates.slice().sort((a,b)=>b.score-a.score).slice(0,3);
    const covered=new Set(leaders.flatMap(c=>[...docs.get(c.row.id).tf.keys()]));
    const facets=new Set(leaders.flatMap(c=>(times?.cohorts.get(c.row.id)??[]).map(t=>t.id)));
    const broad=times?.latest||times?.past||/\b(and|or|total|both|each|since|between|how many|how much|before|after|first)\b|和|还有|一共|总共|几次|分别|之前|以后|どちら|いくつ/iu.test(query);
    const needMore=leaders.length<3||broad||[...wanted].some(w=>df.has(w)&&!covered.has(w));
    for(const c of reserve){
      const doc=docs.get(c.row.id);
      let reason;
      if(facets.has(c.row.id))reason='timeline';
      else if(needMore){
        const specific=[...doc.tf.keys()].filter(w=>/\p{L}/u.test(w)&&
          (w.length>=3||/[\p{Script=Han}ぁ-ヿ]/u.test(w))&&df.get(w)<=Math.max(1,rows.length*.30));
        if(specific.length&&(doc.score>=1.1||specific.length>=2)&&(rows.length>=8||doc.source||specific.length>=2)){
          reason=specific.some(w=>!covered.has(w))?'missing-term':'support';
        }
      }
      if(!reason)continue;
      c.row.followUp=reason;
      c.row.via=reason==='timeline'?'timeline':'keyword';
      candidates.push(c);
    }
  }
  function evidence(row){
    if(!row.source)return {};
    const spans=[];
    for(const part of row.source.matchAll(/[^\r\n]+/gu)){
      // Bound the output, preserve the offset in the original unnormalised source.
      for(let start=0;start<part[0].length;start+=300){
        const line=part[0];
        const left=start+Number(/[\uDC00-\uDFFF]/.test(line[start]));
        const right=start+360-Number(/[\uD800-\uDBFF]/.test(line[start+359]));
        const text=line.slice(left,right);
        const shared=[...new Set(terms(text))].filter(t=>wanted.has(t));
        if(shared.length){
          const score=shared.reduce((s,t)=>s+Math.log(1+rows.length/(df.get(t)||1)),0);
          spans.push({score,offset:part.index+left,text});
        }
        if(start+360>=part[0].length)break;
      }
    }
    spans.sort((a,b)=>b.score-a.score);
    const hits=[];
    for(const span of spans){
      if(hits.some(x=>Math.abs(x.offset-span.offset)<Math.min(x.text.length,span.text.length)))continue;
      hits.push({offset:span.offset,text:span.text});
      if(hits.length===2)break;
    }
    return {sourceLength:row.source.length,evidence:hits};
  }
  function adjacent(id,delta){
    const t=docs.get(id)?.turn;
    if(!t)return;
    const group=sessions.get(t.scope);
    if(group.get(t.seq)?.id===id)return group.get(t.seq+delta);
  }
  function combine(candidates){
    const eligible=new Map(candidates.map(c=>[c.row.id,c]));
    for(const c of candidates){
      const doc=docs.get(c.row.id);
      const lexicalWeight=doc.source ? .90 : /[\p{Script=Han}ぁ-ヿ]/u.test(query) ? .42 : .52;
      c.score+=lexicalWeight*Math.min(doc.source?24:16,doc.score);
      if(doc.turn&&terms(doc.turn.speaker).some(w=>wanted.has(w)))c.score+=.40;
    }
    // 找到问题时让同一会话中下一位发言者的回复竞争排名。仍需通过原有检索门槛。
    const boosts=new Map();
    for(const {row,score} of candidates){
      const d=docs.get(row.id);
      if(!d.turn||!/[?？]\s*$/.test(d.turn.text)||d.score<2)continue;
      const next=eligible.get(adjacent(row.id,1)?.id);
      if(!next)continue;
      const reply=docs.get(next.row.id).turn;
      if(reply.speaker===d.turn.speaker||!terms(reply.speaker).some(w=>wanted.has(w)))continue;
      const transfer=Math.min(2.2,Math.max(0,score-next.score+.12));
      if(transfer>0)boosts.set(next,transfer);
    }
    for(const [c,boost] of boosts)c.score+=boost;
  }
  // 二次选取时奖励还没有覆盖的查询词，抑制重复正文。首条不受影响。
  function select(candidates,limit){
    const selected=[],seen=new Set(),texts=new Set();
    const remaining=new Set(candidates);
    while(remaining.size&&selected.length<limit){
      let best,value=-Infinity;
      for(const c of remaining){
        let score=c.score;
        if(selected.length){
          if(texts.has(c.row.note))score-=1.2;
          for(const t of docs.get(c.row.id).tf.keys())if(!seen.has(t))score+=.22;
        }
        if(score>value){best=c;value=score}
      }
      selected.push(best);remaining.delete(best);texts.add(best.row.note);
      for(const t of docs.get(best.row.id).tf.keys())seen.add(t);
    }
    return selected;
  }
  function context(top){
    const used=new Set(top.map(c=>c.row.id)),extras=new Map();
    for(const {row} of top){
      const neighbors=[];
      for(const d of [-1,1]){
        const other=adjacent(row.id,d);
        if(!other||used.has(other.id))continue;
        used.add(other.id);
        neighbors.push({offset:d,id:other.id,topic:other.topic,note:other.note});
      }
      if(neighbors.length)extras.set(row.id,neighbors);
    }
    return extras;
  }
  return {docs,combine,select,context,follow,evidence};
}
