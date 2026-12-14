// 由 0.2 原型 dialog.test.mjs 迁移的领域层等价用例（同一业务场景，用事件表达）。
// 其中把已知缺陷当成预期的断言会在修复后同步更新，并注明原行为与理由。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  project,
  apply,
  applyAll,
  unresolvedQuestions,
  createGrant,
  evaluateStart,
} from '../index.mjs';
import { UI, BE, recorder, paired, openedHandoff } from './support.mjs';

const digestOf = (state) => state.handoff.planDigest;

test('direct questions before approval, follow-up after answer, explicit resolution', () => {
  const r = recorder();
  paired(r);
  const h = openedHandoff(r);
  const q1 = r.push('question.asked', {
    handoffId: h,
    questionId: 'q_amount',
    actorId: UI,
    payload: { text: '失败时金额为空和 0 是一回事吗？', blocks: ['amount_calc'] },
  });
  const a1 = r.push('answer.posted', {
    handoffId: h,
    questionId: 'q_amount',
    actorId: BE,
    payload: { conclusion: '成功记录都返回金额', basis: 'read', unverified: ['失败分支'] },
  });
  // 第一次答复不足以确认解决：追问沿用当前问题，保留第一次答复。
  r.push('question.followed_up', {
    handoffId: h,
    questionId: 'q_amount',
    actorId: UI,
    payload: { text: '请核对失败分支：字段是 null、0 还是省略？' },
  });
  const a2 = r.push('answer.posted', {
    handoffId: h,
    questionId: 'q_amount',
    actorId: BE,
    payload: { conclusion: '失败响应 amount 为 null', basis: 'test', unverified: ['真实测试环境'] },
  });
  r.push('question.resolved', {
    handoffId: h,
    questionId: 'q_amount',
    actorId: UI,
    payload: { answerId: a2 },
  });

  const state = project(r.events);
  const q = state.questions.q_amount;
  assert.equal(q.status, 'resolved');
  assert.deepEqual(q.answers, [a1, a2], '追问不丢第一次答复');
  assert.equal(q.currentAnswerId, a2);
  assert.deepEqual(unresolvedQuestions(state, 'amount_calc'), []);
  assert.equal(state.archived, false);
});

test('auto mode permits start within scope once blocking questions are cleared', () => {
  const r = recorder();
  paired(r);
  const h = openedHandoff(r);
  r.push('question.asked', {
    handoffId: h,
    questionId: 'q_amount',
    actorId: UI,
    payload: { text: '空值怎么展示？', blocks: ['amount_calc'] },
  });
  r.push('answer.posted', {
    handoffId: h,
    questionId: 'q_amount',
    actorId: BE,
    payload: { conclusion: '还没查清', basis: 'unknown', unverified: ['失败分支'] },
  });
  const answered = project(r.events);

  const grant = createGrant(answered, {
    grantId: 'g_auto',
    featureId: 'f_refund',
    handoffId: h,
    planDigest: digestOf(answered),
    version: answered.handoff.revision,
    workspaceId: 'ws_backend',
    scope: ['amount_calc'],
    grantedBy: BE,
    source: 'preauthorization',
    expiresAt: Date.now() + 3600_000,
  });
  // 原 0.2 断言：收到答复即 pending 清空，自动模式可直接开工（当时把缺陷当成预期）。
  // 修复后（缺陷 1）：答复“还没查清”不足以解除阻塞，只有提问方确认解决后才允许。
  assert.equal(
    evaluateStart(answered, {
      workItemId: 'amount_calc',
      grant,
      workspaceId: 'ws_backend',
    }).code,
    'blocked_by_question'
  );
  r.push('question.resolved', {
    handoffId: h,
    questionId: 'q_amount',
    actorId: UI,
    payload: { answerId: r.events[3].eventId },
  });
  const resolved = project(r.events);
  assert.equal(
    evaluateStart(resolved, {
      workItemId: 'amount_calc',
      grant,
      workspaceId: 'ws_backend',
    }).allowed,
    true
  );
});

test('the other end can ask back and no more than six questions share one handoff', () => {
  const r = recorder();
  paired(r);
  const h = openedHandoff(r);
  const q = r.push('question.asked', {
    handoffId: h,
    questionId: 'q1',
    actorId: UI,
    payload: { text: '疑点？' },
  });
  r.push('question.asked', {
    handoffId: h,
    questionId: 'q1_back',
    actorId: BE,
    payload: { text: '反问：前端用什么单位？' },
  });
  r.push('answer.posted', {
    handoffId: h,
    questionId: 'q1_back',
    actorId: UI,
    payload: { conclusion: '分', basis: 'read' },
  });
  r.push('answer.posted', {
    handoffId: h,
    questionId: 'q1',
    actorId: BE,
    payload: { conclusion: '以分为单位', basis: 'test' },
  });
  for (let i = 2; i <= 6; i++) {
    r.push('question.asked', {
      handoffId: h,
      questionId: 'q' + i,
      actorId: UI,
      payload: { text: '疑点 ' + i },
    });
    r.push('answer.posted', {
      handoffId: h,
      questionId: 'q' + i,
      actorId: BE,
      payload: { conclusion: '答复 ' + i, basis: 'read' },
    });
  }
  assert.throws(
    () =>
      apply(project(r.events), {
        eventId: 'evt_over',
        schemaVersion: 1,
        featureId: 'f_refund',
        handoffId: h,
        questionId: 'q7',
        type: 'question.asked',
        actorId: UI,
        payload: { text: '第 7 个' },
      }),
    (e) => e.code === 'question_limit'
  );
});

test('events referencing unknown handoff or question are rejected', () => {
  const r = recorder();
  paired(r);
  const state = project(r.events);
  assert.throws(
    () =>
      apply(state, {
        eventId: 'evt_x',
        schemaVersion: 1,
        featureId: 'f_refund',
        handoffId: 'h_missing',
        questionId: 'q_x',
        type: 'question.asked',
        actorId: UI,
        payload: { text: '?' },
      }),
    (e) => e.code === 'unknown_handoff'
  );
  const h = openedHandoff(r);
  assert.throws(
    () =>
      apply(project(r.events), {
        eventId: 'evt_y',
        schemaVersion: 1,
        featureId: 'f_refund',
        handoffId: h,
        questionId: 'q_missing',
        type: 'answer.posted',
        actorId: BE,
        payload: { conclusion: 'x', basis: 'read' },
      }),
    (e) => e.code === 'unknown_question'
  );
});

test('replaying the same event is idempotent, conflicting payload is rejected', () => {
  const r = recorder();
  paired(r);
  openedHandoff(r);
  const state = project(r.events);
  assert.deepEqual(applyAll(state, r.events).questions, state.questions);
  assert.equal(applyAll(state, r.events).seq, state.seq);
  const dup = { ...r.events[1], payload: { ...r.events[1].payload, goal: '不同的目标' } };
  assert.throws(() => apply(state, dup), (e) => e.code === 'event_conflict');
});
