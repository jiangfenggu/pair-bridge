import { check } from './store.mjs';
import { bind, normalized, dispatch, target } from './router.mjs';

function endpoint(bound) {
  const url = new URL(bound.url);
  check(
    url.protocol === 'http:' &&
      ['127.0.0.1', '[::1]'].includes(url.hostname) &&
      url.pathname === '/' &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      /^ses_[a-zA-Z0-9_-]+$/.test(bound.session),
    '仅支持本机 OpenCode 服务和明确的 ses_ 会话 ID。'
  );
  return url.origin + '/api/session/' + bound.session;
}
async function call(bound, body) {
  const headers = { 'Content-Type': 'application/json' };
  const password = process.env.OPENCODE_SERVER_PASSWORD;
  if (password) {
    const u = process.env.OPENCODE_SERVER_USERNAME || 'opencode';
    headers.Authorization = 'Basic ' + Buffer.from(u + ':' + password).toString('base64');
  }
  const result = await fetch(endpoint(bound) + (body ? '/prompt' : ''), {
    method: body ? 'POST' : 'GET',
    body: body ? JSON.stringify(body) : undefined,
    headers,
    redirect: 'error',
    signal: AbortSignal.timeout(7500),
  });
  check(result.ok, 'OpenCode API 返回 ' + result.status + '。请检查版本、服务权限和会话 ID。');
  return (await result.json()).data;
}
export async function verifySession(bound) {
  const info = await call(bound);
  check(
    info &&
      info.id === bound.session &&
      !info.time?.archived &&
      normalized(info.location?.directory) === normalized(bound.cwd),
    '会话或目录不符，或已归档。'
  );
  return true;
}
export async function connect(p, url, session, cwd) {
  const to = { type: 'opencode', url, session, cwd: normalized(cwd) };
  await verifySession(to);
  return bind(p, to);
}
export function opencodeBound(p) {
  const b = target(p);
  check(b?.type === 'opencode', '请先 link-opencode 绑定已存在的本机会话。');
  return b;
}
export async function tickOpenCode(p, b) {
  return dispatch(
    p,
    b,
    () => verifySession(b),
    async (text) => {
      const receipt = await call(b, { prompt: { text }, delivery: 'queue', resume: true });
      check(
        receipt?.sessionID === b.session && receipt.delivery === 'queue' && !!receipt.id,
        '未收到匹配的入队确认。'
      );
    }
  );
}
