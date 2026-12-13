import { fork, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import type { AgentMsg, AlertKind, JoinRequest, ShareEvent, ShareEventKind, ShareInfo, ShareMode } from '@ccpocket/shared';
import { sharesDir } from './paths.js';
import { DEFAULT_LIMITS, detectRuntime, imageExists, killShareContainers, makePatch, type Runtime } from './sandbox.js';
import { MAX_SHARE_MS, eventsPathOf, listShares, loadShare, patchPathOf, saveShare, shareDirOf, type ShareMeta } from './share-store.js';
import { parsePatch } from './share-patch.js';
import { fmtBytes } from './share-copy.js';
import { newInviteCode, normCode, sha256, startGuestServer, type FromListener, type ToListener } from './guest-server.js';
import { FUNNEL_HELP, GUEST_FUNNEL_PORT, funnelOff, funnelOn, publicPorts, tailscaleInfo } from './tailscale.js';
import type { Logger } from './agent.js';

/** What the agent needs from the guest listener, whether it runs as a child process (normal) or in-process (tests). */
export interface ListenerHandle extends EventEmitter<{ message: [FromListener]; exit: [] }> {
  port: number;
  send(m: ToListener): void;
  stop(): Promise<void>;
}

/**
 * The guest listener as its own process: no owner secrets, a clean environment, talks to us over IPC only.
 * `execArgv` is for tests that run the TypeScript source (a loader); normally the child gets none.
 */
export async function forkListener(cliPath: string, port: number, origin: string, uiDir: string, execArgv: string[] = []): Promise<ListenerHandle> {
  const env: NodeJS.ProcessEnv = {};
  for (const k of ['PATH', 'HOME', 'LANG', 'TMPDIR', 'DOCKER_HOST', 'DOCKER_CONFIG', 'DOCKER_CONTEXT', 'XDG_RUNTIME_DIR', 'CONTAINER_HOST', 'CCPOCKET_HOME', 'CCPOCKET_CONTAINER_BIN']) {
    const v = process.env[k]; if (v !== undefined) env[k] = v;
  }
  mkdirSync(sharesDir(), { recursive: true, mode: 0o700 });
  const child: ChildProcess = fork(cliPath, ['guest-listener', '--port', String(port), '--origin', origin, '--ui', uiDir], {
    env, cwd: sharesDir(), stdio: ['ignore', 'ignore', 'pipe', 'ipc'], serialization: 'json', execArgv,
  });
  let errTail = '';
  child.stderr?.on('data', (d: Buffer) => { errTail = (errTail + d.toString('utf8')).slice(-2000); });
  const h = new EventEmitter() as ListenerHandle;
  const ready = await new Promise<number>((resolve, reject) => {
    const t = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`the guest listener did not start: ${errTail.trim()}`)); }, 15_000);
    child.once('exit', (code) => { clearTimeout(t); reject(new Error(`the guest listener stopped (${code}): ${errTail.trim().split('\n').slice(-3).join(' ')}`)); });
    child.on('message', (m: FromListener) => { if (m.t === 'ready') { clearTimeout(t); resolve(m.port); } });
  });
  child.removeAllListeners('exit');
  child.on('message', (m: FromListener) => { if (m.t !== 'ready') h.emit('message', m); });
  child.on('exit', () => h.emit('exit'));
  h.port = ready;
  h.send = (m) => { if (child.connected) child.send(m); };
  h.stop = () => new Promise<void>((resolve) => {
    if (child.exitCode !== null || !child.connected) { resolve(); return; }
    const t = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 8000);
    child.once('exit', () => { clearTimeout(t); resolve(); });
    child.send({ t: 'stop' });
  });
  return h;
}

/** Same listener inside this process (tests): identical code, no IPC. */
export async function inProcessListener(port: number, origin: string, uiDir: string, runtime: Runtime | null): Promise<ListenerHandle> {
  const h = new EventEmitter() as ListenerHandle;
  const srv = await startGuestServer({ port, publicOrigin: origin, uiDir, runtime, send: (m) => setImmediate(() => h.emit('message', m)) });
  h.port = srv.port;
  h.send = (m) => srv.handle(m);
  h.stop = async () => { await srv.close(); h.emit('exit'); };
  return h;
}

