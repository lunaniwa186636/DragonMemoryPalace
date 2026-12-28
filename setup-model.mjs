import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

async function install(dir,base,manifest){
  const digest = bytes => createHash('sha256').update(bytes).digest('hex');
  mkdirSync(dir,{recursive:true});
  for (const [path,hash] of Object.entries(manifest)) {
    const file = new URL(path.split('/').at(-1),dir);
    if (!existsSync(file)) {
      const response = await fetch(base+path,
        {signal:AbortSignal.timeout(300000)});
      if (!response.ok) throw Error(path+' HTTP '+response.status);
      const bytes = Buffer.from(await response.arrayBuffer());
      if (digest(bytes)!==hash) throw Error('校验失败 '+path);
      writeFileSync(file,bytes,{flag:'wx'});
    }
    if (digest(readFileSync(file))!==hash) throw Error('本地文件不匹配 '+path);
    console.log('已核验',path);
  }
}
const base="https://www.modelscope.cn/models/Xenova/";
await install(new URL('./models/clip/',import.meta.url),base+'clip-vit-base-patch32/resolve/master/',{
  'onnx/vision_model_quantized.onnx':'583fd1110a514667812fee7d684952aaf82a99b959760c8d7dca7e0ab9839299',
  'onnx/text_model_quantized.onnx':'73baab855d406190da9faa498cfedf65f15cf309f4cc7385b7b032e6d08e5c3a',
  'tokenizer.json':'f7f3b7af117d467b58374797691a6438d3e6b9e9cef800dfd5dced7f697a90cd',
  'tokenizer_config.json':'60ba2912bc6344c94bc16bbdec27fa1209409167b6f2fdf3cfe9e65462ea3967',
  'preprocessor_config.json':'6f638fb9401a6d6296feff533ee7efe657b787c49f954f82f5906b36ef2a1b1f'
});
const dir = new URL('./models/bge-small-zh/', import.meta.url);
const manifest = {
  'onnx/model_quantized.onnx':'15b717c382bcb518ba457b93ea6850ede7f4f1cd8937454aa06972366cd19bcc',
  'tokenizer.json':'48cea5d44424912a6fd1ea647bf4fe50b55ab8b1e5879c3275f80e339e8fae26',
  'tokenizer_config.json':'e6f3b96db926a37d4039995fbf5ad17de158dfb8f6343d607e4dbaad18d75f5a'
};
await install(dir,base+'bge-small-zh-v1.5/resolve/master/',manifest);
await install(new URL('./models/multilingual/',import.meta.url),
  base+'paraphrase-multilingual-MiniLM-L12-v2/resolve/master/',{
  'onnx/model_quantized.onnx':'66fc00f5f29afcaff34092e1bdd20008ca3918265a82fb9695a551e510cc4ebc',
  'tokenizer.json':'b60b6b43406a48bf3638526314f3d232d97058bc93472ff2de930d43686fa441',
  'tokenizer_config.json':'3f5961b9ac86288cccdb97f32fb848d6187c78e1603958c53f3ea1f296b7d8a2'
});
