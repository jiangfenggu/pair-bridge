// 合成数据辅助：构造事件序列，不依赖任何真实服务或模型。
export const UI = 'm_ui'; // 发起方 / 前端 / 提问方 / 默认验收人
export const BE = 'm_be'; // 接收方 / 后端 / 实现方

export function recorder(featureId = 'f_refund') {
  let n = 0;
  const events = [];
  const push = (type, fields = {}) => {
    const event = {
      schemaVersion: 1,
      eventId: 'evt_' + String(++n).padStart(3, '0'),
      featureId,
      actorId: BE,
      ...fields,
      type,
    };
    events.push(event);
    return event.eventId;
  };
  return { events, push };
}

export const PLAN_V1 = {
  goal: '退款详情展示对接',
  scope: [
    { id: 'layout', title: '详情页布局' },
    { id: 'amount_calc', title: '金额计算与展示' },
  ],
  fields: [{ name: 'amount', type: 'number', required: true }],
  acceptance: { requiresRealIntegration: true, acceptanceOwner: UI },
};

export function paired(r) {
  r.push('feature.paired', {
    actorId: UI,
    payload: { title: '退款详情', requesterId: UI, receiverId: BE },
  });
}
export function openedHandoff(r, { handoffId = 'h_detail', plan = PLAN_V1, actorId = UI } = {}) {
  r.push('handoff.opened', {
    handoffId,
    revision: 1,
    actorId,
    payload: plan,
  });
  return handoffId;
}
