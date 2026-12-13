import { create } from 'zustand';
import type { ActivityEvent, AgentMsg, GitStatus, JoinRequest, PhoneMsg, ProjectInfo, RecentProject, SecurityAlert, ShareEvent, ShareInfo } from '@ccpocket/shared';
import { Link, type LinkState } from './link';
import { clearIdentity, loadIdentity, type Identity } from './identity';
import { api } from './api';
import { setStepUpUntil } from './auth';

export type Phase = 'boot' | 'unpaired' | 'locked' | 'ready';
export interface Toast { id: number; text: string; kind: 'error' | 'info' }

interface State {
  phase: Phase;
  identity: Identity | null;
  link: Link | null;
  linkState: LinkState;
  agentName: string;
  genericPush: boolean;
  autoContinue: boolean;
  projects: ProjectInfo[];
  recent: RecentProject[];
  events: ActivityEvent[];
  shares: ShareInfo[];
  shareEvents: ShareEvent[];
  joins: JoinRequest[];
  alerts: SecurityAlert[];
  toasts: Toast[];
  banner: { text: string; projectId: string } | null;
  boot(): Promise<void>;
  unlocked(): Promise<void>;
  lock(): void;
  revoked(): Promise<void>;
  toast(text: string, kind?: Toast['kind']): void;
  setBanner(b: State['banner']): void;
  send(m: PhoneMsg): Promise<void>;
  request<T extends Extract<AgentMsg, { t: 'result' }>>(m: PhoneMsg & { reqId: string }): Promise<T>;
  refreshProjects(): void;
}

type TermEvent = { kind: 'replay' | 'data'; data: string } | { kind: 'exit'; code: number | null };
const termListeners = new Map<string, Set<(e: TermEvent) => void>>();
export function onTerminal(projectId: string, fn: (e: TermEvent) => void) {
  let s = termListeners.get(projectId);
  if (!s) termListeners.set(projectId, (s = new Set()));
  s.add(fn);
  return () => { s!.delete(fn); };
}

const pending = new Map<string, { resolve: (m: never) => void; reject: (e: Error) => void; timer: number }>();
let seq = 0;
export const newReqId = () => `r${Date.now().toString(36)}${(seq++).toString(36)}`;

export const useStore = create<State>((set, get) => ({
  phase: 'boot', identity: null, link: null,
  linkState: { ws: 'connecting', agentOnline: false, offlineSince: null, downSince: null },
  agentName: 'your PC', genericPush: false, autoContinue: true, projects: [], recent: [], events: [], shares: [], shareEvents: [], joins: [], alerts: [], toasts: [], banner: null,

  async boot() {
    if (get().phase !== 'boot' && get().phase !== 'unpaired') return;
    const identity = await loadIdentity();
    if (!identity) { set({ phase: 'unpaired', identity: null }); return; }
    set({ identity, phase: 'locked' });
  },

  async unlocked() {
    const identity = get().identity ?? (await loadIdentity());
    if (!identity) { set({ phase: 'unpaired' }); return; }
    try { const me = await api<{ stepUpValidUntil: number }>('/api/me'); setStepUpUntil(me.stepUpValidUntil); } catch { /* ignore */ }
    get().link?.stop();
    const link = new Link(identity);
    link.subscribe(() => set({ linkState: link.state }));
    link.onError = (t, code) => {
      get().toast(t, 'error');
      if (code === 'step-up-required') for (const [id, p] of pending) { clearTimeout(p.timer); pending.delete(id); p.reject(new Error(t)); }
    };
    link.onRevoked = () => void get().revoked();
    link.onSignedOut = () => { get().lock(); get().toast('Signed out on this phone. Unlock to continue.'); };
    link.onMessage = (m) => handle(m, set, get);
    set({ identity, link, phase: 'ready', linkState: link.state });
    link.start();
    // ask for the list as soon as the PC is reachable
    const unsub = link.subscribe(() => { if (link.state.agentOnline) { unsub(); get().refreshProjects(); } });
  },

  lock() {
    get().link?.stop();
    // drop everything sensitive from memory while locked
    set({ phase: get().identity ? 'locked' : 'unpaired', link: null, projects: [], recent: [], events: [], shares: [], shareEvents: [], joins: [], alerts: [], banner: null });
    termListeners.clear();
  },

  async revoked() {
    get().link?.stop();
    await clearIdentity();
    set({ phase: 'unpaired', identity: null, link: null, projects: [], recent: [], events: [], shares: [], shareEvents: [], joins: [], alerts: [] });
  },

  toast(text, kind = 'info') {
    const id = Date.now() + Math.random();
    set((s) => ({ toasts: [...s.toasts, { id, text, kind }] }));
    window.setTimeout(() => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), 5000);
  },
  setBanner(banner) { set({ banner }); if (banner) window.setTimeout(() => { if (get().banner === banner) set({ banner: null }); }, 6000); },

  async send(m) { const l = get().link; if (!l) return; try { await l.send(m); } catch (e) { get().toast((e as Error).message || 'Could not send', 'error'); } },

  request(m) {
    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => { pending.delete(m.reqId); reject(new Error('Your PC did not answer in time.')); }, 120_000);
      pending.set(m.reqId, { resolve: resolve as (m: never) => void, reject, timer });
      // Send directly so a failed passkey check rejects this request at once instead of leaving it hanging.
      const link = get().link;
      if (!link) { clearTimeout(timer); pending.delete(m.reqId); reject(new Error('Locked')); return; }
      link.send(m).catch((e: Error) => {
        clearTimeout(timer); pending.delete(m.reqId);
        reject(new Error(e.name === 'NotAllowedError' ? 'Fingerprint check cancelled or failed.' : e.message));
      });
    });
  },

  refreshProjects() { void get().send({ t: 'projects.list', reqId: newReqId() }); },
}));

