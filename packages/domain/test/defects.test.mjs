// M0：三个已复现的状态误判。这些用例在 0.2 语义上稳定失败，修复后通过。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  project,
  apply,
  applyAll,
  unresolvedQuestions,
  createGrant,
  evaluateStart,
  acceptancePhase,
  progress,
} from '../index.mjs';
import { UI, BE, recorder, paired, openedHandoff, PLAN_V1 } from './support.mjs';

const NOW = 1_800_000_000_000;

function grantFor(state, scope, extra = {}) {
  return createGrant(state, {
    grantId: 'g_local',
    featureId: 'f_refund',
    handoffId: state.handoff.id,
    planDigest: state.handoff.planDigest,
    version: state.handoff.revision,
    workspaceId: 'ws_backend',
    scope,
    grantedBy: BE,
    source: 'preauthorization',
    expiresAt: NOW + 3600_000,
    ...extra,
  });
}
const start = (state, workItemId, grant) =>
  evaluateStart(state, { workItemId, grant, workspaceId: 'ws_backend', now: NOW });

test('缺陷 1 答复含糊：只有提问方确认当前答复解决，才解除相关阻塞；新问题不阻塞无关任务', () => {
  const r = recorder();
  paired(r);
  const h = openedHandoff(r);
  r.push('question.asked', {
    handoffId: h,
    questionId: 'q_amount',
    actorId: UI,
    payload: { text: '失败时金额为空，这和 0 是一回事吗？', blocks: ['amount_calc'] },
  });
  const a1 = r.push('answer.posted', {
    handoffId: h,
    questionId: 'q_amount',
    actorId: BE,
    payload: { conclusion: '还没查清', basis: 'unknown', unverified: ['失败分支'] },
  });
  let state = project(r.events);
  const grant = grantFor(state, ['amount_calc', 'layout']);

  // 收到答复 ≠ 成功核实：仍阻塞受影响的工作项，自动许可也不能越过。
  assert.deepEqual(unresolvedQuestions(state, 'amount_calc'), ['q_amount']);
  const blocked = start(state, 'amount_calc', grant);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.code, 'blocked_by_question');

  // 答复方不能替提问方宣布解决。
  assert.throws(
    () =>
      apply(state, {
        eventId: 'evt_be_resolve',
        schemaVersion: 1,
        featureId: 'f_refund',
        handoffId: h,
        questionId: 'q_amount',
        type: 'question.resolved',
        actorId: BE,
        payload: { answerId: a1 },
      }),
    (e) => e.code === 'only_asker_resolves'
  );

  // 提问方确认当前答复解决后，阻塞解除。
  r.push('question.resolved', {
    handoffId: h,
    questionId: 'q_amount',
    actorId: UI,
    payload: { answerId: a1 },
  });
  state = project(r.events);
  assert.equal(unresolvedQuestions(state, 'amount_calc').length, 0);
  assert.equal(start(state, 'amount_calc', grant).allowed, true);

  // 新问题只阻塞它声明影响的工作项，不阻塞无关任务。
  r.push('question.asked', {
    handoffId: h,
    questionId: 'q_layout',
    actorId: UI,
    payload: { text: '失败文案怎么写？', blocks: ['layout'] },
  });
  state = project(r.events);
  assert.equal(start(state, 'amount_calc', grant).allowed, true, '无关工作项不被阻塞');
  const layoutBlocked = start(state, 'layout', grant);
  assert.equal(layoutBlocked.allowed, false);
  assert.equal(layoutBlocked.code, 'blocked_by_question');
});

