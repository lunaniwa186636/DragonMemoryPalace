import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const directory = new URL('./models/bge-small-zh/', import.meta.url);
const config = name => JSON.parse(readFileSync(new URL(name, directory), 'utf8'));
export const modelId = 'bge-small-zh-v1.5-q8-15b717c3-cls-v1';

export async function loadEncoder() {
  const { Tokenizer } = await import('@huggingface/tokenizers');
  const ort = await import('onnxruntime-node');
  const tokenizer = new Tokenizer(config('tokenizer.json'), config('tokenizer_config.json'));
  const model = await ort.InferenceSession.create(
    fileURLToPath(new URL('model_quantized.onnx', directory)),
    {executionProviders: ['cpu'], intraOpNumThreads: 2, interOpNumThreads: 1}
  );
  return async text => {
    const {ids} = tokenizer.encode(text);
    if (ids.length > 512) ids.splice(511,ids.length-512);
    const inputs = {};
    for (const name of model.inputNames) {
      const values = name === 'input_ids' ? ids :
        Array(ids.length).fill(name === 'attention_mask' ? 1 : 0);
      inputs[name] = new ort.Tensor('int64',BigInt64Array.from(values, BigInt),[1,ids.length]);
    }
    const outputs = await model.run(inputs);
    const hidden = outputs.last_hidden_state;
    if (hidden?.dims[2] !== 512) throw Error('模型输出大小不符');
    const cls = hidden.data.slice(0,512);
    const norm = Math.hypot(...cls);
    if (!Number.isFinite(norm) || norm === 0) throw Error('无效的向量');
    return cls.map(value => value/norm);
  };
}

export function cosine(a,b) {
  if (a.length !== b.length) throw Error('向量维度不一致');
  let sum = 0;
  for (let i=0; i<a.length; i++) sum += a[i]*b[i];
  return Math.min(1, Math.max(-1, sum));
}
