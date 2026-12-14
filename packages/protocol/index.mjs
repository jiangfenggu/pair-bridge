// Pair Bridge v1 事件信封、载荷校验与计划摘要。
// 只做结构校验，不做业务状态判断（业务规则在 packages/domain）。
import { createHash, randomBytes } from 'node:crypto';

export const SCHEMA_VERSION = 1;

// M0 只冻结回答/解决、结果/验收所需的事件；配对与接续事件在 M1/M3 追加。
export const EVENT_TYPES = Object.freeze([
  'feature.paired',
  'handoff.opened',
  'handoff.revised',
  'question.asked',
  'question.followed_up',
  'answer.posted',
  'question.resolved',
  'question.reopened',
  'dependency.changed',
  'work.started',
  'work.paused',
  'result.reported',
  'acceptance.recorded',
  'feature.archived',
]);

// 答复依据：实际测试、只读核对、推测、无法判断。
export const ANSWER_BASIS = Object.freeze(['test', 'read', 'inferred', 'unknown']);
// 本地验证结果与真实接口联调结果是两回事，分开记录。
export const LOCAL_OUTCOME = Object.freeze(['passed', 'failed', 'not_run']);
export const INTEGRATION_OUTCOME = Object.freeze(['passed', 'failed', 'not_tested']);

export const GRANT_SOURCES = Object.freeze(['local_user', 'preauthorization']);

export class ProtocolError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ProtocolError';
    this.code = code;
  }
}
export function assert(cond, code, message) {
  if (!cond) throw new ProtocolError(code, message);
}
export function ruleError(code, message) {
  const e = new Error(message);
  e.name = 'RuleError';
  e.code = code;
  return e;
}

const nonEmpty = (x) => typeof x === 'string' && x.trim().length > 0;
const isInt = (x) => Number.isInteger(x);
const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);

// 稳定序列化：对象键排序，用于摘要与幂等比对。数组顺序有意义，保持原样。
export function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  const keys = Object.keys(value)
    .filter((k) => value[k] !== undefined)
    .sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify(value[k])).join(',') + '}';
}
export function digest(value) {
  return createHash('sha256').update(stableStringify(value)).digest('hex');
}
export function newEventId(prefix = 'evt') {
  return prefix + '_' + randomBytes(8).toString('hex');
}

// 计划摘要只覆盖会改变外部行为的内容：目标、范围项、字段约定与验收要求。
// 措辞、注释或字段顺序变化不改变摘要，因此不触发对方复核。
export function normalizePlan(plan = {}) {
  assert(isObj(plan), 'invalid_plan', '计划须为对象。');
  const scope = (plan.scope ?? []).map((item) => {
    assert(isObj(item) && nonEmpty(item.id), 'invalid_plan', '范围项需要 id。');
    return { id: item.id, title: typeof item.title === 'string' ? item.title : '' };
  });
  scope.sort((a, b) => a.id.localeCompare(b.id));
  assert(
    new Set(scope.map((s) => s.id)).size === scope.length,
    'invalid_plan',
    '范围项 id 不能重复。'
  );
  const fields = (plan.fields ?? []).map((f) => {
    assert(isObj(f) && nonEmpty(f.name), 'invalid_plan', '字段约定需要 name。');
    return {
      name: f.name,
      type: typeof f.type === 'string' ? f.type : 'unknown',
      required: Boolean(f.required),
    };
  });
  fields.sort((a, b) => a.name.localeCompare(b.name));
  const acceptance = plan.acceptance ?? {};
  return {
    goal: typeof plan.goal === 'string' ? plan.goal : '',
    scope,
    fields,
    acceptance: {
      requiresRealIntegration: Boolean(acceptance.requiresRealIntegration),
      acceptanceOwner: typeof acceptance.acceptanceOwner === 'string' ? acceptance.acceptanceOwner : null,
    },
  };
}
// 范围项的描述文字只是展示，不进入摘要：改措辞不触发对方复核。
export function planDigest(plan) {
  const p = normalizePlan(plan);
  return digest({ ...p, scope: p.scope.map((s) => s.id) });
}

const need = (obj, key, code, message) =>
  assert(obj[key] !== undefined, code, message ?? '缺少字段 ' + key + '。');

