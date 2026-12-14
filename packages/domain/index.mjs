// Pair Bridge 领域状态机（M0）。
// 纯函数：状态由事件序列重建；墙上时间只用于展示与有效期比较，不驱动状态。
// M0 冻结四条互不替代的边界：
//   收到答复 ≠ 提问方确认解决；审批许可绑定计划摘要/功能/工作区/版本/范围；
//   提交结果 ≠ 验收；验收 ≠ 归档。
import {
  normalizePlan,
  planDigest,
  validateEvent,
  eventFingerprint,
  ruleError,
  GRANT_SOURCES,
} from '../protocol/index.mjs';

export const MAX_QUESTIONS = 6;

export function initialState() {
  return {
    featureId: null,
    title: '',
    members: { requester: null, receiver: null },
    handoff: null, // { id, revision, openedBy, plan, planDigest, revisionLog }
    questions: {}, // questionId -> 问题记录
    questionOrder: [],
    work: {}, // workItemId -> { status: 'idle' | 'in_progress' | 'paused', reason? }
    result: null, // 最近一次结果上报（绑定交接版本）
    acceptance: { status: 'none' }, // { status: 'none' | 'recorded', acceptedBy, revision, dimensions }
    archived: false,
    seq: 0,
    applied: {}, // eventId -> 指纹，用于幂等
  };
}

const clone = (s) => structuredClone(s);
const memberOf = (state, id) => id === state.members.requester || id === state.members.receiver;
const receiver = (state) => state.members.receiver;
const acceptanceOwner = (state) => state.handoff.plan.acceptance.acceptanceOwner;

function requireHandoff(state, event) {
  if (!state.handoff)
    throw ruleError('unknown_handoff', '事件引用的交接不存在：' + event.handoffId);
  if (event.handoffId !== state.handoff.id)
    throw ruleError('unknown_handoff', '事件引用的交接与当前功能不一致。');
  return state.handoff;
}
function requireQuestion(state, event) {
  const q = state.questions[event.questionId];
  if (!q) throw ruleError('unknown_question', '事件引用的问题不存在：' + event.questionId);
  return q;
}

