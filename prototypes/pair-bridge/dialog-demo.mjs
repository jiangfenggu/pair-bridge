import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dialog-demo-'));
const base = path.join(dir, 'shared');
const cli = fileURLToPath(new URL('pair.mjs', import.meta.url));
function run(...args) {
  const name = args[0] === 'init' ? args[1] : args[0];
  return JSON.parse(
    execFileSync(process.execPath, [cli, ...args], {
      env: { ...process.env, PAIR_HOME: path.join(dir, name) },
      windowsHide: true,
      encoding: 'utf8',
    })
  );
}
function line(side, action, text, parent) {
  const id = run(side, action, ...(parent ? [parent] : []), '--text', text).writtenLocally;
  const other = side === 'api' ? 'ui' : 'api';
  const r = run(other, 'read', id);
  console.log((side === 'api' ? '后端' : '前端') + ' → ' + r.body);
  if (r.kind === 'reply') run(other, 'seen', id);
  return id;
}
try {
  console.log('离线演示，两个角色的发言预设，交接、追问、状态检查使用真实 CLI。');
  for (const [name, role] of [
    ['api', 'A'],
    ['ui', 'B'],
  ]) {
    fs.mkdirSync(path.join(base, role), { recursive: true });
  }
  run('init', 'api', base, 'A', 'refund');
  run('init', 'ui', base, 'B', 'refund');
  const h = line('api', 'handoff', '退款查询已完成，请对接退款详情页。');
  const q1 = line('ui', 'question', 'amount 的单位是什么？为 0 时要隐藏吗？', h);
  assert.equal(run('ui', 'thread', h).development, 'unanswered');
  const a1 = line(
    'api',
    'reply',
    '示例项目中 RefundDTO 的 amount 单位是分，0 是合法金额。见零金额用例。',
    q1
  );
  const q2 = line('ui', 'question', '如果退款失败，amount 也一定存在吗？', a1);
  const a2 = line('api', 'reply', '我核对了失败分支。失败时它可以是 null，不能和 0 混用。', q2);
  const state = run('ui', 'thread', a2);
  assert.equal(state.root, h);
  assert.equal(state.records.length, 5);
  // 收到答复不等于解决：两条答复都还待提问方确认。
  assert.equal(state.development, 'unanswered');
  assert.deepEqual(state.pending, [q1, q2]);
  console.log('前端同事：两条答复都确认解决了，准备开工。');
  run('ui', 'resolve', a1);
  run('ui', 'resolve', a2);
  const ready = run('ui', 'thread', h);
  assert.equal(ready.development, 'needs_confirmation');
  assert.equal(ready.pending.length, 0);
  console.log('前端同事：确认开始开发。此处模拟人工确认。');
  run('ui', 'approve', h);
  run('ui', 'start', h);
  line('ui', 'reply', '联调结论示例：已区分 0 和 null，0 显示 0.00，null 显示占位符。只跑了本地样例，真实接口未测。', h);
  // 提交结果不等于验收结束：等约定验收人确认。
  assert.equal(run('api', 'thread', h).development, 'awaiting_acceptance');
  console.log('后端同事（验收人）：确认验收，结束本次交接。');
  run('api', 'accept', h);
  assert.equal(run('api', 'thread', h).development, 'closed');
  assert.equal(run('ui', 'inbox').messages.length, 0);
  assert.equal(run('api', 'inbox').messages.length, 0);
  console.log('通过。同一交接，两轮直接问答，确认解决，一次开工确认，最后验收。');
} finally {
  if (
    path.dirname(dir) === path.resolve(os.tmpdir()) &&
    path.basename(dir).startsWith('dialog-demo-')
  )
    fs.rmSync(dir, { recursive: true, force: true });
}
