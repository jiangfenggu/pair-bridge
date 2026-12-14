import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SCHEMA_VERSION,
  createEvent,
  validateEvent,
  planDigest,
  stableStringify,
  eventFingerprint,
  ProtocolError,
} from '../index.mjs';

const base = {
  featureId: 'f_refund',
  handoffId: 'h_detail',
  actorId: 'm_be',
};

test('createEvent 生成信封并校验必填载荷', () => {
  const e = createEvent({
    ...base,
    type: 'result.reported',
    revision: 1,
    payload: {
      summary: '本地样例通过',
      tests: { localSample: 'passed', mock: 'passed', realIntegration: 'not_tested' },
    },
  });
  assert.equal(e.schemaVersion, SCHEMA_VERSION);
  assert.match(e.eventId, /^evt_[0-9a-f]{16}$/);
  assert.equal(e.handoffId, 'h_detail');

  const bad = [
    { type: 'unknown.event' },
    { type: 'question.asked', questionId: 'q1', payload: { text: '?' } }, // 缺 handoffId
    { type: 'question.asked', handoffId: 'h', questionId: 'q1', payload: { text: ' ' } },
    { type: 'answer.posted', handoffId: 'h', questionId: 'q1', payload: { conclusion: 'x', basis: 'guess' } },
    { type: 'question.resolved', handoffId: 'h', questionId: 'q1', payload: {} },
    {
      type: 'handoff.opened',
      handoffId: 'h',
      revision: 1,
      payload: {
        goal: 'x',
        scope: [],
        acceptance: { requiresRealIntegration: true, acceptanceOwner: 'm_ui' },
      },
    },
    {
      type: 'result.reported',
      handoffId: 'h',
      revision: 1,
      payload: { summary: 'x', tests: { localSample: 'passed', realIntegration: 'ok' } },
    },
    { type: 'feature.archived', handoffId: 'h', payload: { expectedRevision: 'x' } },
  ];
  for (const b of bad) {
    assert.throws(
      () =>
        validateEvent({
          schemaVersion: 1,
          eventId: 'evt_x',
          featureId: 'f_refund',
          actorId: 'm_be',
          ...b,
        }),
      (err) => err instanceof ProtocolError,
      JSON.stringify(b)
    );
  }
});

test('planDigest 只随外部行为变化：字段顺序与范围措辞不影响摘要', () => {
  const plan = {
    goal: '退款详情展示对接',
    scope: [
      { id: 'layout', title: '详情页布局' },
      { id: 'amount_calc', title: '金额计算与展示' },
    ],
    fields: [
      { name: 'amount', type: 'number', required: true },
      { name: 'currency', type: 'string', required: false },
    ],
    acceptance: { requiresRealIntegration: true, acceptanceOwner: 'm_ui' },
  };
  const d = planDigest(plan);
  // 键顺序、范围项顺序、描述文字、字段顺序都不改变摘要。
  assert.equal(
    planDigest({
      acceptance: plan.acceptance,
      scope: [...plan.scope].reverse().map((s) => ({ title: '改写后的描述', id: s.id })),
      fields: [...plan.fields].reverse(),
      goal: plan.goal,
    }),
    d
  );
  // 必填性、范围项、验收要求的变化改变摘要。
  assert.notEqual(
    planDigest({
      ...plan,
      fields: [
        { name: 'amount', type: 'number', required: false },
        { name: 'currency', type: 'string', required: false },
      ],
    }),
    d
  );
  assert.notEqual(planDigest({ ...plan, scope: plan.scope.slice(0, 1) }), d);
  assert.notEqual(
    planDigest({ ...plan, acceptance: { ...plan.acceptance, requiresRealIntegration: false } }),
    d
  );
  assert.notEqual(
    planDigest({ ...plan, acceptance: { ...plan.acceptance, acceptanceOwner: 'm_be' } }),
    d
  );
});

test('事件指纹忽略服务端补充字段，用于幂等比对', () => {
  const e = createEvent({
    ...base,
    type: 'question.asked',
    questionId: 'q1',
    payload: { text: '金额单位？' },
  });
  const served = { ...e, seq: 7, acceptedAt: '2026-12-12T00:00:00.000Z', senderId: 'm_ui' };
  assert.equal(eventFingerprint(served), eventFingerprint(e));
  assert.notEqual(eventFingerprint({ ...served, payload: { text: '别的' } }), eventFingerprint(e));
  assert.equal(stableStringify({ b: 1, a: [2, { d: 4, c: 3 }] }), '{"a":[2,{"c":3,"d":4}],"b":1}');
});
