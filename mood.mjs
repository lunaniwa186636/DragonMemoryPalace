// 纯计算层。时间由调用方传入，测试和实验页可以直接快进。
export const HOUR = 3_600_000;
export const HALF_LIFE = { pleasure: 2, energy: 1 }; // 单位为小时
export const events = {
  success: { label:'测试通过了', pleasure:0.40, energy:0.24 },
  thanks:  { label:'谢谢姐姐',   pleasure:0.20, energy:0.02 },
  puzzle:  { label:'我卡住了',   pleasure:-0.16, energy:0.16 },
  pause:   { label:'休息一下',   pleasure:0.04, energy:-0.30 }
};

// 只匹配完整的短句。不会把代码、引用中的台词或否定句当成事件。
export function detectEvent(prompt) {
  if (typeof prompt !== 'string' || prompt.length > 40) return null;
  const s = prompt.normalize('NFKC').trim().replace(/[!。~]+$/u,'');
  if (/^(?:太好了,?\s*)?(?:测试(?:全部|都)?通过了|终于跑通了|成功了)$/u.test(s)) return 'success';
  if (/^(?:龙?姐姐,?\s*)?(?:谢谢|谢谢你|谢谢姐姐|谢谢龙姐姐|辛苦了)(?:呀|啦|哦)?$/u.test(s)) return 'thanks';
  if (/^(?:我(?:又)?卡住了|测试失败了|还是没跑通)$/u.test(s)) return 'puzzle';
  if (/^(?:我们)?(?:先)?休息一下(?:吧)?$/u.test(s)) return 'pause';
  return null;
}

export function neutral(at) {
  return {pleasure:0, energy:0.5, at};
}

const clamp = (value, min, max) => Math.max(min,Math.min(max,value));

export function advance(state, now, event = null) {
  if (!Number.isFinite(now) || !Number.isFinite(state.at) ||
      !Number.isFinite(state.pleasure) || !Number.isFinite(state.energy))
    throw Error('心境与时间需要有限数值');
  if (event !== null && !Object.hasOwn(events,event)) throw Error('未知心境事件');
  // 系统时钟被拨回时，不能把旧状态放大。
  const at = Math.max(state.at, now);
  const hours = (at - state.at) / HOUR;
  const delta = event === null ? {pleasure:0,energy:0} : events[event];
  const pleasure = state.pleasure * 0.5 ** (hours / HALF_LIFE.pleasure);
  const energy = 0.5 + (state.energy - 0.5) * 0.5 ** (hours / HALF_LIFE.energy);
  return {
    pleasure:clamp(pleasure + delta.pleasure,-1,1),
    energy:clamp(energy + delta.energy,0,1),
    at
  };
}

// 标签只是对输出语气的建议，不对用户的情绪作推断。
export function describe({pleasure,energy}) {
  if (pleasure <= -0.1) return {label:'专注',tone:'放慢讲解，一次只拆解一个难点。'};
  if (energy < 0.36) return {label:'舒缓',tone:'用短句，给对方留出思考空间。'};
  if (energy >= 0.64 && pleasure >= 0.15) return {label:'雀跃',tone:'语气可以明快一些，重点仍放在当前任务上。'};
  if (pleasure >= 0.1) return {label:'轻松',tone:'用温和、轻快的语气交流。'};
  if (energy >= 0.64) return {label:'投入',tone:'围绕眼前任务给出明确的小步骤。'};
  return {label:'平静',tone:''};
}

// 即时事件可以覆盖累计语气，但不改写坐标。服务和实验室共用此函数。
export function replyTone(state,event = null) {
  if (event === 'success') return '可以简短庆祝进展，再说明下一步。';
  if (event === 'puzzle') return '先帮忙定位卡点，按步骤排查。';
  if (event === 'pause') return '尊重暂停，简短回应。';
  return describe(state).tone;
}
