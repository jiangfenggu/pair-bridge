// In-memory client callbacks and real isolated file mailboxes. No model or network.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { init, profile, bind, dispatch, read, send, seen, messages } from './scripts/router.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pair-demo-'));
process.env.PAIR_HOME = path.join(root, 'profiles');
const share = path.join(root, 'share');
try {
  for (const x of ['A', 'B']) fs.mkdirSync(path.join(share, x), { recursive: true });
  init('alice', share, 'A', 'orders');
  init('bob', share, 'B', 'orders');
  const a = profile('alice'),
    b = profile('bob');
  const ca = bind(a, { type: 'sim', session: 'old-A' }),
    cb = bind(b, { type: 'sim', session: 'old-B' });
  const history = { 'old-A': ['约定一律使用字符串'], 'old-B': ['界面不能损失长编号精度'] };
  async function tick(p, destination) {
    return dispatch(
      p,
      destination,
      () => true,
      (text, id) => {
        history[destination.session].push(text);
        console.log(
          '通知送到原会话 ' +
            destination.session +
            '，编号 ' +
            id +
            '。原约定为“' +
            history[destination.session][0] +
            '”。'
        );
      }
    );
  }
  console.log('本地离线演示 · 真实文件收发，两个会话由程序模拟');
  const file = path.join(root, '接口说明.md');
  fs.writeFileSync(file, '订单接口 v2，orderId 为字符串。请核对长编号。');
  const ask = send(a, ['--file', file]).writtenLocally;
  console.log('A 发出本地文档。');
  await tick(b, cb);
  await tick(b, cb);
  assert.equal(history['old-B'].length, 2);
  console.log('B 读取文档：' + read(b, ask).body);
  const reply = send(b, ['--text', '已核对 19 位订单号，显示正确。'], ask).writtenLocally;
  await tick(a, ca);
  assert.equal(read(a, reply).ref, ask);
  console.log('A 收到回执：' + read(a, reply).body);
  seen(a, reply);
  assert.deepEqual(messages(a, true).messages, []);
  assert.deepEqual(messages(b, true).messages, []);
  console.log('演示通过。重复扫描没有二次通知，双方均无待处理消息。');
} finally {
  if (
    path.dirname(root) === path.resolve(os.tmpdir()) &&
    path.basename(root).startsWith('pair-demo-')
  )
    fs.rmSync(root, { recursive: true, force: true });
}
