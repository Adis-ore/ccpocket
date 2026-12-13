import { EventEmitter } from 'node:events';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { basename, resolve, sep } from 'node:path';
import { watch as chokidarWatch, type FSWatcher } from 'chokidar';
import {
  ActivityEvent, AgentMsg, DecryptError, PhoneMsg, ReplayError, SecureChannel, fingerprintCode, isRisky,
  projectIdFor, type AlertKind, type Envelope, type ProjectInfo, type RecentProject, type RelayFrame, type SecurityAlert,
} from '@ccpocket/shared';
import { RelayClient } from './relay-client.js';
import { claudeProjectsDir, encodeProjectDir } from './paths.js';
import { saveConfig, saveDevice, type Config, type Device } from './store.js';
import { loadPlugins, makeContext, runPlugin } from './plugins.js';
import { Terminal } from './terminal.js';
import { recentProjects } from './recent.js';
import * as gitx from './git.js';
import { appendAudit } from './audit.js';
import { ShareManager, forkListener, type ListenerHandle } from './shares.js';
import type { Runtime } from './sandbox.js';
import { guestUiDir } from './lifecycle.js';
import { LimitWatch, continuedAfterStop, readTail, type NoticeKind } from './limits.js';

export interface Logger { info: (...a: unknown[]) => void; warn: (...a: unknown[]) => void; error: (...a: unknown[]) => void; debug: (...a: unknown[]) => void }

interface Track { status: ProjectInfo['status']; lastActivity: number | null; shared: boolean; workTimer?: NodeJS.Timeout; sharedTimer?: NodeJS.Timeout }
export interface PendingPair { pairingId: string; phoneId: string; phoneName: string; phonePublicKey: string; code: string }
/** Test seams: run the guest listener in-process, use a fixed guest address, pretend there is (no) container runtime. */
export interface AgentOptions {
  startListener?: (port: number, origin: string) => Promise<ListenerHandle>;
  guestOrigin?: string;
  runtime?: () => Runtime | null;
  /** How long after a Stop hook to look whether Claude kept going (0: notify at once). */
  stopSettleMs?: number;
}

/** What Claude Code's hooks send (only the fields ccpocket uses). */
export interface HookPayload {
  cwd?: string;
  message?: string;
  notification_type?: string;
  transcript_path?: string;
  error?: string;
  error_details?: string;
  last_assistant_message?: string;
}

const WORKING_DECAY_MS = 60_000;
const STOP_SETTLE_MS = 8_000;
/** Notification types that don't mean "Claude needs you". */
const QUIET_NOTIFICATIONS = new Set(['auth_success', 'elicitation_complete', 'elicitation_response', 'agent_completed', 'plugin_notification']);
const GENERIC_PUSH: Record<ActivityEvent['kind'], string> = {
  finished: 'Claude finished in a project', 'needs-you': 'Claude needs you in a project', error: 'Claude stopped with an error in a project',
  limited: 'Claude hit its usage limit in a project', resumed: 'Claude continued in a project',
};
const ASK_COMMIT_PROMPT = 'Please commit all my current changes with a clear commit message, then push them to the remote.';
/** Failed unlocks in a row (passkey or password) that raise an alert. */
export const UNLOCK_ALERT_AFTER = 3;

export class Agent extends EventEmitter<{ 'pair.request': [PendingPair]; 'project.change': [] }> {
  readonly relay: RelayClient;
  private channels = new Map<string, SecureChannel>();
  private onlinePhones = new Set<string>();
  private windows = new Map<string, { folders: string[]; focused: boolean }>();
  private terminals = new Map<string, Terminal>();
  private termBuf = new Map<string, { data: string; timer: NodeJS.Timeout }>();
  private track = new Map<string, Track>();
  private gitCache = new Map<string, { branch: string | null; changed: number | null; at: number }>();
  private recentCache: { at: number; v: RecentProject[] } = { at: 0, v: [] };
  private activity: ActivityEvent[] = [];
  readonly pending = new Map<string, PendingPair>();
  private watcher: FSWatcher | null = null;
  private saveTimer: NodeJS.Timeout | null = null;
  private gitTimer: NodeJS.Timeout | null = null;
  private alerts: SecurityAlert[] = [];
  private pushLater: RelayFrame[] = [];
  readonly shares: ShareManager;
  readonly limits: LimitWatch;
  private finishTimers = new Map<string, NodeJS.Timeout>();
  private stopSettleMs: number;