export interface ShareManagerOptions {
  log: Logger;
  publish: (m: AgentMsg) => void;
  alert: (kind: AlertKind, text: string, push: boolean) => void;
  audit: (event: string, detail: Record<string, unknown>) => void;
  startListener: (port: number, origin: string) => Promise<ListenerHandle>;
  guestPort: number;
  guestOrigin?: string;
  runtime?: () => Runtime | null;
}

interface Active { meta: ShareMeta; timer: NodeJS.Timeout }

const clean = (s: string, max = 300) => s.replace(/[\u0000-\u001f\u007f-\u009f\u202A-\u202E\u2066-\u2069]/g, '?').slice(0, max);

export class ShareManager extends EventEmitter<{ event: [ShareEvent]; join: [JoinRequest]; joinDone: [{ joinId: string; shareId: string; approved: boolean }]; changed: [] }> {
  private active = new Map<string, Active>();
  private joins = new Map<string, JoinRequest>();
  private recent: ShareEvent[] = [];
  private seq = Date.now();
  private listener: ListenerHandle | null = null;
  private starting: Promise<ListenerHandle> | null = null;
  private ending = new Map<string, Promise<void>>();
  private endedWaiters = new Map<string, () => void>();
  private runtimeCache: Runtime | null | undefined;
  private funnelIsOn = false;

  constructor(private o: ShareManagerOptions) { super(); }

  runtime(): Runtime | null {
    if (this.runtimeCache === undefined) this.runtimeCache = (this.o.runtime ?? detectRuntime)();
    return this.runtimeCache;
  }

  // ---------- views ----------
  info(m: ShareMeta): ShareInfo {
    return { id: m.id, projectName: m.projectName, guest: m.guest, mode: m.mode, state: m.state, expiresAt: m.expiresAt, joined: m.joined, online: this.active.has(m.id), endReason: m.endReason };
  }
  list(): ShareInfo[] {
    const all = listShares().filter((m) => m.state === 'active' || m.state === 'ended');
    return all.map((m) => this.info(this.active.get(m.id)?.meta ?? m));
  }
  activeIds(): string[] { return [...this.active.keys()]; }
  events(shareId?: string, since = 0): ShareEvent[] { return this.recent.filter((e) => (!shareId || e.shareId === shareId) && e.seq > since); }
  pendingJoins(shareId?: string): JoinRequest[] { return [...this.joins.values()].filter((j) => !shareId || j.shareId === shareId); }
  snapshot(reqId?: string): AgentMsg { return { t: 'shares', reqId, shares: this.list(), events: this.recent.slice(-100), joins: this.pendingJoins() }; }

  private event(m: ShareMeta, kind: ShareEventKind, text: string) {
    const e: ShareEvent = { shareId: m.id, seq: ++this.seq, at: Date.now(), kind, text: clean(text, 600) };
    this.recent.push(e);
    if (this.recent.length > 500) this.recent.splice(0, this.recent.length - 500);
    try { appendFileSync(eventsPathOf(m.id), JSON.stringify(e) + '\n', { mode: 0o600 }); } catch { /* folder gone */ }
    this.o.publish({ t: 'share.event', event: e });
    this.emit('event', e);
  }
  private changed() { this.o.publish(this.snapshot()); this.emit('changed'); }