function checkStrings(list, code, label) {
  assert(Array.isArray(list) && list.every(nonEmpty), code, label + '须为非空字符串数组。');
}
function checkTests(tests, { requireMock = false } = {}) {
  assert(isObj(tests), 'invalid_payload', 'tests 须为对象。');
  assert(LOCAL_OUTCOME.includes(tests.localSample), 'invalid_payload', '本地样例结果无效。');
  assert(
    INTEGRATION_OUTCOME.includes(tests.realIntegration),
    'invalid_payload',
    '真实接口联调结果须为 passed、failed 或 not_tested。'
  );
  if (tests.mock !== undefined)
    assert(LOCAL_OUTCOME.includes(tests.mock), 'invalid_payload', 'Mock 结果无效。');
  if (requireMock) assert(tests.mock !== undefined, 'invalid_payload', '需要 mock 结果。');
}
function checkPlanChange(change) {
  assert(isObj(change), 'invalid_payload', 'planChange 须为对象。');
  if (change.scope !== undefined) checkScope(change.scope);
  if (change.acceptance !== undefined) checkAcceptance(change.acceptance);
  if (change.affectedItems !== undefined)
    checkStrings(change.affectedItems, 'invalid_payload', '受影响工作项');
}
function checkScope(scope) {
  assert(Array.isArray(scope) && scope.length > 0, 'invalid_payload', '范围不能为空。');
  const seen = new Set();
  for (const item of scope) {
    assert(isObj(item) && nonEmpty(item.id), 'invalid_payload', '范围项需要 id。');
    assert(!seen.has(item.id), 'invalid_payload', '范围项 id 不能重复。');
    seen.add(item.id);
  }
}
function checkAcceptance(acceptance) {
  assert(isObj(acceptance), 'invalid_payload', '验收约定须为对象。');
  assert(
    typeof acceptance.requiresRealIntegration === 'boolean',
    'invalid_payload',
    '需明确是否约定真实联调。'
  );
  assert(nonEmpty(acceptance.acceptanceOwner), 'invalid_payload', '需要指定验收人。');
}

const validators = {
  'feature.paired'(e) {
    need(e.payload, 'title');
    assert(nonEmpty(e.payload.title), 'invalid_payload', '功能标题不能为空。');
    assert(nonEmpty(e.payload.requesterId), 'invalid_payload', '需要发起方成员。');
    assert(nonEmpty(e.payload.receiverId), 'invalid_payload', '需要接收方成员。');
    assert(
      e.payload.requesterId !== e.payload.receiverId,
      'invalid_payload',
      '两侧成员不能是同一人。'
    );
  },
  'handoff.opened'(e) {
    assert(e.revision === 1, 'invalid_payload', '首次交接修订号为 1。');
    need(e.payload, 'goal');
    assert(nonEmpty(e.payload.goal), 'invalid_payload', '交接目标不能为空。');
    checkScope(e.payload.scope);
    checkAcceptance(e.payload.acceptance);
  },
  'handoff.revised'(e) {
    assert(isInt(e.revision) && e.revision >= 2, 'invalid_payload', '修订号须递增。');
    checkStrings(e.payload.affectedItems, 'invalid_payload', '受影响工作项');
    if (e.payload.scope !== undefined) checkScope(e.payload.scope);
    if (e.payload.acceptance !== undefined) checkAcceptance(e.payload.acceptance);
  },
  'question.asked'(e) {
    assert(nonEmpty(e.questionId), 'invalid_payload', '问题需要编号。');
    need(e.payload, 'text');
    assert(nonEmpty(e.payload.text), 'invalid_payload', '问题内容不能为空。');
    if (e.payload.blocks !== undefined)
      checkStrings(e.payload.blocks, 'invalid_payload', '阻塞工作项');
  },
  'question.followed_up'(e) {
    assert(nonEmpty(e.questionId), 'invalid_payload', '问题需要编号。');
    assert(nonEmpty(e.payload.text), 'invalid_payload', '追问内容不能为空。');
  },
  'answer.posted'(e) {
    assert(nonEmpty(e.questionId), 'invalid_payload', '问题需要编号。');
    assert(nonEmpty(e.payload.conclusion), 'invalid_payload', '答复需要结论。');
    assert(ANSWER_BASIS.includes(e.payload.basis), 'invalid_payload', '答复依据须为 test/read/inferred/unknown。');
    assert(
      Array.isArray(e.payload.unverified ?? []) &&
        (e.payload.unverified ?? []).every((x) => typeof x === 'string'),
      'invalid_payload',
      '未核实项须为字符串数组。'
    );
    if (e.payload.planChange !== undefined) checkPlanChange(e.payload.planChange);
  },
  'question.resolved'(e) {
    assert(nonEmpty(e.questionId), 'invalid_payload', '问题需要编号。');
    assert(nonEmpty(e.payload.answerId), 'invalid_payload', '需要指明确认的是哪条答复。');
  },
  'question.reopened'(e) {
    assert(nonEmpty(e.questionId), 'invalid_payload', '问题需要编号。');
    assert(nonEmpty(e.payload.reason), 'invalid_payload', '重开须说明原因。');
  },
  'dependency.changed'(e) {
    assert(nonEmpty(e.payload.description), 'invalid_payload', '变更说明不能为空。');
    assert(
      Array.isArray(e.payload.affectedItems) && e.payload.affectedItems.length > 0,
      'invalid_payload',
      '需要列出受影响工作项。'
    );
    checkStrings(e.payload.affectedItems, 'invalid_payload', '受影响工作项');
  },
  'work.started'(e) {
    assert(nonEmpty(e.payload.workItemId), 'invalid_payload', '需要工作项。');
  },
  'work.paused'(e) {
    assert(nonEmpty(e.payload.workItemId), 'invalid_payload', '需要工作项。');
    assert(nonEmpty(e.payload.reason), 'invalid_payload', '暂停须说明原因。');
  },
  'result.reported'(e) {
    assert(isInt(e.revision) && e.revision >= 1, 'invalid_payload', '结果须绑定交接版本。');
    assert(nonEmpty(e.payload.summary), 'invalid_payload', '结果需要摘要。');
    checkTests(e.payload.tests);
    if (e.payload.changed !== undefined)
      checkStrings(e.payload.changed, 'invalid_payload', '改动范围');
    assert(
      Array.isArray(e.payload.unverified ?? []) &&
        (e.payload.unverified ?? []).every((x) => typeof x === 'string'),
      'invalid_payload',
      '未测项须为字符串数组。'
    );
  },
  'acceptance.recorded'(e) {
    assert(isInt(e.revision) && e.revision >= 1, 'invalid_payload', '验收须绑定交接版本。');
    assert(isObj(e.payload.dimensions), 'invalid_payload', '验收需要分维度记录。');
    assert(LOCAL_OUTCOME.includes(e.payload.dimensions.localSample), 'invalid_payload', '验收本地样例结论无效。');
    assert(
      INTEGRATION_OUTCOME.includes(e.payload.dimensions.realIntegration),
      'invalid_payload',
      '验收真实联调结论无效。'
    );
  },
  'feature.archived'(e) {
    assert(isInt(e.payload.expectedRevision), 'invalid_payload', '归档须核对当前版本。');
  },
};