  constructor(public device: Device, public config: Config, private log: Logger, opts: AgentOptions = {}) {
    super();
    this.stopSettleMs = opts.stopSettleMs ?? STOP_SETTLE_MS;
    this.limits = new LimitWatch({
      enabled: () => this.config.autoContinue,
      session: (id) => {
        const term = this.terminals.get(id);
        if (!term) return null;
        return {
          alive: () => !term.exited, quietFor: () => Date.now() - term.lastOutput,
          typedSince: (t) => term.lastInput > t, write: (d) => this.terminalInput(id, d),
        };
      },
      notify: (id, kind, text) => this.limitNotice(id, kind, text),
      changed: (id) => this.pushUpdate(id),
      log: (msg) => this.log.info(msg),
    });
    this.relay = new RelayClient(device.relayUrl, device.token, log);
    for (const p of device.phones) this.addChannel(p.id, p.publicKey, p.recv);
    this.relay.on('frame', (f) => this.onFrame(f));
    this.relay.on('close', () => this.onlinePhones.clear());
    this.relay.on('open', () => { for (const n of this.pushLater.splice(0)) this.relay.send(n); });
    const cli = process.argv[1] ?? 'ccpocket';
    this.shares = new ShareManager({
      log, publish: (m) => this.broadcast(m), alert: (k, t, push) => this.alert(k, t, push), audit: (e, d) => appendAudit(e, d),
      startListener: opts.startListener ?? ((port, origin) => forkListener(cli, port, origin, guestUiDir())),
      guestPort: config.guestPort, guestOrigin: opts.guestOrigin ?? process.env.CCPOCKET_GUEST_ORIGIN ?? config.guestOrigin, runtime: opts.runtime,
    });
  }