test('缺陷 2 计划已变：许可绑定计划摘要、功能、工作区、版本和范围，实质变更使旧许可失效', () => {
  const r = recorder();
  paired(r);
  const h = openedHandoff(r);
  // 接收方已按原方案获得开工资许。
  const approvedState = project(r.events);
  const grantV1 = grantFor(approvedState, ['amount_calc']);
  assert.equal(start(approvedState, 'amount_calc', grantV1).allowed, true);
  r.push('question.asked', {
    handoffId: h,
    questionId: 'q_amount',
    actorId: UI,
    payload: { text: '失败时金额字段会不会省略？', blocks: ['amount_calc'] },
  });

  // 答复把必填字段改成可省略：实质变更，产生新计划摘要与版本。
  r.push('answer.posted', {
    handoffId: h,
    questionId: 'q_amount',
    actorId: BE,
    payload: {
      conclusion: '失败响应省略 amount 字段',
      basis: 'test',
      planChange: {
        fields: [{ name: 'amount', type: 'number', required: false }],
        affectedItems: ['amount_calc'],
        reason: '失败响应改为省略字段',
      },
    },
  });
  let state = project(r.events);
  assert.equal(state.handoff.revision, 2);
  assert.notEqual(state.handoff.planDigest, approvedState.handoff.planDigest);

  // 旧许可不能沿用到新计划。
  const stale = start(state, 'amount_calc', grantV1);
  assert.equal(stale.allowed, false);
  assert.equal(stale.code, 'plan_changed');
  // 受影响项暂停，无关项未受影响。
  assert.equal(state.work.amount_calc.status, 'paused');
  assert.notEqual(state.work.layout.status, 'paused');

  // 提问方确认这条答复后，阻塞解除，但旧批准仍然失效。
  r.push('question.resolved', {
    handoffId: h,
    questionId: 'q_amount',
    actorId: UI,
    payload: { answerId: r.events.find((e) => e.type === 'answer.posted').eventId },
  });
  state = project(r.events);
  assert.equal(start(state, 'amount_calc', grantV1).code, 'plan_changed');

  // 许可还绑定功能、交接、工作区与范围。
  const fresh = grantFor(state, ['amount_calc']);
  assert.equal(start(state, 'amount_calc', fresh).allowed, true);
  assert.equal(
    evaluateStart(state, {
      workItemId: 'amount_calc',
      grant: fresh,
      workspaceId: 'ws_other',
      now: NOW,
    }).code,
    'workspace_mismatch'
  );
  assert.equal(start(state, 'amount_calc', grantFor(state, ['layout'])).code, 'out_of_scope');
  assert.equal(start(state, 'amount_calc', { ...fresh, featureId: 'f_other' }).code, 'grant_feature_mismatch');
  assert.equal(start(state, 'amount_calc', { ...fresh, version: 1 }).code, 'plan_changed');
  assert.equal(start(state, 'amount_calc', { ...fresh, expiresAt: NOW }).code, 'grant_expired');

  // 许可不能由搭档代签；只有接收方本机用户能签发。
  assert.throws(
    () =>
      createGrant(state, {
        ...fresh,
        grantId: 'g_forged',
        grantedBy: UI,
        source: 'local_user',
      }),
    (e) => e.code === 'not_authorized_granter'
  );
});

test('答复内容不改变外部行为时不产生新版本、不使许可失效', () => {
  const r = recorder();
  paired(r);
  const h = openedHandoff(r);
  r.push('question.asked', {
    handoffId: h,
    questionId: 'q_note',
    actorId: UI,
    payload: { text: '实现写在哪个文件？', blocks: [] },
  });
  const approvedState = project(r.events);
  const grant = grantFor(approvedState, ['amount_calc']);
  r.push('answer.posted', {
    handoffId: h,
    questionId: 'q_note',
    actorId: BE,
    payload: {
      conclusion: '写在 amount 序列化适配层',
      basis: 'read',
      // 计划内容等价，只有措辞/顺序变化。
      planChange: {
        fields: [{ name: 'amount', type: 'number', required: true }],
        scope: [...PLAN_V1.scope].reverse(),
      },
    },
  });
  const state = project(r.events);
  assert.equal(state.handoff.revision, 1, '无行为变化不升版');
  assert.equal(state.handoff.planDigest, approvedState.handoff.planDigest);
  assert.equal(start(state, 'amount_calc', grant).allowed, true);
});