  // ---------- listener + funnel ----------
  private origin(): string {
    if (this.o.guestOrigin) return this.o.guestOrigin.replace(/\/$/, '');
    const ts = tailscaleInfo();
    if (!ts.installed || !ts.running || !ts.dnsName) throw new Error(`Guests reach your PC through Tailscale, which is not running here. ${FUNNEL_HELP}`);
    return `https://${ts.dnsName}:${GUEST_FUNNEL_PORT}`;
  }
  private async ensureListener(origin: string): Promise<ListenerHandle> {
    if (this.listener) return this.listener;
    if (!this.starting) {
      this.starting = this.o.startListener(this.o.guestPort, origin).then((h) => {
        h.on('message', (m) => this.onListener(m));
        h.on('exit', () => {
          if (this.listener !== h) return;
          this.listener = null;
          // fail closed: no listener means nobody can watch the guest, so every share ends
          for (const id of [...this.active.keys()]) void this.end(id, 'the guest listener stopped');
        });
        this.listener = h;
        return h;
      }).finally(() => { this.starting = null; });
    }
    return this.starting;
  }
  private setFunnel(on: boolean, port = 0) {
    if (on === this.funnelIsOn) return;
    if (on) {
      const before = publicPorts();
      if (before.error) throw new Error(`Could not check Tailscale Funnel: ${before.error}`);
      const others = before.ports.filter((p) => p !== GUEST_FUNNEL_PORT);
      if (others.length) throw new Error(`Tailscale Funnel already makes port ${others.join(', ')} public on this PC, which may be your private ccpocket app. ccpocket will not share while that is on. Turn it off with: tailscale funnel --https=${others[0]} off`);
      const r = funnelOn(port);
      if (!r.ok) throw new Error(`Could not turn on Tailscale Funnel: ${r.note || 'unknown error'}. ${FUNNEL_HELP}`);
      const after = publicPorts();
      if (after.ports.some((p) => p !== GUEST_FUNNEL_PORT)) { funnelOff(); throw new Error('Tailscale Funnel exposed more than the guest port; turned it off again.'); }
      this.funnelIsOn = true;
      writeFileSync(`${sharesDir()}/.funnel-on`, `${Date.now()}\n`, { mode: 0o600 });
      this.o.audit('funnel.on', { port: GUEST_FUNNEL_PORT });
    } else {
      const r = funnelOff();
      if (!r.ok) this.o.log.warn('funnel off failed', r.note);
      this.funnelIsOn = false;
      try { writeFileSync(`${sharesDir()}/.funnel-on`, ''); } catch { /* */ }
      this.o.audit('funnel.off', {});
    }
  }
  funnelOn() { return this.funnelIsOn; }

  // ---------- lifecycle ----------
  /** Start a prepared share (state "ready"): listener, Funnel, invite. Returns the invite link and the one-time code. */
  async start(id: string): Promise<{ invite: string; code: string; expiresAt: number }> {
    const meta = loadShare(id);
    if (!meta) throw new Error('no such share');
    if (meta.state !== 'ready') throw new Error(`this share is ${meta.state}`);
    const rt = this.runtime();
    if (meta.mode === 'edit+run' && !rt) throw new Error('No Docker or Podman here, so a guest terminal is not possible. Share with --mode edit instead.');
    if (rt) {
      // the CLI builds or checks the image before starting (that can take minutes); here we only look it up
      const img = imageExists(rt, meta.image);
      if (!img && meta.mode === 'edit+run') throw new Error(`The sandbox image ${meta.image} is missing. Run ccpocket share again to prepare it.`);
      if (!img) meta.image = ''; // no usable image: this file-only share collects its patch on the host (see sandbox.ts)
    } else meta.image = '';
    const origin = this.origin();
    const listener = await this.ensureListener(origin);
    try { this.setFunnel(true, listener.port); }
    catch (e) { if (!this.active.size) await this.stopListener(); throw e; }

    const token = randomBytes(32).toString('base64url');
    const code = newInviteCode();
    const duration = Math.min(Math.max(meta.expiresAt - meta.createdAt, 60_000), MAX_SHARE_MS);
    meta.startedAt = Date.now();
    meta.expiresAt = meta.startedAt + duration;
    meta.state = 'active';
    saveShare(meta);
    listener.send({ t: 'share.add', share: {
      id: meta.id, guest: meta.guest, projectName: meta.projectName, mode: meta.mode, expiresAt: meta.expiresAt, work: `${shareDirOf(meta.id)}/work`,
      inviteHash: sha256(token), codeHash: sha256(normCode(code)), image: meta.image, limits: { ...DEFAULT_LIMITS, network: meta.network },
    } });
    // Checked against the wall clock at least every 30 s: Node's timers stand still while the PC sleeps, and a share
    // must not outlive its end time (container, Funnel) after a suspend.
    const entry: Active = { meta, timer: setTimeout(() => undefined, 0) };
    const tick = () => {
      if (this.active.get(meta.id) !== entry) return;
      const left = meta.expiresAt - Date.now();
      if (left <= 0) { void this.end(meta.id, 'time is up'); return; }
      entry.timer = setTimeout(tick, Math.min(left, 30_000));
      entry.timer.unref();
    };
    clearTimeout(entry.timer);
    this.active.set(meta.id, entry);
    tick();
    this.event(meta, 'started', `Shared ${meta.projectName} with ${meta.guest} (${meta.mode}) until ${new Date(meta.expiresAt).toLocaleTimeString()}`);
    this.o.audit('share.start', { id: meta.id, guest: meta.guest, mode: meta.mode, project: meta.projectName, expiresAt: meta.expiresAt });
    this.changed();
    return { invite: `${origin}/g/${meta.id}#${token}`, code, expiresAt: meta.expiresAt };
  }