  /** Security alert: shown in the app, pushed to the phone, written to the audit log. */
  alert(kind: AlertKind, text: string, push = true) {
    const a: SecurityAlert = { kind, text: text.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 600), at: Date.now() };
    this.alerts.push(a);
    if (this.alerts.length > 100) this.alerts.shift();
    this.broadcast({ t: 'alert', alert: a });
    if (push) {
      const n: RelayFrame = { t: 'notify', title: 'ccpocket security', body: this.config.genericPush ? 'Security alert from your PC: open ccpocket' : a.text.slice(0, 390) };
      // not connected yet (an alert right after start): send it as soon as the relay is reachable
      if (!this.relay.send(n)) { this.pushLater.push(n); this.pushLater.splice(0, this.pushLater.length - 10); }
    }
    appendAudit('alert', { kind, text: a.text });
  }

  private addChannel(id: string, publicKey: string, recv = 0) {
    // Counters must keep growing across restarts or the phone would reject us as a replay.
    this.channels.set(id, new SecureChannel(this.device.secretKey, publicKey, { send: Date.now(), recv }));
  }

  start() {
    this.relay.start();
    void this.shares.recover().then((n) => { if (n) this.log.info(`ended ${n} share(s) left over from before a restart`); }).catch((e) => this.log.warn('share recovery failed', (e as Error).message));
    this.startWatcher();
    this.gitTimer = setInterval(() => void this.refreshAllGit(), 15_000);
    this.gitTimer.unref();
  }
  async stop() {
    await this.shares.endAll('ccpocket stopped').catch((e) => this.log.warn('ending shares failed', (e as Error).message));
    this.relay.stop();
    if (this.gitTimer) clearInterval(this.gitTimer);
    await this.watcher?.close();
    for (const t of this.terminals.values()) t.kill();
    for (const b of this.termBuf.values()) clearTimeout(b.timer);
    for (const t of this.finishTimers.values()) clearTimeout(t);
    this.limits.dispose();
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.persistDevice(); }
  }

  // ---------- projects ----------
  private openPaths(): Set<string> {
    const s = new Set<string>();
    for (const w of this.windows.values()) for (const f of w.folders) s.add(resolve(f));
    return s;
  }
  private focusedPaths(): Set<string> {
    const s = new Set<string>();
    for (const w of this.windows.values()) if (w.focused) for (const f of w.folders) s.add(resolve(f));
    return s;
  }
  setWindow(key: string, folders: string[], focused: boolean) { this.windows.set(key, { folders, focused }); this.projectsChanged(); }
  dropWindow(key: string) { if (this.windows.delete(key)) this.projectsChanged(); }
  dropWindowsWithPrefix(prefix: string) {
    let any = false;
    for (const k of [...this.windows.keys()]) if (k.startsWith(prefix)) { this.windows.delete(k); any = true; }
    if (any) this.projectsChanged();
  }

  private trackOf(id: string): Track {
    let t = this.track.get(id);
    if (!t) { t = { status: 'idle', lastActivity: null, shared: false }; this.track.set(id, t); }
    return t;
  }

  projects(): ProjectInfo[] {
    const open = this.openPaths();
    const saved = new Set(this.config.savedProjects.map((p) => resolve(p)));
    const paths = new Set([...open, ...saved]);
    const out: ProjectInfo[] = [];
    for (const path of paths) {
      const id = projectIdFor(path);
      const t = this.trackOf(id);
      const term = this.terminals.get(id);
      const running = !!term && !term.exited;
      const isOpen = open.has(path);
      const g = this.gitCache.get(id);
      out.push({
        id, name: basename(path) || path, path, open: isOpen, saved: saved.has(path),
        status: !isOpen && !running ? 'offline' : t.status,
        lastActivity: t.lastActivity, branch: g?.branch ?? null, changed: g?.changed ?? null,
        sharedSession: t.shared, terminalRunning: running, waiting: this.limits.waiting(id),
      });
    }
    return out;
  }
  private info(id: string): ProjectInfo | undefined { return this.projects().find((p) => p.id === id); }
  private pathOf(id: string): string | null { return this.info(id)?.path ?? null; }

  recent(): RecentProject[] {
    if (Date.now() - this.recentCache.at > 30_000) this.recentCache = { at: Date.now(), v: recentProjects() };
    const known = new Set(this.projects().map((p) => p.path));
    return this.recentCache.v.filter((r) => !known.has(resolve(r.path)));
  }

  addSaved(path: string): { ok: boolean; error?: string } {
    const p = resolve(path);
    try { if (!statSync(p).isDirectory()) return { ok: false, error: 'not a folder' }; } catch { return { ok: false, error: 'folder does not exist' }; }
    if (!this.config.savedProjects.includes(p)) { this.config.savedProjects.push(p); saveConfig(this.config); appendAudit('config.project.add', { path: p }); }
    void this.refreshGit(projectIdFor(p));
    this.projectsChanged();
    return { ok: true };
  }
  removeSaved(pathOrId: string): boolean {
    const before = this.config.savedProjects.length;
    this.config.savedProjects = this.config.savedProjects.filter((p) => resolve(p) !== resolve(pathOrId) && projectIdFor(resolve(p)) !== pathOrId);
    if (this.config.savedProjects.length === before) return false;
    saveConfig(this.config);
    appendAudit('config.project.remove', { project: pathOrId });
    this.projectsChanged();
    return true;
  }

  private projectsChanged() {
    this.recentCache.at = 0;
    for (const p of this.projects()) if (!this.gitCache.has(p.id)) void this.refreshGit(p.id);
    this.broadcast({ t: 'projects', projects: this.projects(), recent: this.recent() });
    this.emit('project.change');
  }
  private pushUpdate(id: string) {
    const p = this.info(id);
    if (p) this.broadcast({ t: 'project.update', project: p });
  }
  private async refreshGit(id: string) {
    const path = this.pathOf(id);
    if (!path || !existsSync(path)) return;
    const q = await gitx.quick(path);
    const prev = this.gitCache.get(id);
    this.gitCache.set(id, { branch: q?.branch ?? null, changed: q ? q.changed : null, at: Date.now() });
    if (!prev || prev.branch !== (q?.branch ?? null) || prev.changed !== (q ? q.changed : null)) this.pushUpdate(id);
  }
  private async refreshAllGit() {
    if (this.onlinePhones.size === 0) return;
    for (const p of this.projects()) if (p.open || p.terminalRunning) await this.refreshGit(p.id);
  }

  // ---------- status & notifications ----------
  private setStatus(id: string, status: ProjectInfo['status']) {
    const t = this.trackOf(id);
    t.lastActivity = Date.now();
    if (t.workTimer) { clearTimeout(t.workTimer); t.workTimer = undefined; }
    t.status = status;
    if (status === 'working') {
      t.workTimer = setTimeout(() => { if (t.status === 'working') { t.status = 'idle'; this.pushUpdate(id); } }, WORKING_DECAY_MS);
      t.workTimer.unref();
    }
    this.pushUpdate(id);
  }

  private projectForCwd(cwd: string): ProjectInfo | undefined {
    const c = resolve(cwd);
    return this.projects()
      .filter((p) => c === p.path || c.startsWith(p.path + sep))
      .sort((a, b) => b.path.length - a.path.length)[0];
  }

  /** Called by `ccpocket hook <event>` through the local server. */
  onHook(event: string, payload: HookPayload) {
    if (!payload.cwd) return { matched: false };
    const p = this.projectForCwd(payload.cwd);
    if (!p) return { matched: false };
    switch (event) {
      case 'Stop':
        this.limits.stopped(p.id);
        this.setStatus(p.id, 'finished');
        this.finishedSoon(p, payload.transcript_path);
        break;
      case 'StopFailure': {
        const error = payload.error ?? 'unknown';
        this.setStatus(p.id, error === 'rate_limit' ? 'idle' : 'needs-you');
        // The error text shown in the session (it holds the reset time), plus any detail.
        const text = [...new Set([payload.last_assistant_message, payload.error_details].filter((x): x is string => !!x?.trim()))].join(' · ');
        this.limits.failure(p.id, p.name, error, text);
        break;
      }
      case 'Notification': {
        const type = payload.notification_type ?? '';
        if (type.startsWith('quota_') && this.limits.quota(p.id, p.name, type, payload.message ?? '')) break;
        if (QUIET_NOTIFICATIONS.has(type)) return { matched: true, ignored: true };
        if (type === 'idle_prompt' && this.limits.waiting(p.id)) return { matched: true, ignored: true }; // it waits for the limit, not for you
        this.setStatus(p.id, 'needs-you');
        this.emitEvent(p, 'needs-you', payload.message ? `${p.name}: ${payload.message}` : `Claude needs you in ${p.name}`);
        break;
      }
      default: return { matched: true, ignored: true };
    }
    return { matched: true, project: p.id };
  }

  /**
   * "Claude finished", after a short pause: when the transcript shows that another Stop hook (a keep-going hook)
   * sent Claude back to work, it isn't finished, so no notification. Unsure (or no transcript) means notify.
   */
  private finishedSoon(p: ProjectInfo, transcript: string | undefined) {
    const prev = this.finishTimers.get(p.id);
    if (prev) clearTimeout(prev);
    const path = transcript ? this.transcriptPath(transcript) : null;
    if (!path || this.stopSettleMs <= 0) { this.emitEvent(p, 'finished', `Claude finished in ${p.name}`); return; }
    const t = setTimeout(() => {
      this.finishTimers.delete(p.id);
      if (continuedAfterStop(readTail(path))) { this.setStatus(p.id, 'working'); return; }
      this.emitEvent(p, 'finished', `Claude finished in ${p.name}`);
    }, this.stopSettleMs);
    t.unref();
    this.finishTimers.set(p.id, t);
  }
  /** Only transcripts in Claude's own projects folder are read. */
  private transcriptPath(path: string): string | null {
    try {
      const root = realpathSync(claudeProjectsDir());
      const real = realpathSync(path);
      return real.endsWith('.jsonl') && real.startsWith(root + sep) ? real : null;
    } catch { return null; }
  }

  /** A usage-limit or failure notice from LimitWatch: status, the app's timeline and a push. */
  private limitNotice(id: string, kind: NoticeKind, text: string) {
    const p = this.info(id);
    if (!p) return;
    if (kind === 'needs-you') this.setStatus(id, 'needs-you');
    else if (kind === 'resumed') this.setStatus(id, 'working');
    this.emitEvent(p, kind, text);
  }

  private emitEvent(p: ProjectInfo, kind: ActivityEvent['kind'], text: string) {
    const ev: ActivityEvent = { projectId: p.id, kind, text: text.slice(0, 600), at: Date.now() };
    this.activity.push(ev);
    if (this.activity.length > 200) this.activity.shift();
    this.broadcast({ t: 'event', event: ev });
    const body = this.config.genericPush ? GENERIC_PUSH[kind]
      : kind === 'finished' ? `Claude finished in ${p.name}` : kind === 'needs-you' ? `Claude needs you in ${p.name}` : ev.text.slice(0, 390);
    this.relay.send({ t: 'notify', title: 'ccpocket', body, projectId: this.config.genericPush ? undefined : p.id });
  }

  // ---------- session file watcher (same session in two places) ----------
  private startWatcher() {
    const root = claudeProjectsDir();
    if (!existsSync(root)) { const t = setTimeout(() => this.startWatcher(), 30_000); t.unref(); return; }
    this.watcher = chokidarWatch(root, { ignoreInitial: true, depth: 2, awaitWriteFinish: false });
    const onChange = (file: string) => { if (file.endsWith('.jsonl')) this.onSessionFile(file); };
    this.watcher.on('change', onChange).on('add', onChange);
  }
  onSessionFile(file: string) {
    const dir = file.split(/[\\/]/).slice(-2, -1)[0];
    const p = this.projects().find((x) => encodeProjectDir(x.path) === dir);
    if (!p) return;
    const t = this.trackOf(p.id);
    const term = this.terminals.get(p.id);
    const now = Date.now();
    const ours = !!term && !term.exited && (now - term.lastOutput < 4000 || now - term.lastInput < 4000);
    if (ours) return;
    if (term && !term.exited) {
      // Our terminal is idle but the session file moved: VS Code is probably using the same session.
      if (!t.shared) { t.shared = true; this.broadcast({ t: 'warning', projectId: p.id, kind: 'session-shared', on: true }); this.pushUpdate(p.id); }
      if (t.sharedTimer) clearTimeout(t.sharedTimer);
      t.sharedTimer = setTimeout(() => { t.shared = false; this.broadcast({ t: 'warning', projectId: p.id, kind: 'session-shared', on: false }); this.pushUpdate(p.id); }, 60_000);
      t.sharedTimer.unref();
    }
    if (t.status === 'idle' || t.status === 'finished') this.setStatus(p.id, 'working'); // activity from VS Code
  }

  // ---------- relay frames ----------
  private onFrame(f: RelayFrame) {
    switch (f.t) {
      case 'hello': for (const id of f.peers) this.phoneOnline(id); break;
      case 'presence':
        if (!this.channels.has(f.id)) break;
        if (f.online) this.phoneOnline(f.id); else this.onlinePhones.delete(f.id);
        break;
      case 'env': this.onEnvelope(f.env); break;
      case 'pair.request': {
        const code = fingerprintCode(this.device.publicKey, f.phonePublicKey); // computed locally, never trusted from the relay
        const pp: PendingPair = { pairingId: f.pairingId, phoneId: f.phoneId, phoneName: f.phoneName, phonePublicKey: f.phonePublicKey, code };
        this.pending.set(f.pairingId, pp);
        this.emit('pair.request', pp);
        break;
      }
      case 'phone.revoked': this.forgetPhone(f.phoneId); break;
      case 'security': this.onSecurity(f); break;
      case 'error': this.log.warn('relay error', f.code); break;
      default: break;
    }
  }

  /** A sign-in event the relay saw: into the audit log; alerts for repeated failures and credential changes. */
  private onSecurity(f: Extract<RelayFrame, { t: 'security' }>) {
    const phone = f.phoneId ? this.device.phones.find((p) => p.id === f.phoneId)?.name ?? `phone ${f.phoneId.slice(0, 8)}` : 'a phone';
    appendAudit(`phone.${f.event}`, { phoneId: f.phoneId, method: f.method, count: f.count });
    if (f.event === 'unlock-failed' && f.count === UNLOCK_ALERT_AFTER) {
      this.alert('unlock-failed', `${UNLOCK_ALERT_AFTER} failed unlock attempts in a row on ${phone}. If this was not you, run: ccpocket panic`);
    }
    if (f.event === 'password-locked') this.alert('unlock-failed', `Password sign-in was switched off after ${f.count ?? 10} wrong passwords on ${phone}. The fingerprint still works. To allow passwords again, run: ccpocket unlock`);
    if (f.event === 'password-set') this.alert('credential-changed', `The unlock password was changed on ${phone}. If this was not you, run: ccpocket panic`);
  }

  decidePair(pairingId: string, approve: boolean): boolean {
    const pp = this.pending.get(pairingId);
    if (!pp) return false;
    this.pending.delete(pairingId);
    if (approve) {
      this.device.phones = this.device.phones.filter((p) => p.id !== pp.phoneId);
      this.device.phones.push({ id: pp.phoneId, name: pp.phoneName, publicKey: pp.phonePublicKey, recv: 0, pairedAt: Date.now() });
      this.addChannel(pp.phoneId, pp.phonePublicKey);
      this.persistDevice();
      this.alert('phone-paired', `A new phone was paired: ${pp.phoneName}. If this was not you, run: ccpocket devices revoke ${pp.phoneId}`);
    }
    appendAudit(approve ? 'pair.approve' : 'pair.deny', { phoneId: pp.phoneId, phoneName: pp.phoneName });
    this.relay.send({ t: 'pair.decision', pairingId, approve });
    return true;
  }

  forgetPhone(id: string) {
    this.channels.delete(id);
    this.onlinePhones.delete(id);
    this.device.phones = this.device.phones.filter((p) => p.id !== id);
    for (const t of this.terminals.values()) t.subscribers.delete(id);
    this.persistDevice();
  }
  trustedPhones() { return this.device.phones.map((p) => ({ id: p.id, name: p.name, online: this.onlinePhones.has(p.id), pairedAt: p.pairedAt })); }

  private persistDevice() { saveDevice(this.device); }
  private persistSoon() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => { this.saveTimer = null; this.persistDevice(); }, 1500);
    this.saveTimer.unref();
  }

  private phoneOnline(id: string) {
    if (!this.channels.has(id)) return;
    this.onlinePhones.add(id);
    this.sendTo(id, { t: 'hello', agentName: this.device.name, genericPush: this.config.genericPush, autoContinue: this.config.autoContinue });
    this.sendTo(id, { t: 'projects', projects: this.projects(), recent: this.recent() });
    if (this.shares.list().length) this.sendTo(id, this.shares.snapshot());
    for (const p of this.projects()) if (!this.gitCache.has(p.id) || Date.now() - (this.gitCache.get(p.id)?.at ?? 0) > 15_000) void this.refreshGit(p.id);
  }

  // ---------- messaging ----------
  sendTo(phoneId: string, msg: AgentMsg) {
    const ch = this.channels.get(phoneId);
    if (!ch) return;
    const sealed = ch.seal('msg', msg);
    this.relay.send({ t: 'env', env: { to: phoneId, from: this.device.agentId, kind: 'msg', ...sealed } });
  }
  broadcast(msg: AgentMsg) { for (const id of this.onlinePhones) this.sendTo(id, msg); }

  private onEnvelope(env: Envelope) {
    const ch = this.channels.get(env.from);
    if (!ch) return; // untrusted sender: cannot decrypt anyway
    let plain: unknown;
    try { plain = ch.open(env.kind, env); }
    catch (e) { this.log.warn('dropped message', e instanceof ReplayError ? 'replay' : e instanceof DecryptError ? 'decrypt' : 'error'); return; }
    const trusted = this.device.phones.find((p) => p.id === env.from);
    if (trusted) { trusted.recv = ch.recvCounter; this.persistSoon(); }
    const parsed = PhoneMsg.safeParse(plain);
    if (!parsed.success) return;
    const msg = parsed.data;
    if (isRisky(msg) && env.kind !== 'risky') {
      if ('reqId' in msg) this.sendTo(env.from, { t: 'result', reqId: msg.reqId, ok: false, error: 'step-up required' });
      return;
    }
    void this.handle(env.from, msg).catch((e) => this.log.error('handler failed', (e as Error).message));
  }

  private async handle(from: string, m: PhoneMsg) {
    const reply = (reqId: string, r: { ok: boolean; error?: string; text?: string; git?: import('@ccpocket/shared').GitStatus }) => this.sendTo(from, { t: 'result', reqId, ...r });
    switch (m.t) {
      case 'projects.list': this.sendTo(from, { t: 'projects', reqId: m.reqId, projects: this.projects(), recent: this.recent() }); return;
      case 'project.add': {
        const ok = this.recent().some((r) => resolve(r.path) === resolve(m.path)) || this.openPaths().has(resolve(m.path));
        if (!ok) return reply(m.reqId, { ok: false, error: 'only recent or open projects can be added from the phone' });
        const r = this.addSaved(m.path);
        return reply(m.reqId, r);
      }
      case 'project.remove': { const p = this.info(m.projectId); return reply(m.reqId, p && this.removeSaved(p.path) ? { ok: true } : { ok: false, error: 'not a saved project' }); }
      case 'plugins.list': case 'plugin.run': return this.handlePlugin(from, m);
      case 'term.open': this.openTerminal(from, m.projectId, m.cols, m.rows); return;
      case 'term.input': this.terminalInput(m.projectId, m.data); return;
      case 'term.resize': this.terminals.get(m.projectId)?.resize(m.cols, m.rows); return;
      case 'term.close': this.terminals.get(m.projectId)?.subscribers.delete(from); return;
      case 'activity.list': this.sendTo(from, { t: 'activity', reqId: m.reqId, events: this.activity.slice(-100) }); return;
      case 'settings.set':
        if (m.genericPush !== undefined) this.config.genericPush = m.genericPush;
        if (m.autoContinue !== undefined) this.config.autoContinue = m.autoContinue;
        saveConfig(this.config);
        appendAudit('config.settings', { genericPush: m.genericPush, autoContinue: m.autoContinue, phoneId: from });
        return;
      case 'git.status': {
        const path = this.pathOf(m.projectId);
        if (!path) return reply(m.reqId, { ok: false, error: 'unknown project' });
        try { return reply(m.reqId, { ok: true, git: await gitx.status(path) }); } catch (e) { return reply(m.reqId, { ok: false, error: (e as Error).message }); }
      }
      case 'git.commit': case 'git.push': case 'git.pull': case 'git.checkout': {
        const path = this.pathOf(m.projectId);
        if (!path) return reply(m.reqId, { ok: false, error: 'unknown project' });
        if (m.t === 'git.push') appendAudit('git.push', { project: basename(path) });
        const r = m.t === 'git.commit' ? await gitx.commit(path, m.message, m.addAll)
          : m.t === 'git.push' ? await gitx.push(path)
          : m.t === 'git.pull' ? await gitx.pull(path)
          : await gitx.checkout(path, m.branch);
        reply(m.reqId, { ok: r.ok, text: [r.out, r.err].filter(Boolean).join('\n'), error: r.ok ? undefined : (r.err || 'git failed') });
        void this.refreshGit(m.projectId);
        return;
      }
      case 'shares.list': this.sendTo(from, this.shares.snapshot(m.reqId)); return;
      case 'share.decide': return reply(m.reqId, this.shares.decide(m.joinId, m.approve, 'on your phone') ? { ok: true } : { ok: false, error: 'This request was already answered or has expired.' });
      case 'share.end': await this.shares.end(m.shareId, 'ended from your phone'); return reply(m.reqId, { ok: true });
      case 'share.role': return reply(m.reqId, this.shares.setMode(m.shareId, m.mode, 'from your phone'));
      case 'alerts.list': this.sendTo(from, { t: 'alerts', reqId: m.reqId, alerts: this.alerts.slice(-50) }); return;
      case 'panic': { const r = await this.panic('the panic button in the app'); return reply(m.reqId, { ok: true, text: r.summary }); }
      case 'git.ask': {
        const info = this.info(m.projectId);
        if (!info) return reply(m.reqId, { ok: false, error: 'unknown project' });
        this.openTerminal(from, m.projectId, 80, 24);
        this.terminalInput(m.projectId, ASK_COMMIT_PROMPT + '\r');
        return reply(m.reqId, { ok: true, text: 'Asked Claude to commit and push' });
      }
    }
  }

  // ---------- terminals ----------
  /** Start (or reuse) the Claude session for a project. Returns null if it could not be started. */
  private ensureTerminal(id: string, path: string, cols: number, rows: number, firstPrompt?: string): Terminal | null {
    let term = this.terminals.get(id);
    if (term && !term.exited) { term.resize(cols, rows); return term; }
    try { term = new Terminal(path, cols, rows, firstPrompt); }
    catch (e) { this.log.error('could not start claude', (e as Error).message); return null; }
    const t = term;
    this.terminals.set(id, t);
    t.on('data', (d) => this.queueTermData(id, t, d));
    t.on('exit', (code) => {
      this.flushTerm(id, t);
      for (const s of t.subscribers) this.sendTo(s, { t: 'term.exit', projectId: id, code });
      this.pushUpdate(id);
      // A crash (not /exit, not ccpocket stopping it) gets a notification, so you can start it again from the phone.
      this.limits.exited(id, basename(path) || path, code, t.exitSignal, t.killedByUs);
    });
    this.pushUpdate(id);
    return t;
  }

  private openTerminal(phoneId: string, id: string, cols: number, rows: number) {
    const path = this.pathOf(id);
    if (!path || !existsSync(path)) { this.sendTo(phoneId, { t: 'term.exit', projectId: id, code: null }); return; }
    const term = this.ensureTerminal(id, path, cols, rows);
    if (!term) { this.sendTo(phoneId, { t: 'term.replay', projectId: id, data: '\r\n[ccpocket] could not start Claude Code (is `claude` installed? try `ccpocket doctor`)\r\n' }); return; }
    term.subscribers.add(phoneId);
    this.sendTo(phoneId, { t: 'term.replay', projectId: id, data: term.ring.get() });
  }

  // ---------- plugins ----------
  private pluginContext(pluginDir: string, pluginId: string) {
    return makeContext(pluginDir, {
      log: (msg) => this.log.info(`plugin ${pluginId}: ${msg}`),
      addProject: (path) => { const r = this.addSaved(path); return { ...r, id: r.ok ? projectIdFor(resolve(path)) : undefined }; },
      startSession: (path, prompt) => {
        const r = this.addSaved(path);
        if (!r.ok) throw new Error(r.error ?? 'could not add project');
        const id = projectIdFor(resolve(path));
        if (!this.ensureTerminal(id, resolve(path), 100, 30, prompt)) throw new Error('could not start Claude Code (is `claude` installed?)');
        return id;
      },
      sendInput: (projectId, text) => {
        const term = this.terminals.get(projectId);
        if (!term || term.exited) return false;
        this.terminalInput(projectId, text.includes('\n') ? `\x1b[200~${text}\x1b[201~` : text);
        setTimeout(() => this.terminalInput(projectId, '\r'), 80);
        return true;
      },
    });
  }

  private async handlePlugin(from: string, m: Extract<PhoneMsg, { t: 'plugins.list' | 'plugin.run' }>) {
    const send = (r: { ok: boolean; error?: string; text?: string; projectId?: string; plugins?: import('@ccpocket/shared').PluginInfo[] }) => this.sendTo(from, { t: 'result', reqId: m.reqId, ...r });
    const { plugins, problems } = loadPlugins();
    for (const pr of problems) this.log.warn(`plugin skipped: ${pr}`);
    if (m.t === 'plugins.list') return send({ ok: true, plugins: plugins.map((p) => p.info) });
    const p = plugins.find((x) => x.info.id === m.plugin);
    if (!p) return send({ ok: false, error: 'unknown plugin' });
    try {
      const r = await runPlugin(p, m.action, m.values, this.pluginContext(p.dir, p.info.id));
      return send({ ok: true, text: r.text, projectId: r.projectId });
    } catch (e) { this.log.warn(`plugin ${p.info.id} failed: ${(e as Error).message}`); return send({ ok: false, error: (e as Error).message }); }
  }

  private queueTermData(id: string, term: Terminal, d: string) {
    const t = this.trackOf(id);
    if (t.status === 'working') this.setStatus(id, 'working'); // re-arm decay while output flows
    let b = this.termBuf.get(id);
    if (!b) { b = { data: '', timer: setTimeout(() => this.flushTerm(id, term), 16) }; this.termBuf.set(id, b); }
    b.data += d;
  }
  private flushTerm(id: string, term: Terminal) {
    const b = this.termBuf.get(id);
    if (!b) return;
    clearTimeout(b.timer);
    this.termBuf.delete(id);
    for (const s of term.subscribers) if (this.onlinePhones.has(s)) this.sendTo(s, { t: 'term.data', projectId: id, data: b.data });
  }

  private terminalInput(id: string, data: string) {
    const term = this.terminals.get(id);
    if (!term || term.exited) return;
    term.write(data);
    if (/[\r\n]/.test(data)) this.setStatus(id, 'working');
  }

  /**
   * Panic: end every share (stopping guest containers), turn Funnel off, sign out every phone at the relay (paired
   * phones stay paired; they unlock again with their passkey), close all terminals, and write it down in the audit log.
   */
  async panic(by: string): Promise<{ shares: number; terminals: number; phonesSignedOut: boolean; summary: string }> {
    const shares = await this.shares.endAll('panic');
    let terminals = 0;
    for (const [id, t] of this.terminals) { if (!t.exited) { t.kill(); terminals++; } this.terminals.delete(id); }
    let phonesSignedOut = false;
    try {
      const { relayHttp } = await import('./relay-client.js');
      await relayHttp(this.device.relayUrl, 'POST', '/api/agent/sessions/revoke-all', { token: this.device.token, body: {} });
      phonesSignedOut = true;
    } catch (e) { this.log.warn('panic: could not sign phones out', (e as Error).message); }
    const summary = `Panic: ended ${shares} share(s), closed ${terminals} terminal(s), ${phonesSignedOut ? 'signed out every phone' : 'could NOT reach the relay to sign phones out'}, Funnel off.`;
    appendAudit('panic', { by, shares, terminals, phonesSignedOut });
    this.alert('panic', summary, true);
    return { shares, terminals, phonesSignedOut, summary };
  }

  /**
   * `ccpocket rotate` while the service runs: new keys and token (see setup.ts rotateDevice). The device record is
   * changed in place, so everything holding it (the log redaction) sees the new secrets.
   */
  async rotate(): Promise<{ phones: number }> {
    const { rotateDevice } = await import('./setup.js');
    const r = await rotateDevice(this.device);
    Object.assign(this.device, r.next);
    this.persistDevice();
    this.channels.clear(); this.onlinePhones.clear(); this.pending.clear();
    for (const t of this.terminals.values()) t.subscribers.clear();
    this.relay.setToken(r.next.token);
    appendAudit('rotate', { phones: r.phones });
    this.alert('credential-changed', `The keys and relay token of this PC were replaced (ccpocket rotate). ${r.phones} phone(s) were removed and have to pair again: ccpocket pair`, false);
    return { phones: r.phones };
  }

  // test helper
  hasTerminal(id: string) { return this.terminals.has(id); }
}