export function apply(state, event) {
  validateEvent(event);
  if (state.applied[event.eventId]) {
    const fp = eventFingerprint(event);
    if (state.applied[event.eventId] === fp) return state;
    throw ruleError('event_conflict', '同一事件编号被用于不同内容：' + event.eventId);
  }
  const next = clone(state);
  if (next.featureId && event.featureId !== next.featureId)
    throw ruleError('wrong_feature', '事件不属于当前功能。');
  if (next.archived) throw ruleError('feature_archived', '功能已归档，不再接受业务写入。');

  switch (event.type) {
    case 'feature.paired': {
      if (next.featureId) throw ruleError('already_paired', '功能已经配对。');
      next.featureId = event.featureId;
      next.title = event.payload.title;
      next.members = {
        requester: event.payload.requesterId,
        receiver: event.payload.receiverId,
      };
      break;
    }
    case 'handoff.opened': {
      if (!next.featureId) throw ruleError('not_paired', '请先完成配对。');
      if (next.handoff) throw ruleError('handoff_exists', '已有交接，请使用修订事件。');
      if (!memberOf(next, event.actorId)) throw ruleError('not_member', '非参与者不能发起交接。');
      const plan = normalizePlan({
        goal: event.payload.goal,
        scope: event.payload.scope,
        fields: event.payload.fields ?? [],
        acceptance: event.payload.acceptance,
      });
      next.handoff = {
        id: event.handoffId,
        revision: 1,
        openedBy: event.actorId,
        plan,
        planDigest: planDigest(plan),
        revisionLog: [],
      };
      for (const item of plan.scope) next.work[item.id] = { status: 'idle' };
      break;
    }
    case 'handoff.revised': {
      const h = requireHandoff(next, event);
      applyRevision(next, h, event.payload, {
        revision: event.revision,
        reason: event.payload.reason ?? 'revised',
      });
      break;
    }
    case 'question.asked': {
      requireHandoff(next, event);
      if (next.questions[event.questionId])
        throw ruleError('question_exists', '问题编号已存在。');
      if (next.questionOrder.length >= MAX_QUESTIONS)
        throw ruleError('question_limit', '本次交接已达 6 个关联问题，请交由双方确认。');
      const blocks = event.payload.blocks ?? next.handoff.plan.scope.map((s) => s.id);
      for (const id of blocks)
        if (!next.work[id]) throw ruleError('unknown_work_item', '问题引用了不存在的工作项：' + id);
      const q = {
        id: event.questionId,
        askedBy: event.actorId,
        blocks,
        status: 'open',
        answers: [],
        currentAnswerId: null,
        followUps: [],
        reopenedCount: 0,
      };
      next.questions[q.id] = q;
      next.questionOrder.push(q.id);
      break;
    }
    case 'answer.posted': {
      const q = requireQuestion(next, event);
      const h = next.handoff;
      if (event.actorId === q.askedBy) throw ruleError('self_answer', '提问方不能回答自己的问题。');
      if (q.status !== 'open') throw ruleError('question_not_open', '该问题不在待答复状态。');
      q.status = 'answered';
      q.answers.push(event.eventId);
      q.currentAnswerId = event.eventId;
      q.lastAnswer = {
        eventId: event.eventId,
        conclusion: event.payload.conclusion,
        basis: event.payload.basis,
        unverified: event.payload.unverified ?? [],
        revision: h ? h.revision : null,
      };
      // 答复若改变外部行为约定，按实质变更处理：升版并作废旧许可。
      if (event.payload.planChange) {
        const affected =
          event.payload.planChange.affectedItems ??
          (q.blocks.length ? q.blocks : h.plan.scope.map((s) => s.id));
        applyRevision(next, h, { ...event.payload.planChange, affectedItems: affected }, {
          revision: h.revision + 1,
          reason: event.payload.planChange.reason ?? 'answer_changed_plan',
          skipQuestionId: q.id,
        });
      }
      break;
    }
    case 'question.followed_up': {
      const q = requireQuestion(next, event);
      if (event.actorId !== q.askedBy) throw ruleError('only_asker_follows_up', '只有提问方能追问。');
      if (q.status !== 'answered') throw ruleError('nothing_to_follow_up', '当前没有可追问的答复。');
      q.followUps.push({ eventId: event.eventId, text: event.payload.text });
      q.status = 'open';
      break;
    }
    case 'question.resolved': {
      const q = requireQuestion(next, event);
      if (event.actorId !== q.askedBy) throw ruleError('only_asker_resolves', '只有提问方能确认解决。');
      if (q.status !== 'answered') throw ruleError('not_answered_yet', '当前没有待确认的答复。');
      if (event.payload.answerId !== q.currentAnswerId)
        throw ruleError('stale_answer', '只能对当前答复确认解决。');
      q.status = 'resolved';
      q.resolvedAnswerId = event.payload.answerId;
      q.resolvedAtRevision = next.handoff ? next.handoff.revision : null;
      break;
    }
    case 'question.reopened': {
      const q = requireQuestion(next, event);
      q.status = 'open';
      q.reopenedCount++;
      q.reopenReason = event.payload.reason;
      break;
    }
    case 'dependency.changed': {
      requireHandoff(next, event);
      for (const id of event.payload.affectedItems) {
        if (!next.work[id]) throw ruleError('unknown_work_item', '变更引用了不存在的工作项：' + id);
        next.work[id] = { status: 'paused', reason: 'dependency_changed' };
      }
      // 依据变化：重开受影响且已有结论的问题，保留旧答复作为历史证据。
      for (const id of next.questionOrder) {
        const q = next.questions[id];
        if (q.status === 'open') continue;
        if (!q.blocks.some((b) => event.payload.affectedItems.includes(b))) continue;
        q.status = 'open';
        q.reopenedCount++;
        q.reopenReason = 'dependency_changed';
      }
      break;
    }
    case 'work.started': {
      const h = requireHandoff(next, event);
      if (event.actorId !== receiver(next)) throw ruleError('only_receiver_works', '仅接收方可执行工作。');
      const id = event.payload.workItemId;
      if (!next.work[id]) throw ruleError('unknown_work_item', '工作项不存在：' + id);
      if (next.work[id].status === 'paused' && next.work[id].reason === 'dependency_changed')
        throw ruleError('work_paused', '依据变化后该项待复核，请先确认再开始。');
      const blocking = unresolvedQuestions(next, id);
      if (blocking.length)
        throw ruleError('blocked_by_question', '仍有未解决问题阻塞该工作项：' + blocking.join(', '));
      next.work[id] = { status: 'in_progress', revision: h.revision };
      break;
    }
    case 'work.paused': {
      const id = event.payload.workItemId;
      if (!next.work[id]) throw ruleError('unknown_work_item', '工作项不存在：' + id);
      next.work[id] = { status: 'paused', reason: event.payload.reason };
      break;
    }
    case 'result.reported': {
      const h = requireHandoff(next, event);
      if (event.actorId !== receiver(next)) throw ruleError('only_receiver_reports', '仅接收方可提交结果。');
      if (event.revision !== h.revision)
        throw ruleError('stale_revision', '结果须绑定当前交接版本。');
      next.result = {
        reportedBy: event.actorId,
        revision: h.revision,
        summary: event.payload.summary,
        changed: event.payload.changed ?? [],
        tests: event.payload.tests,
        unverified: event.payload.unverified ?? [],
        eventId: event.eventId,
      };
      break;
    }
    case 'acceptance.recorded': {
      const h = requireHandoff(next, event);
      if (event.actorId !== acceptanceOwner(next))
        throw ruleError('only_acceptance_owner', '只有约定的验收人能记录验收。');
      if (!next.result) throw ruleError('no_result_reported', '还没有可验收的结果。');
      if (event.revision !== h.revision || next.result.revision !== h.revision)
        throw ruleError('stale_revision', '验收须对应最新的结果与交接版本。');
      if (h.plan.acceptance.requiresRealIntegration && event.payload.dimensions.realIntegration !== 'passed')
        throw ruleError('real_integration_required', '约定要真实联调，未通过前不能记为验收通过。');
      next.acceptance = {
        status: 'recorded',
        acceptedBy: event.actorId,
        revision: h.revision,
        dimensions: event.payload.dimensions,
        notes: event.payload.notes ?? '',
        eventId: event.eventId,
      };
      break;
    }
    case 'feature.archived': {
      const h = requireHandoff(next, event);
      if (event.actorId !== acceptanceOwner(next))
        throw ruleError('only_acceptance_owner', '只有约定的验收人能归档。');
      if (event.payload.expectedRevision !== h.revision)
        throw ruleError('stale_revision', '归档须核对当前交接版本。');
      if (next.acceptance.status !== 'recorded')
        throw ruleError('acceptance_required', '还有未验收项，不能归档。');
      if (next.acceptance.revision !== h.revision)
        throw ruleError('stale_acceptance', '当前版本的变更尚未验收，不能归档。');
      next.archived = true;
      next.archivedBy = event.actorId;
      next.archivedRevision = h.revision;
      break;
    }
    default:
      throw ruleError('unknown_event_type', '未知事件类型：' + event.type);
  }
  next.seq = state.seq + 1;
  next.applied = { ...state.applied, [event.eventId]: eventFingerprint(event) };
  return next;
}

