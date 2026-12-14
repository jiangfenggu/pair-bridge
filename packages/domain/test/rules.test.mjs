// 问答/开工/验收的边界行为：答复不可被对方代替确认、只能确认当前答复、
// 依据变化重开受影响问题、未决阻塞阻止开工。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { project, apply, createGrant, evaluateStart, unresolvedQuestions } from '../index.mjs';
import { UI, BE, recorder, paired, openedHandoff } from './support.mjs';

function askAndAnswer(r, { q = 'q1', blocks = ['amount_calc'], conclusion = '初答' } = {}) {
  r.push('question.asked', {
    handoffId: 'h_detail',
    questionId: q,
    actorId: UI,
    payload: { text: '疑点', blocks },
  });
  return r.push('answer.posted', {
    handoffId: 'h_detail',
    questionId: q,
    actorId: BE,
    payload: { conclusion, basis: 'read' },
  });
}

test('只能确认当前答复：追问后用旧答复编号确认无效', () => {
  const r = recorder();
  paired(r);
  openedHandoff(r);
  const a1 = askAndAnswer(r);
  r.push('question.followed_up', {
    handoffId: 'h_detail',
    questionId: 'q1',
    actorId: UI,
    payload: { text: '再核对失败分支' },
  });
  assert.throws(
    () =>
      apply(project(r.events), {
        eventId: 'evt_resolve_early',
        schemaVersion: 1,
        featureId: 'f_refund',
        handoffId: 'h_detail',
        questionId: 'q1',
        type: 'question.resolved',
        actorId: UI,
        payload: { answerId: a1 },
      }),
    (e) => e.code === 'not_answered_yet'
  );
  const a2 = r.push('answer.posted', {
    handoffId: 'h_detail',
    questionId: 'q1',
    actorId: BE,
    payload: { conclusion: '失败响应 amount 为 null', basis: 'test' },
  });
  assert.throws(
    () =>
      apply(project(r.events), {
        eventId: 'evt_resolve_old',
        schemaVersion: 1,
        featureId: 'f_refund',
        handoffId: 'h_detail',
        questionId: 'q1',
        type: 'question.resolved',
        actorId: UI,
        payload: { answerId: a1 },
      }),
    (e) => e.code === 'stale_answer'
  );
  const resolved = project([
    ...r.events,
    {
      schemaVersion: 1,
      eventId: 'evt_resolve_ok',
      featureId: 'f_refund',
      handoffId: 'h_detail',
      questionId: 'q1',
      type: 'question.resolved',
      actorId: UI,
      payload: { answerId: a2 },
    },
  ]);
  assert.equal(resolved.questions.q1.status, 'resolved');
  assert.equal(resolved.questions.q1.answers.length, 2);
});

test('未决问题阻止 work.started；确认解决后同一工作项可以开始', () => {
  const r = recorder();
  paired(r);
  openedHandoff(r);
  const a1 = askAndAnswer(r);
  const blocked = project(r.events);
  assert.throws(
    () =>
      apply(blocked, {
        eventId: 'evt_start_early',
        schemaVersion: 1,
        featureId: 'f_refund',
        handoffId: 'h_detail',
        type: 'work.started',
        actorId: BE,
        payload: { workItemId: 'amount_calc' },
      }),
    (e) => e.code === 'blocked_by_question'
  );
  r.push('question.resolved', {
    handoffId: 'h_detail',
    questionId: 'q1',
    actorId: UI,
    payload: { answerId: a1 },
  });
  const state = project(r.events);
  assert.deepEqual(unresolvedQuestions(state, 'amount_calc'), []);
  const started = apply(state, {
    eventId: 'evt_start_ok',
    schemaVersion: 1,
    featureId: 'f_refund',
    handoffId: 'h_detail',
    type: 'work.started',
    actorId: BE,
    payload: { workItemId: 'amount_calc' },
  });
  assert.equal(started.work.amount_calc.status, 'in_progress');
  // 非接收方不能执行工作。
  assert.throws(
    () =>
      apply(project(r.events), {
        eventId: 'evt_start_ui',
        schemaVersion: 1,
        featureId: 'f_refund',
        handoffId: 'h_detail',
        type: 'work.started',
        actorId: UI,
        payload: { workItemId: 'amount_calc' },
      }),
    (e) => e.code === 'only_receiver_works'
  );
});

