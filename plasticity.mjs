// 反馈只更新当前记忆版本的输出行。慢网络、编码器及其他记忆均不被改写。
import {modelId} from './semantic.mjs';

const width=32, head=modelId+'/fold-tanh-32-v1';
const decay=(elapsed,days)=>2**(-Math.max(0,elapsed)/(days*86400000));
const dot=(a,b)=>a.reduce((s,x,i)=>s+x*b[i],0);
const bound=w=>Math.min(1,Math.max(0,w));
const round=x=>Number(x.toFixed(4));

// 固定投影 + 非线性隐藏层。只在反馈票据中暂存激活，不保存输入文本。
export function hidden(vector){
  const h=Array(width).fill(0);
  for(let i=0;i<vector.length;i++) h[i%width]+=vector[i]*Math.cos(i*13+1);
  const z=h.map(x=>Math.tanh(4*x));
  const length=Math.hypot(...z)||1;
  return z.map(x=>x/length);
}

export function openPlasticity(db,clock=Date.now){
  db.exec(`
    CREATE TABLE IF NOT EXISTS adaptive_memory(
      id TEXT PRIMARY KEY REFERENCES memory(id) ON DELETE CASCADE,
      strength REAL NOT NULL CHECK(strength BETWEEN 0 AND 1),
      touched INTEGER NOT NULL, head TEXT NOT NULL, weights TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS adaptive_link(
      a TEXT NOT NULL,b TEXT NOT NULL,ab REAL NOT NULL,ba REAL NOT NULL,touched INTEGER NOT NULL,
      PRIMARY KEY(a,b),FOREIGN KEY(a,b) REFERENCES pair(a,b) ON DELETE CASCADE,
      CHECK(ab BETWEEN 0 AND 1 AND ba BETWEEN 0 AND 1));
    CREATE TRIGGER IF NOT EXISTS unlink_weights AFTER UPDATE OF status ON pair
      WHEN NEW.status<>'linked' BEGIN DELETE FROM adaptive_link WHERE a=NEW.a AND b=NEW.b; END;
  `);
  const seed=db.prepare(`INSERT OR IGNORE INTO adaptive_link
    SELECT a,b,0.7*score,0.7*score,? FROM pair WHERE status='linked'`);
  seed.run(clock()); // 兼容旧库，重新启动不刷新已存在的时间戳
  const read=db.prepare('SELECT * FROM adaptive_memory WHERE id=?');
  const save=db.prepare('INSERT OR REPLACE INTO adaptive_memory VALUES(?,?,?,?,?)');
  const link=db.prepare(`SELECT p.*,l.ab,l.ba,l.touched FROM pair p LEFT JOIN adaptive_link l USING(a,b)
    WHERE a=? AND b=? AND status='linked'`);
  const write=db.prepare('INSERT OR REPLACE INTO adaptive_link VALUES(?,?,?,?,?)');
  function node(item,now,row){
    const elapsed=now-(row?.touched??Date.parse(item.updated));
    const strength=(row?.strength??0.6)*(item.room==='宝库'?1:decay(elapsed,90));
    const weights=row?.head===head?JSON.parse(row.weights).map(x=>x*decay(elapsed,14)):Array(width).fill(0);
    return {strength,weights};
  }
  function directions(p,now){
    const factor=decay(now-(p.touched??now),120);
    return {ab:(p.ab??p.score*0.7)*factor,ba:(p.ba??p.score*0.7)*factor};
  }
  function confirm(a,b){
    const now=clock();
    const p=link.get(a,b);
    if(p && p.touched==null)write.run(a,b,p.score*0.7,p.score*0.7,now);
  }
  function adjust(from,to,helpful){
    const [a,b]=[from,to].sort();
    const p=link.get(a,b);
    if(!p)throw Error('关联已失效，请重新检索');
    const now=clock(), next=directions(p,now), key=from===a?'ab':'ba';
    next[key]=bound(next[key]+0.35*(Number(helpful)-next[key]));
    write.run(a,b,next.ab,next.ba,now);
    return {weight:round(next[key])};
  }
  // 默认是明确反馈。聊天中共同提及的权重更低。
  function coactivate(id,accepted,rate=0.08){
    for(const other of accepted){
      const [a,b]=[id,other].sort(), p=link.get(a,b);
      if(!p)continue;
      const now=clock(), {ab,ba}=directions(p,now);
      write.run(a,b,ab+rate*(1-ab),ba+rate*(1-ba),now);
    }
  }
  function train(item,h,helpful,rate=1){
    const now=clock(), {strength,weights}=node(item,now,read.get(item.id));
    const next=bound(strength+rate*0.25*(Number(helpful)-strength));
    // 在线 delta 规则。每条记忆的输出行做 L2 限幅，避免反复反馈导致发散。
    const delta=rate*0.4*((helpful?1:-1)-dot(weights,h));
    const w=weights.map((x,i)=>x+delta*h[i]);
    const scale=Math.max(1,Math.hypot(...w));
    const clipped=w.map(x=>x/scale);
    save.run(item.id,next,now,head,JSON.stringify(clipped));
    return {strength:round(next),fast:round(Math.tanh(dot(clipped,h)))};
  }
  function snapshot(state,h){
    const now=clock(), nodes=new Map(), graph=new Map(), blocked=new Map();
    const rows=new Map(db.prepare('SELECT * FROM adaptive_memory').all().map(r=>[r.id,r]));
    for(const item of state.items){
      const {strength,weights}=node(item,now,rows.get(item.id));
      item.strength=round(strength);
      nodes.set(item.id,{item,fast:h?Math.tanh(dot(weights,h)):0});
      graph.set(item.id,[]);blocked.set(item.id,new Set());
    }
    if(h)for(const p of db.prepare("SELECT a,b FROM pair WHERE status<>'linked'").all()){
      blocked.get(p.a)?.add(p.b);blocked.get(p.b)?.add(p.a);
    }
    const edges=new Map(db.prepare('SELECT * FROM adaptive_link').all().map(p=>[p.a+'|'+p.b,p]));
    for(const p of state.pairs){
      if(p.status!=='linked'||!nodes.has(p.a)||!nodes.has(p.b))continue;
      const {ab,ba}=directions(edges.get(p.a+'|'+p.b)??p,now);
      p.ab=round(ab);p.ba=round(ba);
      graph.get(p.a).push({id:p.b,weight:p.ab});
      graph.get(p.b).push({id:p.a,weight:p.ba});
    }
    const byWeight=(x,y)=>y.weight-x.weight||x.id.localeCompare(y.id);
    for(const list of graph.values())list.sort(byWeight);
    function paths(id){
      const direct=graph.get(id)??[], indirect=new Map();
      const seen=new Set([id,...direct.map(e=>e.id),...(blocked.get(id)??[])]);
      for(const first of direct.slice(0,5)){
        for(const second of graph.get(first.id).slice(0,5)){
          const weight=round(0.5*first.weight*second.weight);
          if(seen.has(second.id)||weight<0.08||weight<=(indirect.get(second.id)?.weight??0))continue;
          indirect.set(second.id,{id:second.id,weight,via:first.id});
        }
      }
      return [...direct.slice(0,5),...[...indirect.values()].sort(byWeight).slice(0,2)];
    }
    // 只从原始首位候选传播一次，关联不能把未通过检索门槛的正文推入结果。
    function rank(candidates){
      const anchor=candidates.reduce((best,c)=>!best||c.score>best.score?c:best,null);
      if(!anchor)return;
      const boosts=new Map(paths(anchor.row.id).map(p=>[p.id,p.weight]));
      for(const c of candidates){
        const n=nodes.get(c.row.id);
        if(!n)continue;
        const {item,fast}=n, association=boosts.get(item.id)??0;
        Object.assign(c.row,{room:item.room,strength:item.strength,fast:round(fast),association});
        c.score+=0.2*item.strength+0.10*fast+0.12*association;
      }
    }
    function related(id){
      return paths(id).map(p=>({...p,topic:nodes.get(p.id).item.topic}));
    }
    return {rank,related};
  }
  function prioritize(items){
    const now=clock();
    return items.map(m=>({...m,strength:node(m,now,read.get(m.id)).strength}))
      .sort((a,b)=>b.strength-a.strength);
  }
  return {confirm,adjust,coactivate,train,snapshot,prioritize};
}