function handle(m: AgentMsg, set: (p: Partial<State> | ((s: State) => Partial<State>)) => void, get: () => State) {
  switch (m.t) {
    case 'hello': set({ agentName: m.agentName, genericPush: m.genericPush, autoContinue: m.autoContinue ?? true }); break;
    case 'projects': set({ projects: m.projects, recent: m.recent }); break;
    case 'project.update': set((s) => ({ projects: s.projects.some((p) => p.id === m.project.id) ? s.projects.map((p) => (p.id === m.project.id ? m.project : p)) : [...s.projects, m.project] })); break;
    case 'term.replay': termListeners.get(m.projectId)?.forEach((f) => f({ kind: 'replay', data: m.data })); break;
    case 'term.data': termListeners.get(m.projectId)?.forEach((f) => f({ kind: 'data', data: m.data })); break;
    case 'term.exit': termListeners.get(m.projectId)?.forEach((f) => f({ kind: 'exit', code: m.code })); break;
    case 'event': {
      set((s) => ({ events: [...s.events, m.event].slice(-200) }));
      // The service worker shows a system notification when the app is closed; here, show a banner.
      if (document.visibilityState === 'visible') get().setBanner({ text: m.event.text, projectId: m.event.projectId });
      break;
    }
    case 'activity': set({ events: m.events }); resolvePending(m.reqId, m); break;
    case 'result': resolvePending(m.reqId, m); break;
    case 'shares': set({ shares: m.shares, shareEvents: m.events.slice(-200), joins: m.joins }); if (m.reqId) resolvePending(m.reqId, m); break;
    case 'share.event': set((s) => ({ shareEvents: [...s.shareEvents, m.event].slice(-200) })); break;
    case 'share.join': set((s) => ({ joins: [...s.joins.filter((j) => j.joinId !== m.join.joinId), m.join] })); break;
    case 'share.join.done': set((s) => ({ joins: s.joins.filter((j) => j.joinId !== m.joinId) })); break;
    case 'alert': set((s) => ({ alerts: [...s.alerts, m.alert].slice(-100) })); break;
    case 'alerts': set({ alerts: m.alerts }); resolvePending(m.reqId, m); break;
    case 'warning': set((s) => ({ projects: s.projects.map((p) => (p.id === m.projectId ? { ...p, sharedSession: m.on } : p)) })); break;
  }
}
function resolvePending(reqId: string, m: unknown) {
  const p = pending.get(reqId);
  if (!p) return;
  clearTimeout(p.timer); pending.delete(reqId); p.resolve(m as never);
}
export type { GitStatus };
