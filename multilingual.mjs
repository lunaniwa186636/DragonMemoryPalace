import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const folder=new URL('./models/multilingual/',import.meta.url);
const json=name=>JSON.parse(readFileSync(new URL(name,folder),'utf8'));
const version='paraphrase-multilingual-MiniLM-L12-v2-66fc00f5-mean-v2';

export async function loadMultilingual(){
  const {Tokenizer}=await import('@huggingface/tokenizers');
  const ort=await import('onnxruntime-node');
  const tokenizer=new Tokenizer(json('tokenizer.json'),json('tokenizer_config.json'));
  const model=await ort.InferenceSession.create(fileURLToPath(new URL('model_quantized.onnx',folder)),
    {executionProviders:['cpu'],intraOpNumThreads:2,interOpNumThreads:1});
  return async text=>{
    const {ids}=tokenizer.encode(text.normalize('NFKC'));
    if(ids.length>512)ids.splice(511,ids.length-512);
    const inputs={};
    for(const name of model.inputNames){
      const values=name==='input_ids'?ids:Array(ids.length).fill(name==='attention_mask'?1:0);
      inputs[name]=new ort.Tensor('int64',BigInt64Array.from(values,BigInt),[1,ids.length]);
    }
    const {last_hidden_state:h}=await model.run(inputs);
    if(h?.dims[2]!==384||h.dims[1]!==ids.length)throw Error('多语言模型输出大小不符');
    // 单句没有填充，所有位置均参与平均，归一化后除以长度的因子抵消。
    const out=new Float32Array(384);
    for(let i=0;i<h.data.length;i++)out[i%384]+=h.data[i];
    const length=Math.hypot(...out);
    if(!Number.isFinite(length)||!length)throw Error('无效的多语言向量');
    return out.map(x=>x/length);
  };
}

// 分句仅用于索引。每条记录打包完整向量和最多六个片段，整行一起更新或删除。
function passages(topic,note){
  const project=topic.includes('|');
  if(!project && topic.length+note.length<65)return [];
  const body=note.split('\n\n')[0].replace(/^[^·]{1,8} · /u,'');
  const title=project?topic.split(' · ').at(-1).replace(/…? [a-f0-9]{10}$/iu,''):topic;
  const pieces=[title,...body.split(/[，,。！？!?；;\n]|\.\s+/u)].map(s=>s.trim()
    .replace(/^v?\d+(?:\.\d+)+\s+/iu,'')
    .replace(/中英日(?:三种语言|三语)?/gu,'中文、英文和日文多语言'));
  return [...new Set(pieces.filter(s=>(s.match(/\p{L}/gu)?.length??0)>=5))].slice(0,6);
}
// 单独保存索引，旧版向量、学习权重和反馈原样保留。更正或遗忘会级联清理。
export function multilingualIndex(db,encode){
  db.exec(`CREATE TABLE IF NOT EXISTS multilingual_embedding(
    id TEXT PRIMARY KEY REFERENCES memory(id) ON DELETE CASCADE,
    model TEXT NOT NULL, vec BLOB NOT NULL)`);
  const pending=db.prepare(`SELECT id,topic,note FROM memory m WHERE NOT EXISTS
    (SELECT 1 FROM multilingual_embedding e WHERE e.id=m.id AND e.model=?)`);
  const put=db.prepare(`INSERT OR REPLACE INTO multilingual_embedding
    SELECT id,?,? FROM memory WHERE id=? AND topic=? AND note=?`);
  const rows=db.prepare('SELECT id,vec FROM multilingual_embedding WHERE model=?');
  async function refresh(){
    for(const {id,topic,note} of pending.all(version)){
      const vectors=[];
      for(const text of [topic+'。'+note,...passages(topic,note)]){
        const v=await encode(text);
        vectors.push(Buffer.from(v.buffer,v.byteOffset,v.byteLength));
      }
      put.run(version,Buffer.concat(vectors),id,topic,note);
    }
  }
  function read(){
    const vectors=new Map();
    for(const {id,vec} of rows.all(version)){
      const parts=[],v=new Float32Array(vec.slice().buffer);
      for(let i=0;i<v.length;i+=384)parts.push(v.subarray(i,i+384));
      vectors.set(id,parts);
    }
    return vectors;
  }
  return {refresh,read};
}
