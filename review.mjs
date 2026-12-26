import {connect} from './palace.mjs';

const [choice,a,b,...extra]=process.argv.slice(2);
if(choice && (!['linked','ignored'].includes(choice)||!a||!b||extra.length)){
  console.error('Usage: node review.mjs [linked|ignored ID_A ID_B]');
  process.exitCode=1;
}else{
  const palace=connect();
  try{
    const {items,pairs}=await palace.operate('state');
    const pending=pairs.filter(pair=>pair.status==='pending');
    if(!choice){
      const topics=new Map(items.map(m=>[m.id,m.topic]));
      console.log(JSON.stringify(pending.map(({a,b,score})=>({a,b,score,topics:[topics.get(a),topics.get(b)]})),null,2));
    }else{
      if(!pending.some(pair=>pair.a===a&&pair.b===b))throw Error('未找到这组待审关联，请重新列出。');
      console.log(await palace.operate('review',{a,b,choice}));
    }
  }finally{palace.close()}
}