  /** End a share: revoke the guest, stop their containers, collect the patch in the sandbox, and close Funnel if it was the last one. */
  end(id: string, reason: string): Promise<void> {
    const running = this.ending.get(id);
    if (running) return running;
    const p = this.doEnd(id, reason).finally(() => this.ending.delete(id));
    this.ending.set(id, p);
    return p;
  }
  private async doEnd(id: string, reason: string) {
    const a = this.active.get(id);
    const meta = a?.meta ?? loadShare(id);
    if (!meta || meta.state !== 'active') return;
    if (a) clearTimeout(a.timer);
    this.active.delete(id);
    for (const j of this.pendingJoins(id)) { this.joins.delete(j.joinId); this.o.publish({ t: 'share.join.done', joinId: j.joinId, approved: false }); this.emit('joinDone', { joinId: j.joinId, shareId: id, approved: false }); }
    if (this.listener) {
      const done = new Promise<void>((resolve) => { const t = setTimeout(resolve, 15_000); this.endedWaiters.set(id, () => { clearTimeout(t); resolve(); }); });
      this.listener.send({ t: 'share.end', id, reason });
      await done;
      this.endedWaiters.delete(id);
    }
    const rt = this.runtime();
    if (rt) killShareContainers(rt, id); // belt and braces: nothing of this guest keeps running
    meta.state = 'ended'; meta.endedAt = Date.now(); meta.endReason = reason;
    try {
      const patch = await makePatch({ shareId: id, shareDir: shareDirOf(id), snapshotCommit: meta.snapshotCommit, runtime: meta.image ? rt : null, image: meta.image });
      writeFileSync(patchPathOf(id), patch, { mode: 0o600 });
      meta.patch = { files: parsePatch(patch.toString('utf8')).files.length, bytes: patch.length, at: Date.now() };
    } catch (e) { meta.error = (e as Error).message; this.o.log.warn('patch failed', meta.error); }
    saveShare(meta);
    const changes = meta.patch ? (meta.patch.files ? `${meta.patch.files} file(s) changed (${fmtBytes(meta.patch.bytes)}). Review: ccpocket share review ${id}` : 'No changes.') : `Could not collect the changes: ${meta.error}`;
    this.event(meta, 'ended', `Share with ${meta.guest} ended (${reason}). ${changes}`);
    this.o.audit('share.end', { id, reason, files: meta.patch?.files ?? null });
    if (!this.active.size) await this.stopListener();
    this.changed();
  }
  private async stopListener() {
    if (this.funnelIsOn) { try { this.setFunnel(false); } catch (e) { this.o.log.warn('funnel off', (e as Error).message); } }
    const l = this.listener; this.listener = null;
    if (l) await l.stop();
  }

  setMode(id: string, mode: ShareMode, by: string): { ok: boolean; error?: string } {
    const a = this.active.get(id);
    if (!a) return { ok: false, error: 'this share is not running' };
    if (mode === 'edit+run') {
      const rt = this.runtime();
      if (!rt || !a.meta.image) return { ok: false, error: 'No working sandbox for this share, so it cannot have a terminal.' };
    }
    const old = a.meta.mode;
    a.meta.mode = mode; saveShare(a.meta);
    this.listener?.send({ t: 'share.mode', id, mode });
    this.event(a.meta, 'role', `${a.meta.guest} is now ${mode} (was ${old}; changed ${by})`);
    this.o.audit('share.role', { id, from: old, to: mode, by });
    this.changed();
    return { ok: true };
  }

