import { EventEmitter } from 'node:events';
import { existsSync, statSync } from 'node:fs';
import { basename, resolve, sep } from 'node:path';
import { watch as chokidarWatch, type FSWatcher } from 'chokidar';
import {
  ActivityEvent, AgentMsg, DecryptError, PhoneMsg, ReplayError, SecureChannel, fingerprintCode, isRisky,
  projectIdFor, type Envelope, type ProjectInfo, type RecentProject, type RelayFrame,
} from '@ccpocket/shared';
import { RelayClient } from './relay-client.js';
import { claudeProjectsDir, encodeProjectDir } from './paths.js';
import { saveConfig, saveDevice, type Config, type Device } from './store.js';
import { loadPlugins, makeContext, runPlugin } from './plugins.js';
import { Terminal } from './terminal.js';
import { recentProjects } from './recent.js';
import * as gitx from './git.js';

export interface Logger { info: (...a: unknown[]) => void; warn: (...a: unknown[]) => void; error: (...a: unknown[]) => void; debug: (...a: unknown[]) => void }

interface Track { status: ProjectInfo['status']; lastActivity: number | null; shared: boolean; workTimer?: NodeJS.Timeout; sharedTimer?: NodeJS.Timeout }
export interface PendingPair { pairingId: string; phoneId: string; phoneName: string; phonePublicKey: string; code: string }

const WORKING_DECAY_MS = 60_000;
const ASK_COMMIT_PROMPT = 'Please commit all my current changes with a clear commit message, then push them to the remote.';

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

  constructor(public device: Device, public config: Config, private log: Logger) {
    super();
    this.relay = new RelayClient(device.relayUrl, device.token, log);
    for (const p of device.phones) this.addChannel(p.id, p.publicKey, p.recv);
    this.relay.on('frame', (f) => this.onFrame(f));
    this.relay.on('close', () => this.onlinePhones.clear());
  }

  private addChannel(id: string, publicKey: string, recv = 0) {
    // Counters must keep growing across restarts or the phone would reject us as a replay.
    this.channels.set(id, new SecureChannel(this.device.secretKey, publicKey, { send: Date.now(), recv }));
  }

  start() {
    this.relay.start();
    this.startWatcher();
    this.gitTimer = setInterval(() => void this.refreshAllGit(), 15_000);
    this.gitTimer.unref();
  }
  async stop() {
    this.relay.stop();
    if (this.gitTimer) clearInterval(this.gitTimer);
    await this.watcher?.close();
    for (const t of this.terminals.values()) t.kill();
    for (const b of this.termBuf.values()) clearTimeout(b.timer);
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
        sharedSession: t.shared, terminalRunning: running,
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
    if (!this.config.savedProjects.includes(p)) { this.config.savedProjects.push(p); saveConfig(this.config); }
    void this.refreshGit(projectIdFor(p));
    this.projectsChanged();
    return { ok: true };
  }
  removeSaved(pathOrId: string): boolean {
    const before = this.config.savedProjects.length;
    this.config.savedProjects = this.config.savedProjects.filter((p) => resolve(p) !== resolve(pathOrId) && projectIdFor(resolve(p)) !== pathOrId);
    if (this.config.savedProjects.length === before) return false;
    saveConfig(this.config);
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
  onHook(event: string, payload: { cwd?: string; message?: string }) {
    if (!payload.cwd) return { matched: false };
    const p = this.projectForCwd(payload.cwd);
    if (!p) return { matched: false };
    if (event === 'Stop') { this.setStatus(p.id, 'finished'); this.emitEvent(p, 'finished', `Claude finished in ${p.name}`, 'Claude finished'); }
    else if (event === 'Notification') { this.setStatus(p.id, 'needs-you'); this.emitEvent(p, 'needs-you', payload.message ? `${p.name}: ${payload.message}` : `Claude needs you in ${p.name}`, 'Claude needs you'); }
    else return { matched: true, ignored: true };
    return { matched: true, project: p.id };
  }

  private emitEvent(p: ProjectInfo, kind: ActivityEvent['kind'], text: string, generic: string) {
    const ev: ActivityEvent = { projectId: p.id, kind, text, at: Date.now() };
    this.activity.push(ev);
    if (this.activity.length > 200) this.activity.shift();
    this.broadcast({ t: 'event', event: ev });
    const body = this.config.genericPush ? `${generic} in a project` : (kind === 'finished' ? `Claude finished in ${p.name}` : `Claude needs you in ${p.name}`);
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
      case 'error': this.log.warn('relay error', f.code); break;
      default: break;
    }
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
    }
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
    this.sendTo(id, { t: 'hello', agentName: this.device.name, genericPush: this.config.genericPush });
    this.sendTo(id, { t: 'projects', projects: this.projects(), recent: this.recent() });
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
      case 'settings.set': this.config.genericPush = m.genericPush; saveConfig(this.config); return;
      case 'git.status': {
        const path = this.pathOf(m.projectId);
        if (!path) return reply(m.reqId, { ok: false, error: 'unknown project' });
        try { return reply(m.reqId, { ok: true, git: await gitx.status(path) }); } catch (e) { return reply(m.reqId, { ok: false, error: (e as Error).message }); }
      }
      case 'git.commit': case 'git.push': case 'git.pull': case 'git.checkout': {
        const path = this.pathOf(m.projectId);
        if (!path) return reply(m.reqId, { ok: false, error: 'unknown project' });
        const r = m.t === 'git.commit' ? await gitx.commit(path, m.message, m.addAll)
          : m.t === 'git.push' ? await gitx.push(path)
          : m.t === 'git.pull' ? await gitx.pull(path)
          : await gitx.checkout(path, m.branch);
        reply(m.reqId, { ok: r.ok, text: [r.out, r.err].filter(Boolean).join('\n'), error: r.ok ? undefined : (r.err || 'git failed') });
        void this.refreshGit(m.projectId);
        return;
      }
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

  // test helper
  hasTerminal(id: string) { return this.terminals.has(id); }
}
