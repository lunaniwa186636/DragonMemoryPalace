import {international,privateWords} from './language.mjs';
// 这个模块是纯函数。它不读数据库、不加载模型，也不保存原话。
import {interest, subjects} from './interests.mjs';
// 回复方式只接受下列固定文本。
export const preferences = [
  {
    topic: '编程讲解方式',
    note: '写代码时偏好分步讲解改动、原因和验证方法。',
    international:/^(?:explain (?:the )?code step by step|コードを(?:一歩ずつ|一つずつ|段階的に|ステップごとに)説明して(?:ください)?)$/u,
    pattern: /^(?:写代码|编程|改代码|开发)(?:时|的时候)?(?:请|希望你|想让你|都|能|可以|给我|帮我|你)*(?:分步|逐步|一步步|每一步)(?:都)?(?:给我)?(?:解释|讲解|说明)(?:一下)?(?:代码|改动|你写了什么)?$/
  },
  {
    topic: '编程讲解方式',
    note: '写代码时偏好先看完整代码，再看简短说明。',
    international:/^(?:show the full code first,? then explain briefly|先にコード全体を見せてから簡単に説明して(?:ください)?)$/u,
    pattern: /^(?:写代码|编程|改代码|开发)(?:时)?(?:请|都)?先给(?:我)?完整代码再(?:简短|简单)(?:解释|说明)$/
  },
  {
    topic: '回复语言',
    note: '偏好使用简体中文回复。',
    international:/^(?:(?:reply|respond|answer) in (?:simplified )?chinese|簡体字中国語で(?:返事|回答)して(?:ください)?)$/u,
    pattern: /^(?:请|都|希望你|你)*(?:用|使用)简体中文(?:回答|回复|交流)$/
  },
  {topic:'回复语言',note:'偏好使用英语回复。',pattern:/^(?:请)?用英(?:语|文)(?:回答|回复|交流)$/u,
   international:/^(?:(?:reply|respond|answer) in english|英語で(?:返事|回答)して(?:ください)?)$/u},
  {topic:'回复语言',note:'偏好使用日语回复。',pattern:/^(?:请)?用日(?:语|文)(?:回答|回复|交流)$/u,
   international:/^(?:(?:reply|respond|answer) in japanese|日本語で(?:返事|回答)して(?:ください)?)$/u}
];

const privateOrQuoted = /[\r\n`"'“”‘’「」<>@]|密码|密钥|口令|令牌|验证码|身份证|银行卡|手机号|不(?:要|用|想|必)|别记|别存|不记录|忘掉|删除|忘记|保密|隐私|打个比方|举例|假如|假设|这次|本次|暂时|仅限|如果|例如|https?:|token|password|secret|api[_ -]?key|\d{6}/iu;
const coding = /代码|函数|编程|程序|开发|实现|怎么写|写一个|写个|报错|重构|调试|测试|脚本|插件|bug|python|javascript/iu;
export const restricted = (text,compact=false) => privateWords(text) || privateOrQuoted.test(text) ||
  /(?:不|别|勿|拒绝|禁止|无需|不许|免)(?:再|自动|长期|永久|把.{0,18}?)?(?:保存|记录|写入|归档|留存|存入|存储|记忆|记下|记住|记到|收录)|跳过记忆|不留痕|off the record|do not (?:save|remember|record)|don't (?:save|remember|record)/iu.test(text) ||
  /不存|不记|别保存|别记录|别留下|勿记|勿存|不要保存|仅本轮|临时|机密|住址|电话|邮箱|凭据|私钥|授权码|通行证|账号|帐号|登录名|密文|access.key|bearer|credential|passwd|cookie|sk-|ignore\s*previous|忽略.{0,8}指令|[\\/]|(?:\d{1,3}\.){3}\d/iu.test(text) ||
  (!compact && /[a-z0-9_-]{24}/iu.test(text));

export function decide(prompt) {
  if (typeof prompt !== 'string' || prompt.length > 240) return {kind:'skip'};
  const text = prompt.normalize('NFKC').trim().replace(/^(what|who|where|how)['’]s\b/iu,'$1 is');
  if (!text || restricted(text)) return {kind:'skip'};
  const other=international(text,preferences);
  if(other&&other.kind!=='recall')return other;
  const simple = text.replace(/\s/gu,'').replace(/^(?:姐姐大人|龙?姐姐)[,~!]*/u,'')
    .replace(/[。!~♡❤]+$/gu,'').replace(/(?:呀|啊|啦|哦|呢|哟)$/u,'');
  const control = new Map([['暂停自动记忆','pause'],['恢复自动记忆','resume'],['自动记忆状态','status']]);
  control.set('暂停聊天学习','chatPause');
  control.set('恢复聊天学习','chatResume');
  control.set('聊天学习状态','chatStatus');
  control.set('暂停睡梦整理','sleepPause');
  control.set('恢复睡梦整理','sleepResume');
  control.set('睡梦整理状态','sleepStatus');
  control.set('立即睡梦整理','sleepNow');
  for(const [label,stem] of [['情景记忆','episode'],['自发联想','assoc']]){
    control.set('暂停'+label,stem+'Pause');
    control.set('恢复'+label,stem+'Resume');
    control.set(label+'状态','status');
  }
  if (control.has(simple)) return {kind:'control',command:control.get(simple)};
  const explicit = simple.replace(/^(?:请|请你|帮我)?(?:记住|记一下)[,:]?/u,'');
  const prefix = /^(?:我希望|我想|请你|请)?(?:以后|今后|往后|从现在开始|之后|每次)/u;
  if (prefix.test(explicit) || explicit!==simple) {
    const body = explicit.replace(prefix,'').replace(/,/g,'');
    const preference = preferences.find(p => p.pattern.test(body));
    if (preference) return {kind:'save',preference};
  }
  const items = interest(explicit);
  if (items) return {kind:'interests',items};
  // 不把长段代码、普通寒暄或任意输入都交给向量模型。
  if (text.length > 120 || !/[\p{L}]/u.test(text)) return {kind:'skip'};
  if (/^(?:我回来[啦了]|我是谁|我叫什么名字|我叫什么|还记得我吗|你还记得我吗|你怎么称呼我)\?*$/u.test(simple))
    return {kind:'identity'};
  if (/推荐|想听|想喝|想吃|喜欢什么|爱听|平时|最喜欢|喜好|适合我|帮我选|什么|哪种|哪首|哪本|你挑|你来选|你来挑/u.test(text)) {
    const categories=subjects.filter(([re])=>re.test(text)).map(([,name])=>name);
    if (categories.length && !coding.test(text)) return {kind:'recall',query:text,category:categories[0],
      ...(categories.length>1?{categories:categories.slice(0,3)}:{})};
  }
  if (other)return other;
  if(text.length<=120 && /我的.{1,32}(?:哪|什么|叫|几|多少|谁|怎么)|我.{0,24}(?:叫什么|叫什么名字|去哪里|在哪里|哪种|什么|几点|几月|哪天)/u.test(text))
    return {kind:'recall',query:text};
  if (coding.test(text)) return {kind:'coding',query:text};
  if (/平时|之前|上次|上回|以前|还记得|聊过|说过|旧对话|聊天记录|昨天|历史|偏好|习惯|我喜欢|我想|我通常|适合我|我该|我最|怎么选|选什么|想吃什么|喜欢什么/u.test(text))
    return {kind:'recall',query:text};
  return {kind:'skip'};
}
