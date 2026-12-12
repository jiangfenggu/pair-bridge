import { profile, normalized, bind, dispatch } from '../scripts/router.mjs';

export default function pairExtension(pi) {
  let live = null;
  function stop() {
    if (live) clearInterval(live.timer);
    live = null;
  }
  pi.on('session_shutdown', stop);
  pi.on('session_start', stop);
  pi.registerCommand('pair-stop', {
    description: '停止本会话交接监听，保留绑定',
    handler: async (_, ctx) => {
      stop();
      ctx.ui.notify('已停止本会话监听。', 'info');
    },
  });
  pi.registerCommand('pair', {
    description: '绑定当前 Pi 会话并监听一小时。用法 /pair 本机配置名',
    handler: async (arg, ctx) => {
      try {
        const p = profile(arg.trim());
        const session = ctx.sessionManager.getSessionId();
        if (!session) throw Error('缺少当前会话 ID。');
        const bound = bind(p, { type: 'pi', session, cwd: normalized(ctx.cwd) });
        stop();
        const state = { count: 0, busy: false, until: Date.now() + 3600000 };
        live = state;
        const valid = () =>
          live === state &&
          ctx.sessionManager.getSessionId() === session &&
          normalized(ctx.cwd) === bound.cwd;
        const tick = async () => {
          if (live !== state || state.busy) return;
          state.busy = true;
          try {
            if (!valid() || Date.now() >= state.until || state.count >= 20) {
              stop();
              ctx.ui.notify('监听已结束。重新执行 /pair ' + p.name + ' 可以继续。', 'info');
              return;
            }
            if (!ctx.isIdle()) return;
            const result = await dispatch(
              p,
              bound,
              () => valid() && ctx.isIdle(),
              async (text, id) => {
                if (!valid()) throw Error('会话已改变。');
                await pi.sendMessage(
                  { customType: 'pair-handoff', content: text, display: true, details: { id } },
                  { triggerTurn: true, deliverAs: 'followUp' }
                );
              }
            );
            if (result.notified) state.count++;
            if (result.skipped.length && !state.reported) {
              ctx.ui.notify('有文件不完整，请查看 list 中的 skipped。', 'warning');
              state.reported = true;
            }
          } catch (err) {
            if (live === state) {
              stop();
              ctx.ui.notify('交接暂停。' + err.message, 'error');
            }
          } finally {
            state.busy = false;
          }
        };
        state.timer = setInterval(tick, 2500);
        state.timer.unref?.();
        ctx.ui.notify('已监听 ' + p.topic + '，最多一小时或 20 条。/pair-stop 可停用。', 'info');
        await tick();
      } catch (err) {
        ctx.ui.notify(err.message, 'error');
      }
    },
  });
}