test('依据变化重开受影响的问题，无关问题与无关工作项保持原状', () => {
  const r = recorder();
  paired(r);
  openedHandoff(r);
  const a1 = askAndAnswer(r, { q: 'q_amount', blocks: ['amount_calc'], conclusion: '以分为单位' });
  r.push('question.resolved', {
    handoffId: 'h_detail',
    questionId: 'q_amount',
    actorId: UI,
    payload: { answerId: a1 },
  });
  const a2 = askAndAnswer(r, { q: 'q_layout', blocks: ['layout'], conclusion: '失败文案显示横线' });
  r.push('question.resolved', {
    handoffId: 'h_detail',
    questionId: 'q_layout',
    actorId: UI,
    payload: { answerId: a2 },
  });
  const before = project(r.events);
  assert.equal(before.questions.q_amount.status, 'resolved');
  assert.equal(before.questions.q_layout.status, 'resolved');

  const after = apply(before, {
    eventId: 'evt_dep',
    schemaVersion: 1,
    featureId: 'f_refund',
    handoffId: 'h_detail',
    type: 'dependency.changed',
    actorId: BE,
    payload: { description: '失败响应改为省略 amount 字段', affectedItems: ['amount_calc'] },
  });
  // 受影响的金额问题重开并保留旧答复；布局问题不受影响。
  assert.equal(after.questions.q_amount.status, 'open');
  assert.equal(after.questions.q_amount.answers.length, 1);
  assert.equal(after.questions.q_layout.status, 'resolved');
  assert.equal(after.work.amount_calc.status, 'paused');
  assert.equal(after.work.layout.status, 'idle');

  const grant = createGrant(after, {
    grantId: 'g1',
    featureId: 'f_refund',
    handoffId: 'h_detail',
    planDigest: after.handoff.planDigest,
    version: after.handoff.revision,
    workspaceId: 'ws_backend',
    scope: ['layout', 'amount_calc'],
    grantedBy: BE,
    source: 'local_user',
  });
  const now = Date.now();
  // 布局可继续；金额仍在等新答复；被暂停的金额项即便有许可也要等复核。
  assert.equal(
    evaluateStart(after, { workItemId: 'layout', grant, workspaceId: 'ws_backend', now }).allowed,
    true
  );
  assert.equal(
    evaluateStart(after, { workItemId: 'amount_calc', grant, workspaceId: 'ws_backend', now }).code,
    'blocked_by_question'
  );
});

test('许可必须绑定完整字段：缺失摘要/版本/范围或预授权无截止时间都会被拒绝', () => {
  const r = recorder();
  paired(r);
  openedHandoff(r);
  const state = project(r.events);
  const good = {
    grantId: 'g1',
    featureId: 'f_refund',
    handoffId: 'h_detail',
    planDigest: state.handoff.planDigest,
    version: 1,
    workspaceId: 'ws_backend',
    scope: ['amount_calc'],
    grantedBy: BE,
    source: 'preauthorization',
    expiresAt: Date.now() + 60_000,
  };
  assert.throws(() => createGrant(state, { ...good, planDigest: '' }), (e) => e.code === 'invalid_grant');
  assert.throws(() => createGrant(state, { ...good, version: undefined }), (e) => e.code === 'invalid_grant');
  assert.throws(() => createGrant(state, { ...good, scope: [] }), (e) => e.code === 'invalid_grant');
  assert.throws(
    () => createGrant(state, { ...good, expiresAt: undefined }),
    (e) => e.code === 'preauthorization_needs_expiry'
  );
  assert.throws(
    () => createGrant(state, { ...good, source: 'peer_message' }),
    (e) => e.code === 'invalid_grant_source'
  );
});