// 计划修订：只有外部行为（目标/范围/字段约定/验收要求）真的变化才升版；
// 旧许可因绑定旧计划摘要和版本而自动失效；受影响项暂停并需重新确认，
// 受影响且已有结论的问题重开（正在被本条答复回应的问题除外）。
function applyRevision(state, handoff, change, { revision, reason, skipQuestionId }) {
  const plan = normalizePlan({
    ...handoff.plan,
    ...(change.goal !== undefined ? { goal: change.goal } : {}),
    ...(change.scope !== undefined ? { scope: change.scope } : {}),
    ...(change.fields !== undefined ? { fields: change.fields } : {}),
    ...(change.acceptance !== undefined ? { acceptance: change.acceptance } : {}),
  });
  const nextDigest = planDigest(plan);
  if (nextDigest === handoff.planDigest) return { changed: false };
  if (revision !== handoff.revision + 1) {
    if (revision <= handoff.revision) throw ruleError('stale_revision', '修订号必须大于当前版本。');
    throw ruleError('revision_gap', '修订号必须逐次递增。');
  }
  const affected = [...new Set(change.affectedItems ?? [])];
  const newScope = new Set(plan.scope.map((s) => s.id));
  for (const id of affected)
    if (!newScope.has(id)) throw ruleError('unknown_work_item', '受影响项不在新范围内：' + id);

  handoff.revision = revision;
  handoff.plan = plan;
  handoff.planDigest = nextDigest;
  handoff.revisionLog.push({ revision, digest: nextDigest, affected: [...affected], reason });

  // 工作项：移除已不在范围内的，补齐新增的；受影响项暂停待重新确认。
  for (const id of Object.keys(state.work))
    if (!newScope.has(id)) delete state.work[id];
  for (const item of plan.scope)
    if (!state.work[item.id]) state.work[item.id] = { status: 'idle' };
  for (const id of affected) state.work[id] = { status: 'paused', reason: 'plan_changed' };

  // 被这次变更影响、已有结论的问题需要按新版本重新核实。
  for (const id of state.questionOrder) {
    if (id === skipQuestionId) continue;
    const q = state.questions[id];
    if (q.status === 'open') continue;
    if (!q.blocks.some((b) => affected.includes(b))) continue;
    q.status = 'open';
    q.reopenedCount++;
    q.reopenReason = 'plan_changed';
  }
  return { changed: true };
}

