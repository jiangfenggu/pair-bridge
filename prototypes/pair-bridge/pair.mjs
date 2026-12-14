#!/usr/bin/env node
import { setTimeout as sleep } from 'node:timers/promises';
import {
  init,
  profile,
  messages,
  read,
  seen,
  send,
  retry,
  target,
  unlink,
} from './scripts/router.mjs';
import { check, publish } from './scripts/store.mjs';
import { thread, question, policy, decision, resolve } from './scripts/dialog.mjs';
import { connect, tickOpenCode, opencodeBound } from './scripts/opencode.mjs';

const help = [
  'node pair.mjs init <本机名> <共享根目录绝对路径> <A|B> <功能代号>',
  'node pair.mjs <本机名> info | list | inbox | read ID | seen ID | wait 秒数 [己方提问ID]',
  'node pair.mjs <本机名> ask --file 文件路径 | ask --text 简短消息',
  'node pair.mjs <本机名> handoff --text "功能简述" | handoff --file 已核对的文件',
  'node pair.mjs <本机名> question <交接或此前消息ID> --text "具体疑点" | thread ID',
  'node pair.mjs <本机名> policy [manual|auto 分钟数] | approve 交接ID | start 交接ID',
  'node pair.mjs <本机名> resolve 答复ID（提问方确认解决） | accept 交接ID（验收人确认）',
  'node pair.mjs <本机名> reply ID --file 文件路径 | reply ID --text 简短答复',
  'node pair.mjs <本机名> link-opencode http://127.0.0.1:4096 ses_原会话ID 项目绝对路径',
  'node pair.mjs <本机名> watch | once | unlink | retry ID',
  'Pi 在原对话中使用 /pair 本机名，Codex 在原对话中运行 inbox 或 wait。',
].join('\n');
const print = (value) => console.log(JSON.stringify(value, null, 2));
async function run([name, cmd, ...args]) {
  if (!name || ['help', '--help', '-h'].includes(name)) {
    console.log(help);
    return;
  }
  const [a, b] = args;
  if (name === 'init' && args.length === 3) return print(init(cmd, ...args));
  const p = profile(name);
  if (cmd === 'handoff') return print(publish(p, args, null, 'handoff'));
  if (cmd === 'question' && args.length === 3) return print(question(p, a, args.slice(1)));
  if (cmd === 'thread' && args.length === 1) return print(thread(p, a));
  if (cmd === 'policy' && args.length <= 2) return print(policy(p, ...args));
  if (['approve', 'start', 'accept'].includes(cmd) && args.length === 1) return print(decision(p, a, cmd));
  if (cmd === 'resolve' && args.length === 1) return print(resolve(p, a));
  if (cmd === 'info' && !args.length) return print({ ...p, target: target(p) });
  if (['list', 'inbox'].includes(cmd) && !args.length) return print(messages(p, cmd === 'inbox'));
  if (cmd === 'read' && args.length === 1) return print(read(p, a));
  if (cmd === 'seen' && args.length === 1) return print(seen(p, a));
  if (cmd === 'ask') return print(send(p, args));
  if (cmd === 'reply' && args.length === 3) return print(send(p, args.slice(1), a));
  if (cmd === 'retry' && args.length === 1) return print(retry(p, a));
  if (cmd === 'unlink' && !args.length) return print(unlink(p));
  if (cmd === 'wait' && [1, 2].includes(args.length)) {
    const s = Number(a);
    check(Number.isInteger(s) && s >= 1 && s <= 300, '等待时长范围为 1 至 300 秒。');
    if (b) {
      const own = read(p, b);
      check(own.from === p.me && own.kind !== 'reply', '请指定己方提问或交接的 ID。');
    }
    const until = Date.now() + s * 1000;
    while (true) {
      const { messages: pending, skipped } = messages(p, true);
      const found = b
        ? pending.filter((r) => r.ref === b || (r.kind === 'question' && r.root === b))
        : pending;
      if (found.length || Date.now() >= until)
        return print({ timeout: found.length === 0, messages: found, skipped });
      await sleep(Math.min(1500, Math.max(1, until - Date.now())));
    }
  }
  if (cmd === 'link-opencode' && args.length === 3) return print(await connect(p, ...args));
  if (['watch', 'once'].includes(cmd) && !args.length) {
    const bound = opencodeBound(p);
    const until = Date.now() + 3600000;
    let count = 0,
      reported = false;
    if (cmd === 'watch') console.error('监听 ' + p.topic + '，最多一小时或 20 条。Ctrl+C 停止。');
    do {
      const r = await tickOpenCode(p, bound);
      if (cmd === 'once' || r.notified || (r.skipped.length && !reported)) print(r);
      if (r.skipped.length) reported = true;
      if (r.notified) count++;
      if (cmd === 'once' || count >= 20) break;
      await sleep(2500);
    } while (Date.now() < until);
    return;
  }
  throw Error(help);
}
run(process.argv.slice(2)).catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
