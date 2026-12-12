// A question links to an earlier message. Only a reply resolves a question.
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
    if (!parent || (r.kind === 'reply' && (parent.kind === 'reply' || parent.from === r.from)))
      return null;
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
  const pending = questions.filter((x) => !x.replies.length).map((x) => x.id);
  const closed = root.kind === 'handoff' && root.replies.length > 0;
  const remaining = Math.max(0, MAX_QUESTIONS - questions.length);
  let development = 'discussion';
  if (root.kind === 'handoff') {
    const has = (name) => fs.existsSync(fileFlag(p, root.id, name));
    development = closed
      ? 'closed'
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
export function decision(p, id, action) {
  const t = thread(p, id);
  check(
    id === t.root && t.records[0].kind === 'handoff' && t.records[0].from !== p.me,
    '仅接收方可对原交接编号确认。'
  );
  check(!t.pending.length, '有未回答的问题，请先等待直接答复。');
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
