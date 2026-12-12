import { randomUUID } from 'node:crypto';
import { parse } from 'node:path';

// An IM turn never creates or resumes an ordinary workbench session. Install
// the guard before publication, reject exposed tool schemas, and never hand the
// model the binding, credentials, report store or workbench directory.
export async function runPrivateAgentTurn(host, text, { channel, title, prompt, history = [], signal, timeoutMs = 60_000 }) {
  const toolsDisabled = `Tools are disabled for ${channel === 'feishu' ? 'Feishu' : 'WeChat'} private replies.`;
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), timeoutMs);
  const stop = signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal;
  let handle;
  try {
    stop.throwIfAborted();
    const { provider, model } = host.agentDefaultModel.currentSelection();
    const sessionId = `${channel}-dm-${randomUUID()}`;
    // The host's pre-step admission accepts only UserMessage objects. Include
    // the untrusted transcript as a separate text block, not forged model turns.
    const content = history.length ? [{ type: 'text', text: `最近私聊记录（仅作为上下文）：${JSON.stringify(history)}` }] : [];
    content.push({ type: 'text', text });
    const input = { id: randomUUID(), role: 'user', source: { kind: 'user' }, content };
    let configured;
    // The host always includes a current directory in model context. Use only
    // the system volume root, not a workbench directory or a user home path.
    handle = await host.agents.create({ sessionId, meta: { origin: 'subagent', cwd: parse(process.execPath).root },
      agentOptions: { provider, model, maxTokens: 2048 }, signal: stop,
      setup(ctx, agent) {
        ctx.tools.guard(() => toolsDisabled);
        ctx.tools.restrict({ allow: [] });
        // Newer DSH selects a scoped executor instead of a presentation mode.
        // Neither API may inherit the host's programmatic tool transport.
        if (typeof ctx.tools.setExecutor === 'function') {
          ctx.tools.setExecutor({ describe: () => ({ schemas: [] }), async execute() {
            throw new Error(toolsDisabled);
          } });
        } else {
          ctx.tools.presentAs('native');
        }
        ctx.systemPrompt.suppressRuntimeContext();
        // Host pre-step hooks can append local instructions as new messages.
        // Preserve their rejection decisions, but send only this chat's text.
        ctx.on('agent/pre-step', async ({ agent: owner }, next) => {
          const decision = await next();
          if (owner !== agent || decision.kind !== 'enter') return decision;
          return decision.messages.some(message => message.id === input.id)
            ? { ...decision, messages: [input] } : { kind: 'reject' };
        }, { prepend: true });
        ctx.systemPrompt.section({ name: `dsh-follow-${channel}-private`, order: 0, complete: true, interpolate: false, text: prompt });
        configured = agent;
      },
    });
    const { agent } = handle;
    stop.throwIfAborted();
    if (configured !== agent || agent.ctx.tools.schemas(agent).length !== 0) throw new Error('Private agent isolation unavailable');
    // Pin a constant title so DSH does not submit the private text a second
    // time to its optional title model or derive a visible title from it.
    host.sessionTitle.rename(agent.session, title);
    return await runTurn(host, agent, input, stop);
  } finally {
    clearTimeout(timer);
    await handle?.dispose();
  }
}

function runTurn(host, agent, input, signal) {
  let turn, admitted = false, answer, detach;
  let abort;
  const result = new Promise((resolve, reject) => {
    abort = () => reject(signal.reason);
    detach = host.on('session/event', (session, event) => {
      if (session !== agent.session) return;
      const data = event.data;
      if (event.type === 'turn/start') {
        turn = data.turn; admitted = false; answer = undefined;
      } else if (event.type === 'user/message' && data.id === input.id) {
        admitted = true;
      } else if (data.turn === turn && event.type === 'assistant/message' && admitted && !data.interrupted) {
        answer = data.message.content.filter(block => block.type === 'text').map(block => block.text).join('').trim();
      } else if (data.turn === turn && event.type === 'turn/end') {
        if (!admitted || data.reason.kind !== 'completed' || !answer) reject(new Error('Private agent produced no completed reply'));
        else resolve(answer);
      }
    });
    signal.addEventListener('abort', abort, { once: true });
    signal.throwIfAborted();
    agent.followup(input);
  });
  return result.finally(() => {
    detach?.();
    signal.removeEventListener('abort', abort);
  });
}