export function applyAll(state, events) {
  return events.reduce((s, e) => apply(s, e), state);
}
export function project(events) {
  return applyAll(initialState(), events);
}

// 未解决的问题：答复落地后仍待提问方确认；只有提问方对当前答复确认解决才解除阻塞。
// blocks 声明受影响的工作项，因此新问题只阻塞它自己声明的工作项。
export function unresolvedQuestions(state, workItemId) {
  return state.questionOrder.filter((id) => {
    const q = state.questions[id];
    if (q.status === 'resolved') return false;
    if (!workItemId) return true;
    return q.blocks.includes(workItemId);
  });
}

// 本机许可：绑定功能、交接、计划摘要、版本、工作区与范围；不得由搭档代签。
export function createGrant(state, input) {
  if (!state.handoff) throw ruleError('unknown_handoff', '尚无可许可的交接。');
  if (!GRANT_SOURCES.includes(input.source))
    throw ruleError('invalid_grant_source', '许可来源必须是本机用户确认或本机预授权。');
  if (input.grantedBy !== receiver(state))
    throw ruleError('not_authorized_granter', '只有接收方本机用户能签发许可，搭档或模型生成的同意不算。');
  if (input.featureId !== state.featureId) throw ruleError('grant_feature_mismatch', '许可功能不匹配。');
  if (input.handoffId !== state.handoff.id) throw ruleError('grant_handoff_mismatch', '许可交接不匹配。');
  if (typeof input.planDigest !== 'string' || !input.planDigest)
    throw ruleError('invalid_grant', '许可必须绑定计划摘要。');
  if (!Number.isInteger(input.version))
    throw ruleError('invalid_grant', '许可必须绑定交接版本。');
  if (!Array.isArray(input.scope) || !input.scope.length)
    throw ruleError('invalid_grant', '许可必须限定范围。');
  for (const id of input.scope)
    if (!state.work[id]) throw ruleError('unknown_work_item', '许可范围包含未知工作项：' + id);
  if (input.source === 'preauthorization' && !Number.isFinite(input.expiresAt))
    throw ruleError('preauthorization_needs_expiry', '预授权必须带截止时间。');
  return Object.freeze({
    grantId: input.grantId,
    featureId: input.featureId,
    handoffId: input.handoffId,
    planDigest: input.planDigest,
    version: input.version,
    workspaceId: input.workspaceId,
    scope: [...input.scope],
    grantedBy: input.grantedBy,
    source: input.source,
    expiresAt: input.expiresAt ?? null,
  });
}

