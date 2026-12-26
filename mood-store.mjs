import { advance, neutral, describe } from './mood.mjs';

export function openMood(db, clock = Date.now) {
  // 一个记忆库共享一行模拟心境。无原文、无事件历史，不更改已有记忆表。
  db.exec(`CREATE TABLE IF NOT EXISTS mood(
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    pleasure REAL NOT NULL CHECK(pleasure BETWEEN -1 AND 1),
    energy REAL NOT NULL CHECK(energy BETWEEN 0 AND 1),
    at INTEGER NOT NULL
  )`);
  const select = db.prepare('SELECT pleasure,energy,at FROM mood WHERE singleton=1');
  const upsert = db.prepare(`INSERT INTO mood(singleton,pleasure,energy,at)
    VALUES(1,?,?,?) ON CONFLICT(singleton) DO UPDATE SET
    pleasure=excluded.pleasure, energy=excluded.energy, at=excluded.at`);

  // 查看不写库，反复查看不会改变下一次计算的结果。
  function read() {
    const now = clock();
    return advance(select.get() ?? neutral(now),now);
  }
  function apply(event) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const now = clock();
      const next = advance(select.get() ?? neutral(now),now,event);
      upsert.run(next.pleasure,next.energy,next.at);
      db.exec('COMMIT');
      return next;
    } catch (err) { db.exec('ROLLBACK'); throw err; }
  }
  function reset() {
    db.prepare('DELETE FROM mood WHERE singleton=1').run();
    return neutral(clock());
  }
  return {read,apply,reset};
}

// 只在展示时取小数，内部保留全部精度。
export function snapshot(state) {
  return {simulated:true, ...describe(state),
    pleasure:Number(state.pleasure.toFixed(4)),
    energy:Number(state.energy.toFixed(4)),
    asOf:new Date(state.at).toISOString()};
}
