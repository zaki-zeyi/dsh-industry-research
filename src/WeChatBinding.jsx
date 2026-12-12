import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MessageCircle } from 'lucide-react';
import { BindingDialog } from './ReleaseFeishuBinding.jsx';

const labels = {
  unavailable: '请在 DSH 工作台中绑定微信。',
  unbound: '尚未绑定个人微信。',
  waiting_message: '已扫码绑定。请在微信里给机器人发一条消息，开启对话与推送。',
  ready: '已绑定微信，可以在微信里与 DSH Agent 对话。',
  offline: '微信机器人暂时离线，正在重连。',
  expired: '微信绑定已过期，请解绑后重新扫码。',
  error: '微信绑定状态异常，请解绑后重新扫码。',
};
const phases = {
  waiting: '使用个人微信扫描下方二维码。',
  scanned: '已扫码，请在微信里确认绑定。',
  verification: '请输入微信显示的验证码。',
  expired: '二维码已过期，请重新获取。',
  failed: '未能生成二维码，请重试。',
};
const active = flow => ['waiting', 'scanned', 'verification'].includes(flow?.state);

async function request(signal, path = '', method = 'GET', data) {
  const response = await fetch('/api/wechat' + path, {
    method, cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
    ...(data && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }),
  });
  if (!response.ok) throw new Error();
  return response.json();
}

export function WeChatBindingButton() {
  const [open, setOpen] = useState(false);
  return <><button type="button" className="industry-top-compact" aria-label="绑定微信" aria-haspopup="dialog" title="绑定微信" onClick={() => setOpen(true)}>
    <MessageCircle size={14} aria-hidden="true"/><span className="industry-top-label">绑定微信</span>
  </button>{open && createPortal(<WeChatDialog onClose={() => setOpen(false)}/>, document.body)}</>;
}

function WeChatDialog({ onClose }) {
  const [snapshot, setSnapshot] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [readFailed, setReadFailed] = useState(false);
  const activity = useRef(null);

  useEffect(() => {
    const session = activity.current = { schedule: () => { session.timer = setTimeout(poll, 1500); } };
    async function poll(initial = false) {
      const controller = session.controller = new AbortController();
      try {
        let state = await request(controller.signal);
        controller.signal.throwIfAborted();
        if (initial && state.state === 'unbound' && !state.flow) {
          session.writing = true;
          setBusy(true);
          state = await request(controller.signal, '/bind', 'POST', {});
        }
        if (!controller.signal.aborted) { setSnapshot(state); setReadFailed(false); }
      } catch {
        if (!controller.signal.aborted) setReadFailed(true);
      } finally {
        if (!controller.signal.aborted) { session.writing = false; setBusy(false); session.schedule(); }
      }
    }
    void poll(true);
    return () => { clearTimeout(session.timer); session.controller?.abort(); activity.current = null; };
  }, []);

  async function update(path, method, data, close = false) {
    const session = activity.current;
    if (!session || session.writing) return;
    clearTimeout(session.timer);
    session.controller?.abort();
    const controller = session.controller = new AbortController();
    session.writing = true;
    setBusy(true);
    setError('');
    try {
      const state = await request(controller.signal, path, method, data);
      if (!controller.signal.aborted) { setSnapshot(state); setReadFailed(false); if (close) onClose(); }
    } catch {
      if (!controller.signal.aborted) setError('微信绑定操作未完成，请重试。');
    } finally {
      if (!controller.signal.aborted) { session.writing = false; setBusy(false); session.schedule(); }
    }
  }

  const state = snapshot?.state, flow = snapshot?.flow;
  const qr = flow?.state === 'waiting' && /^data:image\/png;base64,/.test(flow.qr) ? flow.qr : null;
  const cancel = (close = false) => update('/cancel', 'POST', { id: flow.id }, close);
  return <BindingDialog title="绑定微信" Icon={MessageCircle} closeLabel="关闭微信绑定" busy={busy} onClose={() => active(flow) ? cancel(true) : onClose()}>
    <p className="modal-intro">连接个人微信后，可与 DSH Agent 私聊，并接收已归档报告的标题和链接。</p>
    <p role="status">{busy ? '正在处理微信绑定…' : phases[flow?.state] ?? labels[state] ?? (readFailed ? '微信绑定状态未知。' : '正在读取微信绑定状态…')}</p>
    {(error || readFailed) && <p className="form-error" role="alert">{error || '暂时无法读取微信绑定状态，正在重试。'}</p>}
    {qr && <div className="binding-qr"><img src={qr} alt="个人微信绑定二维码"/></div>}
    {flow?.state === 'verification' && <form key={flow.id} className="binding-task-actions" onSubmit={event => {
      event.preventDefault();
      const code = new FormData(event.currentTarget).get('code');
      if (/^\d{4,8}$/.test(code)) void update('/verify', 'POST', { id: flow.id, code });
    }}>
      <input name="code" aria-label="微信验证码" placeholder="4–8 位验证码" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{4,8}" maxLength={8} size={14} required disabled={busy}/>
      <button type="submit" className="primary" disabled={busy}>提交验证码</button>
    </form>}
    {snapshot?.lastDelivery === 'sent' && <p>最近一次推送：已发送。</p>}
    {snapshot?.lastDelivery === 'failed' && <p>最近一次推送未确认送达，不会自动重发。</p>}
    <div className="modal-footer">
      {state === 'unbound' && !active(flow) && <button type="button" className="primary" disabled={busy} onClick={() => update('/bind', 'POST', {})}>获取二维码</button>}
      {active(flow) && <button type="button" className="secondary" disabled={busy} onClick={() => cancel()}>取消扫码</button>}
      {state && !['unavailable', 'unbound'].includes(state) && <button type="button" className="secondary" disabled={busy} onClick={() => update('', 'DELETE', {})}>解绑微信</button>}
    </div>
  </BindingDialog>;
}
