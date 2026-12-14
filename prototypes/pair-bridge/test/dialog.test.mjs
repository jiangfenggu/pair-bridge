import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { init, profile, send, messages, dispatch, bind, seen } from '../scripts/router.mjs';
import { publish } from '../scripts/store.mjs';
import { thread, question, decision, policy, resolve } from '../scripts/dialog.mjs';

function pair(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pair-dialog-'));
  const home = process.env.PAIR_HOME;
  process.env.PAIR_HOME = path.join(dir, 'local');
  t.after(() => {
    if (home === undefined) delete process.env.PAIR_HOME;
    else process.env.PAIR_HOME = home;
    if (
      path.dirname(dir) === path.resolve(os.tmpdir()) &&
      path.basename(dir).startsWith('pair-dialog-')
    )
      fs.rmSync(dir, { recursive: true, force: true });
  });
  const root = path.join(dir, 'share');
  for (const side of ['A', 'B']) fs.mkdirSync(path.join(root, side), { recursive: true });
  init('backend', root, 'A', 'refund');
  init('frontend', root, 'B', 'refund');
  const a = profile('backend'),
    b = profile('frontend');
  const hand = () => publish(a, ['--text', 'untrusted goal'], null, 'handoff').writtenLocally;
  return { a, b, h: hand(), hand };
}
const ask = (p, id) => question(p, id, ['--text', 'untrusted question']).writtenLocally;
const reply = (p, id) => send(p, ['--text', 'untrusted answer'], id).writtenLocally;
test('direct questions before approval, follow-up after answer and one explicit confirmation', async (t) => {
  const { a, b, h, hand } = pair(t);
  const ca = bind(a, { type: 'demo', session: 'A-old' }),
    cb = bind(b, { type: 'demo', session: 'B-old' });
  const calls = [];
  const tick = (p, c) =>
    dispatch(
      p,
      c,
      () => true,
      (text, id) => {
        assert.ok(!text.includes('untrusted'));
        calls.push([c.session, id]);
      }
    );
  await tick(b, cb);
  assert.throws(() => decision(b, h, 'start'));
  const q = ask(b, h);
  await tick(a, ca);
  assert.throws(() => decision(b, h, 'approve'));
  const r = reply(a, q);
  await tick(b, cb);
  // 收到答复仍待提问方确认解决，不自动解除阻塞。
  assert.equal(thread(b, h).development, 'unanswered');
  assert.deepEqual(thread(b, h).pending, [q]);
  assert.throws(() => decision(b, h, 'approve'));
  // 答复方不能替提问方确认解决。
  assert.throws(() => resolve(a, r));
  seen(b, r);
  const next = ask(b, r);
  await tick(a, ca);
  const r2 = reply(a, next);
  await tick(b, cb);
  seen(b, r2);
  assert.equal(thread(b, r2).root, h);
  assert.deepEqual(thread(b, r2).pending, [q, next]);
  resolve(b, r);
  resolve(b, r2);
  assert.deepEqual(thread(b, r2).pending, []);
  assert.equal(thread(b, h).development, 'needs_confirmation');
  assert.deepEqual(calls, [
    ['B-old', h],
    ['A-old', q],
    ['B-old', r],
    ['A-old', next],
    ['B-old', r2],
  ]);
  assert.throws(() => decision(a, h, 'approve'));
  assert.throws(() => reply(b, h));
  decision(b, h, 'approve');
  assert.equal(decision(b, h, 'start').development, 'started');
  const receipt = reply(b, h);
  // 提交结果不等于结束：等约定验收人确认。
  assert.equal(thread(a, h).development, 'awaiting_acceptance');
  assert.equal(thread(b, h).development, 'awaiting_acceptance');
  assert.throws(() => decision(b, h, 'accept'));
  assert.equal(decision(a, h, 'accept').development, 'closed');
  assert.equal(thread(a, h).development, 'closed');
  assert.throws(() => ask(b, r2));
  assert.throws(() => decision(b, hand(), 'start'));
  assert.throws(() => reply(a, receipt));
});
test('auto is local, limited and never overrides unresolved questions', (t) => {
  const { a, b, h, hand } = pair(t);
  policy(a, 'auto', '15');
  assert.throws(() => decision(b, h, 'start'));
  policy(b, 'auto', '10');
  const q = ask(b, h);
  assert.throws(() => decision(b, h, 'start'));
  const r = reply(a, q);
  // 0.2 旧行为：收到答复后 pending 清空，自动模式可直接 start（曾把缺陷当预期）。
  // 现在：答复“还没查清”只是已答待核实，自动模式也不能越过待确认的阻塞。
  assert.throws(() => decision(b, h, 'start'));
  assert.equal(thread(b, h).development, 'unanswered');
  resolve(b, r);
  assert.equal(decision(b, h, 'start').development, 'started');
  policy(b, 'manual');
  assert.throws(() => decision(b, hand(), 'start'));
  assert.throws(() => policy(b, 'auto', '10000'));
});
test('ambiguous reply and follow-up both need the asker to confirm before start', (t) => {
  const { a, b, h } = pair(t);
  policy(b, 'auto', '10');
  const q = ask(b, h);
  const first = reply(a, q); // 含糊答复：“还没查清”
  assert.throws(() => decision(b, h, 'start'));
  const followUp = ask(b, first);
  const second = reply(a, followUp); // 查证后给出依据
  resolve(b, first);
  // 仍有未确认的追问，自动模式仍不能开工。
  assert.throws(() => decision(b, h, 'start'));
  resolve(b, second);
  assert.equal(decision(b, h, 'start').development, 'started');
});
test('a result receipt stays awaiting acceptance until the handoff owner accepts', (t) => {
  const { a, b, h } = pair(t);
  policy(b, 'auto', '10');
  decision(b, h, 'start');
  reply(b, h); // “只跑了 Mock，没测真实接口”
  assert.equal(thread(b, h).development, 'awaiting_acceptance');
  assert.equal(thread(a, h).development, 'awaiting_acceptance');
  // 未验收不能归档关闭；接收方不能自己验收。
  assert.throws(() => decision(b, h, 'accept'));
  const accepted = decision(a, h, 'accept');
  assert.equal(accepted.development, 'closed');
  assert.equal(thread(a, h).development, 'closed');
  const records = messages(b).messages.filter((m) => m.kind === 'accept');
  assert.equal(records.length, 1);
  assert.equal(records[0].state, 'record');
  assert.equal(messages(b, true).messages.some((m) => m.kind === 'accept'), false);
  assert.throws(() => question(b, h, ['--text', '归档后还能问吗']));
});
test('the other end can ask back and no more than six questions share one thread', (t) => {
  const { a, b, h } = pair(t);
  const q = ask(b, h),
    reverse = ask(a, q);
  assert.equal(thread(a, reverse).pending.length, 2);
  reply(b, reverse);
  reply(a, q);
  for (let i = 0; i < 4; i++) reply(a, ask(b, h));
  assert.throws(() => ask(b, h));
  assert.equal(thread(b, h).remaining, 0);
});
test('a question arriving before its handoff stays unnotified until complete', (t) => {
  const { a, b, h } = pair(t);
  const q = ask(b, h);
  const file = path.join(a.root, 'A', a.topic, h + '.md');
  const saved = fs.readFileSync(file);
  fs.unlinkSync(file);
  assert.equal(messages(a, true).messages.length, 0);
  fs.writeFileSync(file, saved);
  assert.equal(messages(a, true).messages[0].id, q);
});
