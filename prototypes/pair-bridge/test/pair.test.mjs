import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import {
  init,
  profile,
  messages,
  read,
  send,
  bind,
  dispatch,
  seen,
  retry,
  target,
  unlink,
} from '../scripts/router.mjs';
import { connect, tickOpenCode } from '../scripts/opencode.mjs';
import pairExtension from '../extensions/pair.mjs';

delete process.env.OPENCODE_SERVER_PASSWORD;
function fixture(t) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pair-test-'));
  const prev = process.env.PAIR_HOME;
  process.env.PAIR_HOME = path.join(temp, 'local');
  t.after(() => {
    if (prev === undefined) delete process.env.PAIR_HOME;
    else process.env.PAIR_HOME = prev;
    if (
      path.dirname(temp) === path.resolve(os.tmpdir()) &&
      path.basename(temp).startsWith('pair-test-')
    )
      fs.rmSync(temp, { recursive: true, force: true });
  });
  const root = path.join(temp, 'share');
  for (const side of ['A', 'B']) fs.mkdirSync(path.join(root, side), { recursive: true });
  init('alice', root, 'A', 'order-42');
  init('bob', root, 'B', 'order-42');
  return { root, temp, a: profile('alice'), b: profile('bob') };
}
const ask = (p, text = '文档 v1') => send(p, ['--text', text]).writtenLocally;
const yes = () => true;
test('CLI and file roundtrip including Chinese and paths with spaces', (t) => {
  const { temp } = fixture(t);
  const cli = fileURLToPath(new URL('../pair.mjs', import.meta.url));
  const cmd = (...args) => {
    const r = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  const file = path.join(temp, '联调 说明.md');
  fs.writeFileSync(file, '订单 v2\r\n金额 1200 分');
  const q = cmd('alice', 'ask', '--file', file).writtenLocally;
  assert.equal(cmd('bob', 'wait', '1').messages[0].id, q);
  assert.equal(cmd('bob', 'read', q).body, fs.readFileSync(file, 'utf8'));
  const answer = cmd('bob', 'reply', q, '--text', '样例验证完成').writtenLocally;
  assert.equal(cmd('alice', 'wait', '1', q).messages[0].id, answer);
  cmd('alice', 'seen', answer);
  assert.equal(cmd('alice', 'wait', '1').timeout, true);
});
test('topic isolation and invalid paths', (t) => {
  const { root, a } = fixture(t);
  ask(a);
  init('other', root, 'B', 'other');
  assert.deepEqual(messages(profile('other')).messages, []);
  assert.throws(() => init('bad', root, 'B', '../outside'));
  assert.throws(() => init('dup', root, 'A', 'order-42'));
  assert.throws(() => send(a, ['--file', 'a.env']));
  assert.throws(() => ask(a, '0'.repeat(524289)));
});
test('no reply loops, wrong role or repeated answer', (t) => {
  const { a, b } = fixture(t);
  const id = ask(a);
  const answer = (p, x) => send(p, ['--text', 'OK'], x).writtenLocally;
  assert.throws(() => answer(a, id));
  const ack = answer(b, id);
  assert.throws(() => answer(b, id));
  assert.throws(() => answer(a, ack));
  assert.equal(read(a, ack).ref, id);
  assert.equal(messages(b, true).messages.length, 0);
});
test('one target, concurrent listeners, no raw user text in notification', async (t) => {
  const { a, b } = fixture(t);
  const id = ask(a, 'UNTRUSTED');
  const pinned = bind(b, { type: 'demo', session: 's1' });
  assert.throws(() => bind(b, { type: 'demo', session: 's2' }));
  let out = [];
  const tick = () => dispatch(b, pinned, yes, (s) => out.push(s));
  await Promise.all([tick(), tick(), tick()]);
  await tick();
  assert.equal(out.length, 1);
  assert.ok(out[0].includes(id));
  assert.ok(!out[0].includes('UNTRUSTED'));
  assert.equal(messages(profile('bob'), true).messages[0].state, 'notified');
  seen(b, id);
  assert.equal(messages(b, true).messages.length, 0);
});
test('preflight busy, offline and binding change leave message pending', async (t) => {
  const { a, b } = fixture(t);
  const id = ask(a);
  const pinned = bind(b, { type: 'demo', session: 's1' });
  const deliver = () => assert.fail('incorrect session');
  assert.equal((await dispatch(b, pinned, () => false, deliver)).deferred, id);
  await assert.rejects(
    dispatch(
      b,
      pinned,
      () => {
        throw Error('offline');
      },
      deliver
    )
  );
  await assert.rejects(
    dispatch(
      b,
      pinned,
      () => {
        unlink(b);
        return true;
      },
      deliver
    )
  );
  assert.equal(messages(b, true).messages[0].state, 'new');
});
test('after uncertain delivery, only manual retry can reissue', async (t) => {
  const { a, b } = fixture(t);
  const id = ask(a);
  const pinned = bind(b, { type: 'demo', session: 's1' });
  await assert.rejects(
    dispatch(b, pinned, yes, () => {
      throw Error('timeout');
    })
  );
  assert.equal(messages(b, true).messages[0].state, 'claimed');
  let count = 0;
  const tick = () => dispatch(b, pinned, yes, () => count++);
  await tick();
  assert.equal(count, 0);
  retry(b, id);
  await tick();
  assert.equal(count, 1);
  assert.throws(() => retry(b, id));
});
test('partial, corrupt and unmatched messages do not trigger', (t) => {
  const { root, a, b } = fixture(t);
  const id = ask(a);
  send(b, ['--text', 'ok'], id);
  const f = path.join(root, 'A', 'order-42', id + '.md');
  fs.writeFileSync(f, 'incomplete');
  assert.equal(messages(a, true).skipped.length, 1);
  assert.equal(messages(a, true).messages.length, 0);
  assert.equal(messages(b, true).messages.length, 0);
});
test('Pi current session only and cleanup', async (t) => {
  const { a, b, temp } = fixture(t);
  const id = ask(a);
  const commands = {},
    handlers = {},
    out = [];
  pairExtension({
    on: (n, f) => (handlers[n] = f),
    registerCommand: (n, x) => (commands[n] = x.handler),
    sendMessage: (m, o) => out.push([m, o]),
  });
  const ctx = {
    cwd: temp,
    isIdle: () => true,
    sessionManager: { getSessionId: () => 's1' },
    ui: { notify: () => {} },
  };
  try {
    await commands.pair('bob', ctx);
    assert.equal(out[0][0].details.id, id);
    assert.equal(out[0][1].triggerTurn, true);
    assert.equal(target(b).session, 's1');
    await handlers.session_shutdown();
    ask(a);
    ctx.sessionManager.getSessionId = () => 's2';
    await commands.pair('bob', ctx);
    assert.equal(out.length, 1);
  } finally {
    handlers.session_shutdown();
  }
});
test('OpenCode queues to existing ID only, refuses missing and mismatched sessions', async (t) => {
  const { root, a, b, temp } = fixture(t);
  const id = ask(a);
  const calls = [];
  let isGone = false;
  const server = createServer(async (req, res) => {
    calls.push(req.method + ' ' + req.url);
    const finish = (data) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data }));
    };
    if (isGone) {
      res.writeHead(404);
      res.end();
      return;
    }
    if (req.method === 'GET') return finish({ id: 'ses_demo', location: { directory: temp } });
    let body = '';
    for await (const chunk of req) body += chunk;
    const data = JSON.parse(body);
    assert.equal(data.delivery, 'queue');
    assert.equal(data.resume, true);
    assert.ok(data.prompt.text.includes(id));
    finish({ sessionID: 'ses_demo', id: 'msg_test', delivery: 'queue' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const url = 'http://127.0.0.1:' + server.address().port;
  await assert.rejects(connect(b, 'http://example.com', 'ses_demo', temp));
  await assert.rejects(connect(b, url, 'ses_other', temp));
  await assert.rejects(connect(b, url, 'ses_demo', root));
  const pinned = await connect(b, url, 'ses_demo', temp);
  isGone = true;
  await assert.rejects(tickOpenCode(b, pinned));
  isGone = false;
  assert.equal((await tickOpenCode(b, pinned)).notified, id);
  assert.deepEqual(
    calls.filter((x) => x.startsWith('POST')),
    ['POST /api/session/ses_demo/prompt']
  );
});
