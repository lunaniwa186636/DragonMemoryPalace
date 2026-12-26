import {aliases} from './vocabulary.mjs';
import {interest,knownNote,subjects} from './interests.mjs';

const dictionary=new Map(), safe=new Map();
const clean=t=>t.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu,' ').replace(/[。.!~]+$/u,'');
const verbs={
  饮品:['drink','飲む','飲みます'],食物:['eat','食べる','食べます'],
  音乐:['listen to','聴く','聴きます'],读物:['read','読む','読みます'],游戏:['play','する','します']
};
for(const [zh,en,ja] of aliases){
  const entry=interest('我喜欢'+zh)?.[0];
  if(!entry)throw Error('未知主题 '+zh);
  const category=entry.topic.split('喜好')[0];
  const item={entry,category,en:en.split('|')[0],ja:ja.split('|')[0]};
  if(!dictionary.has(zh))dictionary.set(zh,item);
  for(const name of [...en.split('|'),...ja.split('|')])dictionary.set(clean(name),item);
  for(const lang of ['en','ja','zh']){
    for(const kind of ['like','habit','rain']){
      const data=template(item,lang,kind);
      if(!data)continue;
      if(!safe.has(data.topic))safe.set(data.topic,new Set());
      safe.get(data.topic).add(data.note);
    }
  }
}
function template({entry,category,en,ja},lang,kind){
  const v=verbs[category];
  if(kind==='habit'){
    if(!v)return;
    const topic=entry.topic.replace('喜好','习惯');
    const note=lang==='en'?'I usually '+v[0]+' '+en+'.':lang==='ja'?'よく'+ja+'を'+v[2]+'。':entry.note.replace(/^喜欢/u,'平时常');
    return {topic,note};
  }
  if(kind==='rain'){
    if(category!=='饮品')return;
    return {topic:'雨天饮品喜好 · '+entry.topic.split(' · ')[1],
      note:lang==='en'?'I like to drink '+en+' on rainy days.':lang==='ja'?'雨の日は'+ja+'を飲むのが好きです。':'雨天'+entry.note};
  }
  return {topic:entry.topic,note:lang==='en'?'I like '+en+'.':lang==='ja'?ja+'が好きです。':entry.note};
}
export const trusted=row=>knownNote(row)||(safe.get(row.topic)?.has(row.note)?row.note:undefined);
export const equivalent=(a,b)=>a.topic===b.topic && (a.note===b.note||!!(trusted(a)&&trusted(b)));

function resolveItem(name,lang,kind,verb){
  const item=dictionary.get(name);
  if(!item || (verb&&!verbs[item.category]?.includes(verb)))return;
  return template(item,lang,kind);
}
const actions={'drinking':'drink','eating':'eat','listening to':'listen to','reading':'read','playing':'play'};
export function likes(prompt){
  const text=clean(prompt).replace(/^(?:(?:please )?remember(?: that)?[:,]? |(?:请)?记住[:,]?|覚えて(?:おいて)?(?:ください)?[:,、]?)/u,'');
  let lang='en',body,kind='like',verb;
  const japanese=text.match(/^(?:私の)?好きな(飲み物|食べ物|色|音楽|動物|本|ゲーム)は(.+?)(?:です|だ)?$/u);
  if(japanese){
    const item=dictionary.get(japanese[2]);
    const category={飲み物:'饮品',食べ物:'食物',色:'颜色',音楽:'音乐',動物:'动物',本:'读物',ゲーム:'游戏'}[japanese[1]];
    if(item?.category===category)return [template(item,'ja','like')];
    return;
  }
  const favorite=text.match(/^my favou?rite (drink|food|music|colou?r|animal|hobby|game|book) is (.+)$/u);
  if(favorite && dictionary.get(favorite[2])?.category!==subjectFor(favorite[1]))return;
  let m=text.match(/^(?:on rainy days,? )?i (?:really |also )?(?:like|love|prefer|enjoy) (.+)$/u)
      ??(favorite&&[text,favorite[2]]);
  if(m){
    body=m[1];
    if(/^on rainy days/u.test(text)||/ on rainy days$/u.test(body)){
      kind='rain';body=body.replace(/ on rainy days$/u,'');
    }
    const a=body.match(/^(to (?:drink|eat|listen to|read|play)|drinking|eating|listening to|reading|playing) (.+)$/u);
    if(a&&!dictionary.has(body)){verb=actions[a[1]]??a[1].slice(3);body=a[2]}
  }else if((m=text.match(/^(?:私は|僕は|わたしは)?(雨の日[には]{1,2})?(?:私は|僕は)?(.+?)(?:を(飲む|食べる|聴く|聞く|する|読む)(?:の|こと))?(?:が|を)(?:とても|一番)?(?:大好き|好き)(?:です|だ)?$/u))){
    lang='ja';body=m[2];verb=m[3]?.replace('聞く','聴く');if(m[1])kind='rain';
    if(verb&&dictionary.has(body+'を'+verb+'こと')){body+='を'+verb+'こと';verb=undefined}
  }else if((m=text.match(/^(?:我(?:最|很)?喜欢(?:在)?(?:雨天|下雨天|下雨时)|(?:在)?(?:雨天|下雨天|下雨时),?我(?:最|很)?喜欢)喝(.+)$/u))){
    lang='zh';body=m[1];kind='rain';
  }else return;
  const pieces=dictionary.has(body)?[body]:lang==='en'?body.split(/,? and |, /u):body.split(/と|、/u);
  if(pieces.length>4)return;
  const items=new Map();
  for(const part of pieces){
    const item=resolveItem(part,lang,kind,verb);
    if(!item)return;
    items.set(item.topic,item);
  }
  return [...items.values()];
}

