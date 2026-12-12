import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { init, profile, send, messages, dispatch, bind, seen } from '../scripts/router.mjs';
import { publish } from '../scripts/store.mjs';
import { thread, question, decision, policy } from '../scripts/dialog.mjs';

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
  assert.equal(thread(b, h).development, 'needs_confirmation');
  seen(b, r);
  const next = ask(b, r);
  await tick(a, ca);
  const r2 = reply(a, next);
  await tick(b, cb);
  seen(b, r2);
  assert.equal(thread(b, r2).root, h);
  assert.deepEqual(thread(b, r2).pending, []);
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
  reply(b, h);
  assert.equal(thread(a, h).development, 'closed');
  assert.throws(() => ask(b, r));
  assert.throws(() => decision(b, hand(), 'start'));
});
test('auto is local, limited and never overrides pending questions', (t) => {
  const { a, b, h, hand } = pair(t);
  policy(a, 'auto', '15');
  assert.throws(() => decision(b, h, 'start'));
  policy(b, 'auto', '10');
  const q = ask(b, h);
  assert.throws(() => decision(b, h, 'start'));
  reply(a, q);
  assert.equal(decision(b, h, 'start').development, 'started');
  policy(b, 'manual');
  assert.throws(() => decision(b, hand(), 'start'));
  assert.throws(() => policy(b, 'auto', '10000'));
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