  decide(joinId: string, approve: boolean, by: string): boolean {
    const j = this.joins.get(joinId);
    if (!j) return false;
    this.joins.delete(joinId);
    const a = this.active.get(j.shareId);
    if (!a) return false;
    this.listener?.send({ t: 'join.decision', id: j.shareId, joinId, approve });
    if (approve) { a.meta.joined = true; saveShare(a.meta); }
    this.event(a.meta, approve ? 'joined' : 'join-denied', approve ? `${a.meta.guest} joined (allowed ${by})` : `${a.meta.guest} was not let in (${by})`);
    this.o.audit(approve ? 'share.join.allow' : 'share.join.deny', { id: j.shareId, by });
    this.o.publish({ t: 'share.join.done', joinId, approved: approve });
    this.emit('joinDone', { joinId, shareId: j.shareId, approved: approve });
    if (!approve) void this.end(j.shareId, 'the owner did not let the guest in');
    this.changed();
    return true;
  }

  private onListener(m: FromListener) {
    if (m.t === 'share.ended') { this.endedWaiters.get(m.id)?.(); return; }
    if (m.t === 'ready') return;
    const a = this.active.get(m.id);
    if (!a) return;
    const g = a.meta.guest;
    switch (m.t) {
      case 'join': {
        const j: JoinRequest = { shareId: m.id, joinId: m.joinId, guest: g, projectName: a.meta.projectName, mode: a.meta.mode, at: Date.now() };
        this.joins.set(j.joinId, j);
        this.event(a.meta, 'join-request', `${g} asks to join ${a.meta.projectName}${m.agent ? ` (${clean(m.agent, 80)})` : ''}`);
        this.o.alert('guest-join', `${g} asks to join ${a.meta.projectName}. Allow it on your PC or in the app.`, true);
        this.o.publish({ t: 'share.join', join: j });
        this.emit('join', j);
        return;
      }
      case 'leave': void this.end(m.id, `${g} left`); return;
      case 'event': {
        const path = m.path ? clean(m.path, 300) : '';
        const detail = m.detail ? clean(m.detail, 300) : '';
        const text: Record<typeof m.kind, string> = {
          open: `${g} opened ${path}`, save: `${g} saved ${path}${m.bytes !== undefined ? ` (${fmtBytes(m.bytes)})` : ''}`,
          create: `${g} created ${path}`, delete: `${g} deleted ${path}`, command: `${g} ran: ${detail}`, terminal: `${g} ${detail}`,
          blocked: `Blocked: ${g} ${detail}${path ? ` (${path})` : ''}`, alert: `Alert in ${g}'s share: ${detail}`,
        };
        this.event(a.meta, m.kind, text[m.kind]);
        if (m.kind === 'blocked' || m.kind === 'alert') this.o.alert('guest-blocked', text[m.kind], true);
        if (m.kind === 'command' || m.kind === 'save' || m.kind === 'create' || m.kind === 'delete' || m.kind === 'blocked') this.o.audit(`guest.${m.kind}`, { id: m.id, path: path || undefined, detail: detail || undefined });
        return;
      }
    }
  }

  /** Panic / shutdown: end everything. Returns how many shares were running. */
  async endAll(reason: string): Promise<number> {
    const ids = [...this.active.keys()];
    await Promise.all(ids.map((id) => this.end(id, reason)));
    await this.stopListener();
    return ids.length;
  }

  /** After a restart: shares still marked active were cut off; end them properly and make sure Funnel is off. */
  async recover(): Promise<number> {
    const stale = listShares().filter((m) => m.state === 'active');
    for (const m of stale) await this.end(m.id, 'ccpocket restarted');
    const marker = `${sharesDir()}/.funnel-on`;
    if (existsSync(marker) && readFileSync(marker, 'utf8').trim()) {
      const r = funnelOff();
      if (!r.ok) this.o.log.warn('funnel off after restart failed', r.note);
      try { writeFileSync(`${sharesDir()}/.funnel-on`, ''); } catch { /* */ }
    }
    return stale.length;
  }
}
