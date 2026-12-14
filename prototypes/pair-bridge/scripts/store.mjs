// Two-way handoff over a preconfigured file share. No network client or shell.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';

const limit = 512 * 1024;
export const isId = (x) => typeof x === 'string' && /^[0-9a-f]{16}$/.test(x);
const hash = (text) => createHash('sha256').update(text).digest('hex').slice(0, 16);

export function check(ok, message) {
  if (!ok) throw Error(message);
}
export function folder(dir) {
  const s = fs.lstatSync(dir);
  check(s.isDirectory() && !s.isSymbolicLink(), '使用普通目录，不能使用链接或联接点。');
  return dir;
}
function readText(file, max) {
  const s = fs.lstatSync(file);
  check(s.isFile() && !s.isSymbolicLink() && s.size <= max, '只接受限额内的普通文件。');
  const data = fs.readFileSync(file);
  check(data.length <= max, '文件超过上限。');
  return new TextDecoder('utf-8', { fatal: true }).decode(data);
}
function bodyFrom(source) {
  const [mode, value] = source;
  check(
    source.length === 2 && ['--file', '--text'].includes(mode),
    '请指定 --file 文档路径 或 --text 简短内容。'
  );
  if (mode === '--file')
    check(/\.(md|txt|json|ya?ml)$/i.test(value), '支持 md、txt、json、yaml 和 yml。');
  const body = mode === '--file' ? readText(value, limit) : value;
  check(
    body.trim() && !body.includes('\0') && Buffer.byteLength(body) <= limit,
    '正文须为非空 UTF-8 文本，上限 512 KiB。'
  );
  return body;
}
export function loadAll({ root, topic }) {
  const rows = [];
  const skipped = [];
  for (const side of ['A', 'B']) {
    folder(root);
    const base = folder(path.join(root, side));
    const dir = path.join(base, topic);
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(folder(dir))) {
      if (!/^[0-9a-f]{16}\.md$/.test(name)) continue;
      const id = name.slice(0, 16);
      try {
        const raw = readText(path.join(dir, name), limit + 1024);
        const line = raw.indexOf('\n');
        check(
          hash(raw) === id && raw.startsWith('<!-- ') && raw.slice(line - 4, line) === ' -->',
          '内容校验失败'
        );
        const { from, feature, time, kind, ref } = JSON.parse(raw.slice(5, line - 4));
        check(
          from === side &&
            feature === topic &&
            typeof time === 'string' &&
            new Date(time).toISOString() === time &&
            (['reply', 'question', 'resolve', 'accept'].includes(kind)
              ? isId(ref)
              : ['ask', 'handoff'].includes(kind) && ref === null),
          '格式异常'
        );
        rows.push({ id, from, time, kind, ref, body: raw.slice(line + 1) });
      } catch {
        skipped.push(side + '/' + topic + '/' + name);
      }
    }
  }
  rows.sort((a, b) => a.time.localeCompare(b.time));
  for (const r of rows)
    if (r.kind !== 'reply') {
      r.replies = rows
        .filter((x) => x.kind === 'reply' && x.from !== r.from && x.ref === r.id)
        .map((x) => x.id);
    }
  return { rows, skipped };
}
export function publish({ root, topic, me }, source, ref = null, kind = ref ? 'reply' : 'ask') {
  const body = bodyFrom(source);
  const base = folder(path.join(root, me));
  const dir = path.join(base, topic);
  if (!fs.existsSync(dir)) {
    try {
      fs.mkdirSync(dir);
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
  }
  folder(dir);
  const meta = {
    feature: topic,
    from: me,
    kind,
    ref,
    time: new Date().toISOString(),
    nonce: randomBytes(8).toString('hex'),
  };
  const raw = '<!-- ' + JSON.stringify(meta) + ' -->\n' + body;
  const id = hash(raw);
  fs.writeFileSync(path.join(dir, id + '.md'), raw, { flag: 'wx', mode: 0o600 });
  return { writtenLocally: id, from: me, feature: topic, ref };
}
