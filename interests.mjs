// 词典里的第一项是标准名称，后面是会合并到同一条记忆的别名。
// 只用这里的常量生成记忆，绝不截取「我喜欢」后面的任意文字。
const groups = [
  ['音乐', '听', '爵士乐|爵士|jazz 钢琴曲|钢琴音乐 古典音乐|古典乐 轻音乐 电子音乐|电音 摇滚乐|摇滚 流行音乐|流行乐 交响乐 纯音乐 游戏原声|游戏原声带 白噪音 雨声 蓝调 民谣 洛菲音乐|lofi|lo-fi'],
  ['画风', '', '8-bit像素风|8bit|8-bit|8位像素风|8bit像素风|8bit像素|8-bit像素 像素风|像素画|像素艺术 复古像素风|复古像素 水彩风|水彩画 二次元|二次元风 西式奇幻风|西幻风|西方奇幻风 赛博朋克|赛博朋克风 蒸汽朋克|蒸汽朋克风 极简风'],
  ['颜色', '', '银白色|银白 银色 白色 黑色 蓝色 浅蓝色 深蓝色 天蓝色 冰蓝色 紫色 淡紫色 粉色|粉红色 红色 绿色 青色 金色 黄色 橙色 黑白配色 蓝白配色'],
  ['饮品', '喝', '咖啡 冰咖啡 美式咖啡|美式 冰美式 拿铁|拿铁咖啡 冰拿铁 卡布奇诺 奶茶 珍珠奶茶 红茶 绿茶 茉莉花茶 乌龙茶 抹茶 茶 热可可 牛奶 豆浆 果汁 橙汁 柠檬茶 气泡水 可乐 无糖可乐 白开水'],
  ['食物', '吃', '草莓 草莓蛋糕 蛋糕 巧克力 冰淇淋|冰激凌 布丁 甜食 甜点|甜品 抹茶蛋糕 苹果 西瓜 芒果 火锅 麻辣火锅 拉面 面条 寿司 披萨|比萨 炸鸡 烤肉 饺子 包子 油条 米饭 咖喱'],
  ['动物', '', '猫|猫猫|猫咪|小猫 狗|狗狗|小狗 兔子|小兔子 狐狸|小狐狸 熊猫 海豚 龙|巨龙 银龙|银白色的龙'],
  ['角色', '', '银白色的龙姐姐|银龙姐姐'],
  ['爱好', '', '画画|绘画 旅行|旅游 写代码|编程 写作 阅读|看书 摄影|拍照 观星|看星星 弹钢琴 作曲|写曲子 建模|3d建模 做游戏|游戏开发 玩游戏 游泳 跑步 骑行 散步 登山|爬山'],
  ['读物', '看', '科幻小说 奇幻小说 推理小说 小说 漫画 历史书'],
  ['游戏', '玩', '角色扮演游戏|rpg 沙盒游戏 独立游戏 策略游戏 音乐游戏|音游 解谜游戏 像素游戏 模拟经营游戏']
];
const lookup = new Map();
const templates = new Map();
for (const [category,verb,items] of groups) {
  for (const item of items.split(' ')) {
    const names = item.split('|'), value = names[0];
    for (const name of names) {
      const key = name.toLowerCase();
      const topic = category+'喜好 · '+value;
      const entry = {topic,note:'喜欢'+verb+value+'。'};
      templates.set(topic, entry.note);
      if(verb)templates.set(category+'习惯 · '+value,'平时常'+verb+value+'。');
      lookup.set(key,entry);
      if (verb) lookup.set(verb+key,entry);
      if (category==='画风') lookup.set(key+(key.endsWith('风')?'格':'风格'),entry);
    }
  }
}

// “常喝”只说明习惯，不能推断喜欢。只接收固定词典中的动作与对象。
export function habit(text){
  const m=/^(?:最近)?(?:我|小妹|妹妹)(?:最近)?(?:平时|一直|每天|每晚|每周|经常|常常|总是|通常|习惯)(?:早上|早晨|中午|下午|晚上|睡前|起床后)?(?:都|会|要|都会|在|都在|常常|经常|喜欢)?([喝听吃看玩].+)$/u.exec(text);
  if(!m)return;
  const entry=lookup.get(m[1].toLowerCase());
  if(!entry)return;
  const topic=entry.topic.replace('喜好 · ','习惯 · '),note=templates.get(topic);
  if(note)return {topic,note};
}

// 仅用于识别已有的记忆。单次选择不自动生成新偏好。
export function mentions(text){
  const topics=new Set();
  for(const clause of text.split(/[,。!、]|还有|以及|和|一边|边/u)){
    const name=clause.replace(/^(?:姐姐|龙姐姐|我|我们|小妹|妹妹|最近|还是|平时|每天|早上|早晨|中午|下午|晚上|睡前|起床后|经常|常常|总是|通常|习惯|今天|现在|刚刚|刚|又|还|也|想|继续|正在|在|都|会|最|特别|很|喜欢|爱|来点|来杯|选了|选|点了|去|给我|帮我|放点|来一杯|再来)+/u,'')
      .replace(/^([吃喝听看玩])(?:了一杯|了一首|了点|了杯|一杯|一首|几首|了|着|点)?/u,'$1')
      .replace(/[了呀啊啦吧呢哦~]+$/u,'');
    const entry=lookup.get(name.toLowerCase());
    if(!entry)continue;
    topics.add(entry.topic);
    topics.add(entry.topic.replace('喜好 · ','习惯 · '));
  }
  return topics;
}

export function interest(body) {
  const m = /^(?:其实)?(?:我|妹妹|小妹)(?:平时|一直|一向|通常|最|特别|很|超|非常|真的|比较|好|超级|更|也){0,3}(?:喜欢|爱|偏爱|偏好)(.+)$/u.exec(body);
  if (!m) return;
  const pieces = m[1].toLowerCase().split(/,?还有|,?以及|和|、|,也喜欢|,也爱/u);
  if (pieces.length > 4) return;
  const notes = new Map();
  for (const piece of pieces) {
    const entry = lookup.get(piece);
    if (!entry) return; // 整句匹配失败，连前半句也不写入。
    notes.set(entry.topic,entry);
  }
  return [...notes.values()];
}

// 只向钩子回传经词典复核的固定值，用户编辑过的自由文本仍需通过 recall 核对。
export function knownNote(row) {
  const template = templates.get(row.topic);
  return template===row.note ? template : undefined;
}

export const subjects = [
  [/听什么|听点|歌单|音乐|曲子|听歌|哪首歌|什么歌/u,'音乐'],
  [/画风|美术风格|绘画风格|视觉风格/u,'画风'],
  [/颜色|配色/u,'颜色'], [/喝什么|喝点|饮料|饮品/u,'饮品'],
  [/吃什么|吃点|食物|美食|甜点|甜品/u,'食物'], [/动物|宠物/u,'动物'],
  [/爱好|兴趣/u,'爱好'], [/看什么书|读物|哪本书/u,'读物'], [/玩什么|游戏/u,'游戏']
];