// 开工前检查：归档/范围 → 许可绑定 → 未决阻塞 → 暂停项。
export function evaluateStart(state, { workItemId, grant, workspaceId, now = Date.now() } = {}) {
  const deny = (code, message, extra = {}) => ({ allowed: false, code, message, ...extra });
  if (state.archived) return deny('feature_archived', '功能已归档，旧许可不再可用。');
  if (!state.handoff) return deny('no_handoff', '还没有交接。');
  if (!state.work[workItemId]) return deny('unknown_work_item', '工作项不在范围内：' + workItemId);
  if (!grant) return deny('no_grant', '需要本机用户确认或有效的预授权。');
  if (!GRANT_SOURCES.includes(grant.source))
    return deny('invalid_grant_source', '许可来源无效。');
  if (grant.grantedBy !== receiver(state))
    return deny('not_authorized_granter', '搭档或模型生成的同意不算本机许可。');
  if (grant.featureId !== state.featureId)
    return deny('grant_feature_mismatch', '许可绑定的功能不匹配。');
  if (grant.handoffId !== state.handoff.id)
    return deny('grant_handoff_mismatch', '许可绑定的交接不匹配。');
  if (grant.planDigest !== state.handoff.planDigest || grant.version !== state.handoff.revision)
    return deny('plan_changed', '方案或版本已变化，旧许可失效，需要重新确认。');
  if (grant.workspaceId !== workspaceId)
    return deny('workspace_mismatch', '许可不适用于当前工作区。');
  if (!Array.isArray(grant.scope) || !grant.scope.includes(workItemId))
    return deny('out_of_scope', '该工作项不在许可范围内。');
  if (grant.expiresAt !== null && grant.expiresAt !== undefined && now >= grant.expiresAt)
    return deny('grant_expired', '许可已过期。');
  const blocking = unresolvedQuestions(state, workItemId);
  if (blocking.length)
    return deny('blocked_by_question', '仍有未解决问题阻塞该工作项。', { blocking });
  const work = state.work[workItemId];
  if (work.status === 'paused' && work.reason === 'dependency_changed')
    return deny('work_paused', '依据变化后该项待复核。');
  return { allowed: true, code: null };
}

// 验收阶段独立于问题与开工状态。
export function acceptancePhase(state) {
  if (state.archived) return 'archived';
  const h = state.handoff;
  if (
    state.acceptance.status === 'recorded' &&
    h &&
    state.acceptance.revision === h.revision
  )
    return 'accepted';
  if (
    state.result &&
    h &&
    state.result.revision === h.revision &&
    state.acceptance.revision !== h.revision
  ) {
    if (h.plan.acceptance.requiresRealIntegration && state.result.tests.realIntegration !== 'passed')
      return 'awaiting_integration';
    return 'awaiting_acceptance';
  }
  if (Object.values(state.work).some((w) => w.status === 'in_progress')) return 'in_progress';
  return 'discussion';
}

export function progress(state) {
  return {
    phase: acceptancePhase(state),
    title: state.title,
    revision: state.handoff ? state.handoff.revision : null,
    questions: state.questionOrder.map((id) => {
      const q = state.questions[id];
      return { id, status: q.status, blocks: q.blocks, reopened: q.reopenedCount };
    }),
    unresolved: unresolvedQuestions(state),
    work: { ...state.work },
    result: state.result,
    acceptance: state.acceptance,
    archived: state.archived,
  };
}
