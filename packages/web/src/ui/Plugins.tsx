import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { PluginInfo } from '@ccpocket/shared';
import { newReqId, useStore } from '../lib/store';
import { IconPlug } from './icons';

type Action = PluginInfo['actions'][number];

/** Buttons and forms contributed by plugins installed on the PC (~/.ccpocket/plugins). Renders nothing when there are none. */
export function Plugins() {
  const online = useStore((s) => s.linkState.agentOnline && s.linkState.ws === 'open');
  const toast = useStore((s) => s.toast);
  const nav = useNavigate();
  const [plugins, setPlugins] = useState<PluginInfo[]>([]);
  const [open, setOpen] = useState<{ plugin: string; action: Action } | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!online) return;
    useStore.getState().request({ t: 'plugins.list', reqId: newReqId() }).then((r) => setPlugins(r.plugins ?? [])).catch(() => undefined);
  }, [online]);

  if (!plugins.length) return null;

  const run = async () => {
    if (!open) return;
    setBusy(true);
    try {
      const r = await useStore.getState().request({ t: 'plugin.run', reqId: newReqId(), plugin: open.plugin, action: open.action.id, values });
      if (!r.ok) { toast(r.error ?? 'The plugin failed', 'error'); return; }
      if (r.text) toast(r.text, 'info');
      setOpen(null); setValues({});
      if (r.projectId) nav(`/app/p/${r.projectId}`);
    } catch (e) { toast((e as Error).message, 'error'); }
    finally { setBusy(false); }
  };

  return (
    <>
      {plugins.map((p) => (
        <section key={p.id} className="card plugin" data-testid={`plugin-${p.id}`}>
          <div className="row nowrap"><span className="tile sm"><IconPlug /></span><div className="grow"><b>{p.name}</b>{p.description && <div className="dim xs">{p.description}</div>}</div></div>
          <div className="row">
            {p.actions.map((a) => (
              <button key={a.id} className={open?.plugin === p.id && open.action.id === a.id ? 'primary' : ''} onClick={() => { setOpen({ plugin: p.id, action: a }); setValues({}); }} data-testid={`plugin-${p.id}-${a.id}`}>{a.label}</button>
            ))}
          </div>
          {open?.plugin === p.id && (
            <form className="stack" onSubmit={(e) => { e.preventDefault(); void run(); }}>
              {open.action.description && <div className="dim small">{open.action.description}</div>}
              {open.action.fields.map((f) => (
                <label key={f.name} className="field"><span className="dim xs">{f.label}{f.required ? ' *' : ''}</span>
                  {f.kind === 'textarea'
                    ? <textarea rows={4} placeholder={f.placeholder} value={values[f.name] ?? ''} onChange={(e) => setValues({ ...values, [f.name]: e.target.value })} data-testid={`plugin-field-${f.name}`} />
                    : <input placeholder={f.placeholder} value={values[f.name] ?? ''} onChange={(e) => setValues({ ...values, [f.name]: e.target.value })} data-testid={`plugin-field-${f.name}`} />}
                </label>
              ))}
              <div className="row"><button type="submit" className="primary" disabled={busy} data-testid="plugin-run">{busy ? 'Running…' : open.action.label}</button><button type="button" className="ghost" onClick={() => setOpen(null)}>Cancel</button></div>
              <div className="dim small">Runs code on your PC, so your fingerprint is asked once more.</div>
            </form>
          )}
        </section>
      ))}
    </>
  );
}
