import {fileURLToPath} from 'node:url';
import {readFileSync} from 'node:fs';
import {cosine} from './semantic.mjs';

const directory=new URL('./models/clip/',import.meta.url);
export const visionId='clip-vit-base-patch32-q8-583fd111';
const unit=v=>{
  const n=Math.hypot(...v);
  if(!Number.isFinite(n)||n===0||v.length!==512)throw Error('图片向量无效');
  return Float32Array.from(v,x=>x/n);
};
let vision,text;
async function model(kind){
  const ort=await import('onnxruntime-node');
  const path=fileURLToPath(new URL(kind+'_model_quantized.onnx',directory));
  const session=await ort.InferenceSession.create(path,{intraOpNumThreads:2,interOpNumThreads:1,executionProviders:['cpu']});
  return {ort,session};
}
async function textEncoder(){
  const {Tokenizer}=await import('@huggingface/tokenizers');
  const json=f=>JSON.parse(readFileSync(new URL(f,directory),'utf8'));
  const t=new Tokenizer(json('tokenizer.json'),json('tokenizer_config.json'));
  const {ort,session}=await model('text');
  return async q=>{
    const {ids}=t.encode(q);
    if(ids.length>77)ids.splice(76,ids.length-77);
    const input_ids=new ort.Tensor('int64',BigInt64Array.from(ids,BigInt),[1,ids.length]);
    return unit((await session.run({input_ids})).text_embeds.data);
  };
}
export async function textVisual(q){
  text??=textEncoder().catch(e=>{text=null;throw e});
  return (await text)(q);
}
// 零样本候选仅用于检索，不能断言图中人物身份或经历。
const concepts='兔子:rabbit 猫:cat 狗:dog 狐狸:fox 龙:dragon 鸟:bird 鱼:fish 花:flowers 树:tree 伞:umbrella 书:book 电脑:computer 杯子:cup 灯塔:lighthouse 城堡:castle 房屋:house 汽车:car 公交车:bus 火车:train 船:boat 月亮:moon 星星:stars 雨:rain 雪:snow 海边:beach 海洋:ocean 森林:forest 河流:river 高山:mountains 云:clouds 城市:city 天空:sky 夜空:night-sky 日落:sunset 画室:studio 景色:landscape 人像:portrait 食物:food 界面:screenshot 图表:diagram 文档:document 素描:sketch 水彩:watercolor 像素画:pixel-art 插画:illustration 照片:photograph 图标:icon'.split(' ').map(x=>x.split(':'));
let labels;
async function tags(v){
  labels??=(async()=>{
    const out=[];
    for(const [zh,en] of concepts)out.push([zh,await textVisual('a picture of '+en.replaceAll('-',' '))]);
    return out;
  })().catch(e=>{labels=null;throw e});
  const ranked=(await labels).map(([k,t])=>[k,cosine(v,t)]).sort((a,b)=>b[1]-a[1]);
  return ranked.filter(([,s])=>s>=0.215&&s>=ranked[0][1]-0.025).slice(0,4).map(([k])=>k);
}
// 在交给解码器前限制尺寸。只允许静态栅格格式，不加载 SVG、网络引用和任意路径。
function dimensions(b,ext){
  if(ext==='png'&&b.subarray(0,8).toString('hex')==='89504e470d0a1a0a'&&b.toString('ascii',12,16)==='IHDR')
    return [b.readUInt32BE(16),b.readUInt32BE(20)];
  if(['jpg','jpeg'].includes(ext)&&b.readUInt16BE(0)===0xffd8){
    let i=2;
    while(i+9<b.length&&b[i]===255){
      while(b[i]===255)i++;
      const mark=b[i++],len=b.readUInt16BE(i);
      if(mark>=192&&mark<=195)return [b.readUInt16BE(i+5),b.readUInt16BE(i+3)];
      if(len<2||mark===218)break;i+=len;
    }
  }
  if(ext==='webp'&&b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WEBP'){
    const f=b.toString('ascii',12,16);
    if(f==='VP8X'&&!(b[20]&2))return [1+b.readUIntLE(24,3),1+b.readUIntLE(27,3)];
    if(f==='VP8 ')return [b.readUInt16LE(26)&16383,b.readUInt16LE(28)&16383];
    if(f==='VP8L'){const v=b.readUInt32LE(21);return [1+(v&16383),1+((v>>>14)&16383)]}
  }
  throw Error('请使用有效的 PNG、JPEG 或静态 WebP');
}
export async function picture(b,ext){
  const [w,h]=dimensions(b,ext);
  if(!w||!h||w*h>24000000||Math.max(w,h)>16384)throw Error('请将图片缩小到 2400 万像素以内，长边至多 16384');
  const {createCanvas,loadImage}=await import('@napi-rs/canvas');
  const img=await loadImage(b);
  const width=img.width,height=img.height,ratio=Math.min(1,720/Math.max(width,height));
  const thumb=createCanvas(Math.max(1,Math.round(width*ratio)),Math.max(1,Math.round(height*ratio)));
  const tc=thumb.getContext('2d');tc.fillStyle='white';tc.fillRect(0,0,thumb.width,thumb.height);
  tc.drawImage(img,0,0,thumb.width,thumb.height);
  const cv=createCanvas(224,224),c=cv.getContext('2d'),scale=224/Math.min(width,height);
  c.fillStyle='white';c.fillRect(0,0,224,224);c.imageSmoothingQuality='high';
  c.drawImage(img,(224-width*scale)/2,(224-height*scale)/2,width*scale,height*scale);
  const rgba=c.getImageData(0,0,224,224).data;
  const mean=[.48145466,.4578275,.40821073],std=[.26862954,.26130258,.27577711];
  const n=224*224,x=new Float32Array(n*3);
  for(let k=0;k<3;k++)for(let i=0;i<n;i++)x[k*n+i]=(rgba[i*4+k]/255-mean[k])/std[k];
  vision??=model('vision').catch(e=>{vision=null;throw e});
  const {ort,session}=await vision;
  const vec=unit((await session.run({pixel_values:new ort.Tensor('float32',x,[1,3,224,224])})).image_embeds.data);
  const palette=new Map(),px=tc.getImageData(0,0,thumb.width,thumb.height).data;
  for(let i=0;i<px.length;i+=4*7){
    const bin=(px[i]>>5)*64+(px[i+1]>>5)*8+(px[i+2]>>5);
    const a=palette.get(bin)??[0,0,0,0];
    for(let k=0;k<3;k++)a[k]+=px[i+k];a[3]++;palette.set(bin,a);
  }
  const colors=[...palette.values()].sort((a,b)=>b[3]-a[3]).slice(0,5).map(a=>'#'+a.slice(0,3).map(v=>Math.round(v/a[3]).toString(16).padStart(2,'0')).join(''));
  return {vec,thumb:thumb.toBuffer('image/jpeg',88),meta:{width,height,colors,labels:await tags(vec),model:visionId}};
}
