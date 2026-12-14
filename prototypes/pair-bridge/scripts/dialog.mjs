// A question links to an earlier message. 收到答复不等于问题解决：
// 只有提问方对当前答复显式确认解决（resolve）才解除阻塞；
// 交接回执只表示提交了结果，约定验收人确认（accept）后才结束。
import fs from 'node:fs';
import path from 'node:path';
import { check, loadAll, publish, isId } from './store.mjs';

const MAX_QUESTIONS = 6;
export function rootOf(rows, r) {
  const visited = new Set();
  while (r?.ref) {
    if (visited.has(r.id)) return null;
    visited.add(r.id);
    const parent = rows.find((x) => x.id === r.ref);
    if (!parent) return null;
    if (r.kind === 'reply' && (parent.kind === 'reply' || parent.from === r.from)) return null;
    if (r.kind === 'resolve' && (parent.kind !== 'reply' || parent.from === r.from)) return null;
    if (r.kind === 'accept' && parent.kind !== 'handoff') return null;
    r = parent;
  }
  return r || null;
}
export function policy(p, mode, minutes) {
  const file = path.join(p.dir, 'review-mode.json');
  if (mode !== undefined) {
    const n = Number(minutes);
    check(
      (mode === 'manual' && minutes === undefined) ||
        (mode === 'auto' && Number.isInteger(n) && n >= 1 && n <= 480),
      '使用 policy manual 或 policy auto 分钟数（1 到 480）。'
    );
    fs.writeFileSync(
      file,
      JSON.stringify({ until: mode === 'auto' ? Date.now() + n * 60000 : 0 }),
      { mode: 0o600 }
    );
  }
  const until = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).until : 0;
  return Number.isFinite(until) && until > Date.now()
    ? { mode: 'auto', until: new Date(until).toISOString() }
    : { mode: 'manual' };
}
const fileFlag = (p, id, name) => {
  check(isId(id), '交接编号无效。');
  return path.join(p.dir, id + '.' + name);
};
export function thread(p, id) {
  const { rows } = loadAll(p);
  const root = rootOf(
    rows,
    rows.find((x) => x.id === id)
  );
  check(root, '消息链不完整，请等同步或核对编号。');
  const records = rows.filter((r) => rootOf(rows, r)?.id === root.id);
  const questions = records.filter((x) => x.kind === 'question');
  const resolutions = records.filter((x) => x.kind === 'resolve');
  // 只有提问方针对当前（最新）答复的确认才解除阻塞。
  const latestReply = (q) => (q.replies.length ? q.replies[q.replies.length - 1] : null);
  const resolved = (q) => {
    const latest = latestReply(q);
    return resolutions.some(
      (x) =>
        x.from === q.from &&
        x.ref === latest &&
        rows.find((r) => r.id === x.ref)?.ref === q.id
    );
  };
  const pending = questions.filter((x) => !resolved(x)).map((x) => x.id);
  const accepted =
    root.kind === 'handoff' &&
    records.some((x) => x.kind === 'accept' && x.ref === root.id && x.from === root.from);
  const resultReported = root.kind === 'handoff' && root.replies.length > 0;
  const remaining = Math.max(0, MAX_QUESTIONS - questions.length);
  let development = 'discussion';
  if (root.kind === 'handoff') {
    const has = (name) => fs.existsSync(fileFlag(p, root.id, name));
    development = accepted
      ? 'closed'
      : resultReported
      ? 'awaiting_acceptance'
      : pending.length
      ? 'unanswered'
      : root.from === p.me
      ? 'with_peer'
      : has('started')
      ? 'started'
      : has('approved') || policy(p).mode === 'auto'
      ? 'may_start'
      : 'needs_confirmation';
  }
  return {
    root: root.id,
    development,
    pending,
    remaining,
    records: [root, ...records.filter((r) => r.id !== root.id)],
  };
}
export function question(p, parent, source) {
  const t = thread(p, parent);
  check(t.development !== 'closed', '该交接已结束。');
  check(t.remaining > 0, '本次交接已达 6 个关联问题，请交由双方确认。');
  const prev = t.records.find((r) => r.id === parent);
  check(
    !(prev.kind === 'reply' && prev.ref === t.root && t.records[0].kind === 'handoff'),
    '交接已结束。'
  );
  const posted = publish(p, source, parent, 'question');
  return { ...posted, root: t.root, remaining: t.remaining - 1 };
}
// 提问方对当前答复确认解决；答复方不能替提问方解除阻塞。
export function resolve(p, answerId, source = ['--text', '确认解决']) {
  check(isId(answerId), '答复编号无效。');
  const { rows } = loadAll(p);
  const answer = rows.find((x) => x.id === answerId);
  check(answer && answer.kind === 'reply', '请指定对方的一条答复编号。');
  const q = rows.find((x) => x.id === answer.ref);
  check(q && q.kind === 'question', '该答复不属于某个问题。');
  check(q.from === p.me, '只有提问方能确认解决自己提出的问题。');
  const replies = q.replies.map((rid) => rows.find((x) => x.id === rid));
  const latest = replies[replies.length - 1];
  check(latest && latest.id === answerId, '只能确认当前答复，追问后用新答复确认。');
  const existing = rows.find(
    (x) =>
      x.kind === 'resolve' &&
      x.from === p.me &&
      rows.find((r) => r.id === x.ref)?.ref === q.id
  );
  if (existing) {
    check(existing.ref === answerId, '该问题已确认过其他答复。');
    return { resolved: q.id, answer: answerId, already: true };
  }
  const posted = publish(p, source, answerId, 'resolve');
  return { resolved: q.id, answer: answerId, writtenLocally: posted.writtenLocally };
}
export function decision(p, id, action) {
  const t = thread(p, id);
  if (action === 'accept') {
    // 验收人默认是交接发起方；提交结果后仍需显式验收，归档关闭另成一步。
    check(
      id === t.root && t.records[0].kind === 'handoff' && t.records[0].from === p.me,
      '仅交接发起方可确认验收。'
    );
    check(t.development === 'awaiting_acceptance', '当前没有待验收的结果。');
    check(!t.pending.length, '仍有未解决的问题，请先确认或关闭。');
    publish(p, ['--text', '验收通过，结束本次交接'], id, 'accept');
    return { id, development: thread(p, id).development };
  }
  check(
    id === t.root && t.records[0].kind === 'handoff' && t.records[0].from !== p.me,
    '仅接收方可对原交接编号确认。'
  );
  check(!t.pending.length, '有未解决的问题，请先等待直接答复并由提问方确认解决。');
  check(t.development !== 'closed', '该交接已经结束。');
  if (action === 'start')
    check(['may_start', 'started'].includes(t.development), '需要接收方在本机确认后才能开始。');
  else check(action === 'approve', '未知操作。');
  const f = fileFlag(p, id, action === 'start' ? 'started' : 'approved');
  if (!fs.existsSync(f))
    fs.writeFileSync(f, JSON.stringify({ id, time: new Date().toISOString() }), {
      flag: 'wx',
      mode: 0o600,
    });
  return { id, development: thread(p, id).development };
}