// 校验并规范化事件信封。actorId 在真实服务由已认证身份解析，这里只要求出现。
export function createEvent(input) {
  assert(isObj(input), 'invalid_event', '事件须为对象。');
  const event = {
    schemaVersion: SCHEMA_VERSION,
    eventId: input.eventId ?? newEventId(),
    featureId: input.featureId,
    handoffId: input.handoffId ?? null,
    questionId: input.questionId ?? null,
    revision: input.revision ?? null,
    type: input.type,
    actorId: input.actorId,
    inReplyTo: input.inReplyTo ?? null,
    recipientId: input.recipientId ?? null,
    payload: input.payload ?? {},
  };
  return validateEvent(event);
}

export function validateEvent(event) {
  assert(isObj(event), 'invalid_event', '事件须为对象。');
  assert(event.schemaVersion === SCHEMA_VERSION, 'unsupported_schema', '不支持的协议版本。');
  assert(nonEmpty(event.eventId) && event.eventId.length <= 128, 'invalid_event', 'eventId 无效。');
  assert(nonEmpty(event.featureId), 'invalid_event', 'featureId 必填。');
  assert(nonEmpty(event.actorId), 'invalid_event', 'actorId 必填。');
  assert(EVENT_TYPES.includes(event.type), 'unknown_event_type', '未知事件类型：' + event.type);
  if (event.type !== 'feature.paired')
    assert(nonEmpty(event.handoffId), 'invalid_event', event.type + ' 需要 handoffId。');
  if (event.revision !== null && event.revision !== undefined)
    assert(isInt(event.revision) && event.revision >= 1, 'invalid_event', 'revision 须为正整数。');
  assert(isObj(event.payload), 'invalid_event', 'payload 须为对象。');
  validators[event.type](event);
  return event;
}

// 幂等比对用：忽略服务端补充的字段（seq、acceptedAt）。
export function eventFingerprint(event) {
  const { seq, acceptedAt, senderId, ...rest } = event;
  return digest(rest);
}