test('缺陷 3 验收不足：提交结果、验收与归档分别记录，约定真实联调时保持待联调', () => {
  const r = recorder();
  paired(r);
  const h = openedHandoff(r);
  r.push('work.started', { handoffId: h, actorId: BE, payload: { workItemId: 'amount_calc' } });
  r.push('result.reported', {
    handoffId: h,
    revision: 1,
    actorId: BE,
    payload: {
      summary: '金额展示逻辑已改完',
      changed: ['amount 展示组件'],
      tests: { localSample: 'passed', mock: 'passed', realIntegration: 'not_tested' },
      unverified: ['真实退款接口联调'],
    },
  });
  let state = project(r.events);

  // 提交结果不等于验收，更不等于归档。
  assert.equal(state.result.revision, 1);
  assert.equal(state.acceptance.status, 'none');
  assert.equal(acceptancePhase(state), 'awaiting_integration');
  assert.equal(progress(state).phase, 'awaiting_integration');

  // 存在未验收项时不能归档。
  assert.throws(
    () =>
      apply(state, {
        eventId: 'evt_archive_early',
        schemaVersion: 1,
        featureId: 'f_refund',
        handoffId: h,
        type: 'feature.archived',
        actorId: UI,
        payload: { expectedRevision: 1 },
      }),
    (e) => e.code === 'acceptance_required'
  );

  // 验收人默认是发起方；答复方不能宣布验收通过。
  const accept = (actorId, realIntegration, eventId) => ({
    eventId,
    schemaVersion: 1,
    featureId: 'f_refund',
    handoffId: h,
    revision: 1,
    type: 'acceptance.recorded',
    actorId,
    payload: { dimensions: { localSample: 'passed', realIntegration } },
  });
  assert.throws(() => apply(state, accept(BE, 'passed', 'evt_acc_be')), (e) => e.code === 'only_acceptance_owner');
  // 约定要真实联调时，只跑 Mock 不能记为验收通过。
  assert.throws(() => apply(state, accept(UI, 'not_tested', 'evt_acc_mock')), (e) => e.code === 'real_integration_required');

  state = apply(state, accept(UI, 'passed', 'evt_acc_ok'));
  assert.equal(acceptancePhase(state), 'accepted');
  assert.equal(state.acceptance.acceptedBy, UI);
  assert.equal(state.acceptance.revision, 1);

  const archived = apply(state, {
    eventId: 'evt_archive',
    schemaVersion: 1,
    featureId: 'f_refund',
    handoffId: h,
    type: 'feature.archived',
    actorId: UI,
    payload: { expectedRevision: 1 },
  });
  assert.equal(acceptancePhase(archived), 'archived');
  // 归档后只读：不再接受业务写入，旧许可也不再可用。
  assert.throws(
    () =>
      apply(archived, {
        eventId: 'evt_late',
        schemaVersion: 1,
        featureId: 'f_refund',
        handoffId: h,
        questionId: 'q_late',
        type: 'question.asked',
        actorId: UI,
        payload: { text: '归档后还能问吗？' },
      }),
    (e) => e.code === 'feature_archived'
  );
  assert.equal(start(archived, 'amount_calc', grantFor(state, ['amount_calc'])).code, 'feature_archived');
});

test('验收由约定验收人之外的成员记录无效，版本不符的验收不能归档', () => {
  const r = recorder();
  paired(r);
  const h = openedHandoff(r);
  r.push('result.reported', {
    handoffId: h,
    revision: 1,
    actorId: BE,
    payload: {
      summary: '本地样例通过',
      tests: { localSample: 'passed', realIntegration: 'passed' },
    },
  });
  let state = project(r.events);
  // 版本 1 验收后，交接修订到版本 2：旧验收不能用于归档。
  state = apply(state, {
    eventId: 'evt_acc',
    schemaVersion: 1,
    featureId: 'f_refund',
    handoffId: h,
    revision: 1,
    type: 'acceptance.recorded',
    actorId: UI,
    payload: { dimensions: { localSample: 'passed', realIntegration: 'passed' } },
  });
  state = apply(state, {
    eventId: 'evt_revise',
    schemaVersion: 1,
    featureId: 'f_refund',
    handoffId: h,
    revision: 2,
    type: 'handoff.revised',
    actorId: UI,
    payload: { goal: '退款详情展示对接（含空值）', affectedItems: ['amount_calc'] },
  });
  assert.notEqual(acceptancePhase(state), 'accepted');
  assert.throws(
    () =>
      apply(state, {
        eventId: 'evt_archive_stale',
        schemaVersion: 1,
        featureId: 'f_refund',
        handoffId: h,
        type: 'feature.archived',
        actorId: UI,
        payload: { expectedRevision: 2 },
      }),
    (e) => e.code === 'acceptance_required' || e.code === 'stale_acceptance'
  );
});

test('applyAll 可重复重放事件序列，状态一致', () => {
  const r = recorder();
  paired(r);
  openedHandoff(r);
  const s1 = project(r.events);
  const s2 = applyAll(s1, r.events);
  assert.equal(s2.seq, s1.seq);
  assert.deepEqual(s2.questions, s1.questions);
});