export function routine(prompt){
  const text=clean(prompt);
  const en=text.match(/^i (?:(usually|often|always|regularly) )?(drink|eat|read|play|listen to) (.+?)( every (?:day|morning|evening|night|week)| daily)?$/u);
  if(en&&(en[1]||en[4]))return resolveItem(en[3],'en','habit',en[2]);
  const ja=text.match(/^(?:私は|僕は)?(?:毎日|毎朝|毎晩|いつも|よく|普段は)(.+?)を(飲む|飲みます|食べる|食べます|聴く|聴きます|聞く|聞きます|読む|読みます|する|します)$/u);
  if(ja)return resolveItem(ja[1],'ja','habit',ja[2].replace('聞','聴'));
}

const controls=new Map();
for(const [target,en,ja] of [['','automatic memory','自動記憶'],['chat','chat learning','チャット学習'],['sleep','dream processing','夢の整理']]){
  for(const [command,word,jp] of [['Pause','pause','停止'],['Resume','resume','再開'],['Status','status','状態']]){
    const value=target?target+command:command.toLowerCase();
    controls.set(word==='status'?en+' status':word+' '+en,value);
    controls.set(ja+(word==='status'?'の':'を')+jp,value);
    if(word!=='status')controls.set(ja+'を'+jp+'して',value);
  }
}
controls.set('自動記憶を一時停止','pause');
controls.set('自動記憶を一時停止して','pause');
controls.set('run dream processing','sleepNow');
controls.set('今すぐ夢を整理','sleepNow');

const noMemory=/\b(?:(?:do not|don['’]?t|never)\s+(?:ever\s+)?(?:save|store|keep|record|remember|learn|memorize|log|retain)|forget (?:this|that|it|what)|off the record|no memory)\b/iu;
const noMemoryJa=/(?:覚え|記憶|記録|保存|学習|メモ|残さ|残し|記さ|記し)(?:ておか|ては|て|し|させ|するのは)?(?:ない|なく|ず|なよ|禁止|ほしくない|欲しくない|だめ|ダメ|いけない|しない|するな|不要)|忘れて|記憶に残さない/u;
export const optOut=s=>noMemory.test(s)||noMemoryJa.test(s.replace(/\s+/gu,''));
export const privateWords=s=>optOut(s)||/内緒|秘密|非公開|パスワード|暗証番号|電話番号|マイナンバー|メールアドレス|個人情報|クレジットカード|認証コード|住所|口座番号|病歴|診断|給与|\b(?:private|confidential|address|passcode|phone number|credit card|bank account|medical record|diagnosis|salary|social security|verification code|private key)\b/iu.test(s);

const categories=[
  [/\b(?:music|songs?|playlist|listen to)\b|音楽|聴き|聴く|曲/, '音乐'],
  [/art style|画風|絵柄/,'画风'],[/colou?r|好きな色|何色/,'颜色'],
  [/\b(?:drinks?|beverages?|drinking)\b|飲み|飲む|飲ん/,'饮品'],
  [/\b(?:eat|food|dessert|eating)\b|食べ|食事/,'食物'],[/animals?|pets?|動物|ペット/,'动物'],
  [/hobbies|hobby|趣味/,'爱好'],[/books?|read|本を|読書/,'读物'],[/games?|ゲーム/,'游戏']
];
export function international(text,prefs){
  const s=clean(text);
  const command=controls.get(s.replace(/^please /u,''));
  if(command)return {kind:'control',command};
  if(/^(?:who am i|what(?: is|’s) my name|do you remember me|私の名前は(?:何ですか|何)?|私(?:のこと)?を覚えて(?:る|いますか)|私は誰(?:ですか)?)\?*$/u.test(s))return {kind:'identity'};
  const pref=s.replace(/^(?:from now on,? |always |please remember (?:that )?|これからは|今後は|以后|今后)/u,'').replace(/^please /u,'');
  if(/^(?:from now on|always |please remember |これからは|今後は|以后|今后)/u.test(s)){
    const preference=prefs.find(p=>p.international?.test(pref));
    if(preference)return {kind:'save',preference};
  }
  const items=likes(s);
  if(items)return {kind:'interests',items};
  if(s.length>120)return;
  if(/\b(?:code|coding|programming|debug|function|implement)\b|コード|プログラム|実装|デバッグ/u.test(s)&&!/\b(?:my|remember|usually|prefer)\b|私|覚え/u.test(s))return {kind:'coding',query:text};
  if(/\b(?:my|mine|remember|last time|previously|used to|do i|did i|have i|should i|recommend|what i|we discussed|we talked|i prefer)\b|私|僕|わたし|覚えて|前回|この前|好きな|何が好き|おすすめ|いつも|普段|何を|どんな|の名前は|何だっけ|どこで|何ですか/u.test(s)){
    const category=categories.find(([pattern])=>pattern.test(s))?.[1];
    return {kind:'recall',query:text,...(category?{category}:{})};
  }
}
export const contextual=s=>/雨天|下雨|rainy|雨の日|morning|毎朝|早上|夜に|evening|晚上/iu.test(s);
export const subjectFor=text=>subjects.find(([re])=>re.test(text))?.[1]??categories.find(([re])=>re.test(clean(text)))?.[1];
