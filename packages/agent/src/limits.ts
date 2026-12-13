import { closeSync, openSync, readSync, fstatSync } from 'node:fs';

/**
 * Usage limits and failures, for sessions nobody is watching.
 *
 * Claude Code (2.1.234+) already waits out a claude.ai usage limit in an open session and continues by itself, and it
 * reports that through hooks. ccpocket builds on it:
 *  - it tells the phone when a limit stops Claude (with the reset time), and again when Claude continues;
 *  - when Claude Code waits for Enter (the PC slept through the reset), ccpocket presses it;
 *  - as a watchdog: if Claude still has not continued GRACE_MS after the reset (a weekly limit more than 24 hours out,
 *    automatic continue turned off or cancelled), ccpocket types "continue" into a session it runs, at most MAX_TRIES times;
 *  - when it can't (the session isn't one ccpocket runs, it ended, or you typed in it since), the phone gets a notification
 *    so you can restart it there.
 * After an overloaded API (server_error), it retries once after RETRY_MS. Nothing is typed when auto-continue is off,
 * and nothing is ever typed into a session that is still printing (Esc would interrupt a working Claude).
 */

export type NoticeKind = 'limited' | 'resumed' | 'error' | 'needs-you';

/** A Claude session ccpocket runs in its own terminal. */
export interface SessionHandle {
  alive(): boolean;
  /** Milliseconds since the terminal last printed anything. */
  quietFor(): number;
  /** Someone typed into the terminal after this time. */
  typedSince(t: number): boolean;
  write(data: string): void;
}

export interface LimitDeps {
  /** "Continue after usage limits" is on. */
  enabled(): boolean;
  session(projectId: string): SessionHandle | null;
  notify(projectId: string, kind: NoticeKind, text: string): void;
  /** The project's waiting state changed (for the phone's project card). */
  changed(projectId: string): void;
  log(msg: string): void;
  now?(): number;
}

/** What the phone shows on a project that waits for a usage limit. */
export interface Waiting { since: number; resetsAt: number | null; text: string }

interface State extends Waiting {
  reason: 'limit' | 'error';
  name: string;
  tries: number;
  lastTry: number | null;
  postponed: number;
  timer: NodeJS.Timeout | null;
}

export const GRACE_MS = 10 * 60_000;              // after the reset, give Claude Code's own continue this long
export const UNKNOWN_RESET_MS = 5 * 60 * 60_000;  // no reset time in the message: a session window is 5 hours
export const RETRY_MS = 10 * 60_000;              // after an overloaded API
export const MAX_TRIES = 3;
export const MAX_ERROR_TRIES = 1;
export const BUSY_MS = 20_000;                    // the terminal printed this recently: Claude is probably working
export const POSTPONE_MS = 5 * 60_000;
export const MAX_POSTPONES = 6;
export const FORGET_MS = 30 * 60_000;             // after typing "continue", forget the episode if nothing else happens
const SAME_EPISODE_MS = 15 * 60_000;              // a new limit this soon after our "continue" counts as the same episode
// Timers are checked against the wall clock this often: Node's timers stand still while the PC is suspended.
const CHECK_MS = 60_000;
const RESUMED_DEDUPE_MS = 2 * 60_000;              // Enter after a sleep, then Claude Code's own "resumed": one notification

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/**
 * The reset time in Claude Code's limit message, e.g. "You've hit your session limit · resets 3:45pm",
 * "... resets Mon 12:00am", "resets 15:45", "resets in 2h 5m", "Your limit will reset at 5pm (Europe/Berlin)".
 * Times are local: ccpocket and Claude Code run on the same PC. Returns null when there is no time in the text.
 */
export function parseReset(text: string, now: Date): number | null {
  const s = text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, ' ');
  const rel = /\bresets?\s+in\s+(?:(\d+)\s*h(?:ours?|rs?)?)?\s*(?:(\d+)\s*m(?:in(?:utes?|s)?)?)?/i.exec(s);
  if (rel && (rel[1] || rel[2])) return now.getTime() + (Number(rel[1] ?? 0) * 60 + Number(rel[2] ?? 0)) * 60_000;
  const day = '(?:(sun|mon|tue|wed|thu|fri|sat)[a-z]*\\.?,?\\s+)?';
  const m = new RegExp(`\\bresets?(?:\\s+at)?\\s+${day}(\\d{1,2})(?::(\\d{2}))?\\s*([ap])\\.?m\\.?(?![a-z])`, 'i').exec(s)
    ?? new RegExp(`\\bresets?(?:\\s+at)?\\s+${day}(\\d{1,2}):(\\d{2})()(?!\\d)`, 'i').exec(s);
  if (!m) return null;
  let h = Number(m[2]);
  const min = Number(m[3] ?? 0);
  const ap = (m[4] ?? '').toLowerCase();
  if (min > 59) return null;
  if (ap) { if (h < 1 || h > 12) return null; h = (h % 12) + (ap === 'p' ? 12 : 0); }
  else if (h > 23) return null;
  const d = new Date(now.getTime());
  d.setHours(h, min, 0, 0);
  const past = () => d.getTime() <= now.getTime() - 60_000;
  if (m[1]) {
    let add = (DAYS.indexOf(m[1].toLowerCase()) - d.getDay() + 7) % 7;
    if (add === 0 && past()) add = 7;
    d.setDate(d.getDate() + add);
  } else if (past()) d.setDate(d.getDate() + 1);
  return d.getTime();
}

/** "3:45pm" today, "Mon 12:00am" on another day (local time). */
export function clock(t: number, now: number): string {
  const d = new Date(t);
  const h = d.getHours();
  const hm = `${h % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')}${h < 12 ? 'am' : 'pm'}`;
  return new Date(now).toDateString() === d.toDateString() ? hm : `${DAYS[d.getDay()]![0]!.toUpperCase()}${DAYS[d.getDay()]!.slice(1)} ${hm}`;
}

const short = (s: string, n = 160) => s.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);

export class LimitWatch {
  private states = new Map<string, State>();
  private resumedAt = new Map<string, number>();
  constructor(private deps: LimitDeps) {}

  private now() { return this.deps.now?.() ?? Date.now(); }

  private resumed(projectId: string, text: string) {
    const now = this.now();
    const last = this.resumedAt.get(projectId);
    this.resumedAt.set(projectId, now);
    if (last !== undefined && now - last < RESUMED_DEDUPE_MS) return;
    this.deps.notify(projectId, 'resumed', text);
  }

  /** For the project card: the project waits for a usage limit. */
  waiting(projectId: string): Waiting | null {
    const s = this.states.get(projectId);
    return s && s.reason === 'limit' ? { since: s.since, resetsAt: s.resetsAt, text: s.text } : null;
  }

  /** Claude Code's StopFailure hook: a turn ended on an API error. */
  failure(projectId: string, name: string, error: string, text: string) {
    const now = this.now();
    const prev = this.states.get(projectId);
    const sameEpisode = !!prev && prev.lastTry !== null && now - prev.lastTry < SAME_EPISODE_MS;
    const tries = sameEpisode ? prev.tries : 0;
    const hadLimit = prev?.reason === 'limit';
    this.drop(projectId, false);
    const on = this.deps.enabled();
    if (error === 'rate_limit') {
      const resetsAt = parseReset(text, new Date(now));
      this.states.set(projectId, { reason: 'limit', since: now, resetsAt, text: short(text), name, tries, lastTry: null, postponed: 0, timer: null });
      // Armed even when auto-continue is off: then it only tells you that the limit has reset.
      this.arm(projectId, (resetsAt ?? now + UNKNOWN_RESET_MS) + GRACE_MS - now);
      const when = resetsAt ? ` · resets ${clock(resetsAt, now)}` : '';
      const then = !on ? ' ccpocket will tell you after the reset.'
        : tries >= MAX_TRIES ? ` ccpocket won't type "continue" again after ${tries} tries; it will tell you after the reset.`
          : tries ? ` ccpocket will try again after the reset (try ${tries + 1} of ${MAX_TRIES}).` : ' It continues after the reset.';
      this.deps.notify(projectId, 'limited', `Claude hit its usage limit in ${name}${when}.${then}`);
      this.deps.changed(projectId);
      return;
    }
    if (hadLimit) this.deps.changed(projectId);
    const what = short(text || error.replace(/_/g, ' '));
    const retry = on && error === 'server_error' && tries < MAX_ERROR_TRIES;
    if (retry) {
      this.states.set(projectId, { reason: 'error', since: now, resetsAt: null, text: what, name, tries, lastTry: null, postponed: 0, timer: null });
      this.arm(projectId, RETRY_MS);
    }
    this.deps.notify(projectId, 'error', `Claude stopped with an error in ${name}: ${what}.${retry ? ' ccpocket will try once more in 10 minutes.' : ' Open ccpocket to continue.'}`);
  }

  /** Claude Code's Notification hook with a quota_* type. Returns false for other types. */
  quota(projectId: string, name: string, type: string, message: string): boolean {
    const now = this.now();
    const st = this.states.get(projectId);
    if (type === 'quota_auto_resume_fired') {
      this.drop(projectId);
      this.resumed(projectId, `Claude continued in ${name} after the usage limit reset.`);
      return true;
    }
    if (type === 'quota_auto_resume_stale') {
      const s = this.deps.session(projectId);
      const since = st?.since ?? now - 30 * 60_000;
      this.drop(projectId);
      // Enter would also send anything typed into the prompt, so only when nobody typed since the limit.
      if (this.deps.enabled() && s?.alive() && !s.typedSince(since)) {
        s.write('\r');
        this.resumed(projectId, `The usage limit reset while the PC slept. ccpocket pressed Enter, so Claude continues in ${name}.`);
      } else {
        this.deps.notify(projectId, 'needs-you', `The usage limit reset in ${name}. Press Enter in the session (open it in ccpocket) to continue.`);
      }
      return true;
    }
    if (type === 'quota_auto_resume_disabled') {
      this.drop(projectId);
      this.deps.notify(projectId, 'needs-you', `Claude Code stopped waiting for the usage limit in ${name}${message ? ` (${short(message, 120)})` : ''}. Open ccpocket to continue.`);
      return true;
    }
    return false;
  }

  /** Claude finished a turn normally, so it is no longer stuck. */
  stopped(projectId: string) {
    const st = this.states.get(projectId);
    if (st && this.now() - st.since > 60_000) this.drop(projectId);
  }

  /** The terminal ccpocket ran Claude in ended. */
  exited(projectId: string, name: string, code: number | null, signal: number | null, byUs: boolean) {
    this.drop(projectId);
    // Deliberate: ccpocket stopped it, /exit (code 0), or Ctrl+C (code 130 or SIGINT).
    if (byUs || (code === 0 && !signal) || code === 130 || signal === 2) return;
    const why = signal ? ` (signal ${signal})` : code !== null ? ` (exit code ${code})` : '';
    this.deps.notify(projectId, 'error', `Claude Code stopped unexpectedly in ${name}${why}. Open ccpocket to start it again.`);
  }

  dispose() { for (const id of [...this.states.keys()]) this.drop(id, false); }

  /** Run `fn` once `ms` have passed on the wall clock (also after the PC slept), unless the state was replaced or dropped. */
  private arm(projectId: string, ms: number, fn = () => this.fire(projectId)) {
    const st = this.states.get(projectId);
    if (!st) return;
    if (st.timer) clearTimeout(st.timer);
    const due = this.now() + Math.max(ms, 1_000);
    const wait = (left: number) => { st.timer = setTimeout(tick, Math.min(left, CHECK_MS)); st.timer.unref?.(); };
    const tick = () => {
      if (this.states.get(projectId) !== st) return;
      const left = due - this.now();
      if (left > 0) { wait(left); return; }
      st.timer = null;
      fn();
    };
    wait(Math.max(ms, 1_000));
  }

  private drop(projectId: string, announce = true) {
    const st = this.states.get(projectId);
    if (!st) return;
    if (st.timer) clearTimeout(st.timer);
    this.states.delete(projectId);
    if (announce && st.reason === 'limit') this.deps.changed(projectId);
  }

  /** The watchdog: Claude should have continued by now. */
  private fire(projectId: string) {
    const st = this.states.get(projectId);
    if (!st) return;
    st.timer = null;
    const after = st.reason === 'limit' ? 'The usage limit has reset' : 'Claude is still stopped after the error';
    if (!this.deps.enabled()) {
      this.drop(projectId);
      this.deps.notify(projectId, 'needs-you', `${after} in ${st.name}. Open ccpocket to continue.`);
      return;
    }
    const s = this.deps.session(projectId);
    if (!s || !s.alive()) {
      this.drop(projectId);
      this.deps.notify(projectId, 'needs-you', `${after} in ${st.name}, but its session isn't running in ccpocket. Open ccpocket to start it again.`);
      return;
    }
    if (s.typedSince(st.since)) { this.drop(projectId); return; } // you took over
    if (s.quietFor() < BUSY_MS) {
      // Still printing: Claude is probably working already. Never press keys into it: Esc would interrupt it.
      if (st.postponed < MAX_POSTPONES) { st.postponed++; this.arm(projectId, POSTPONE_MS); return; }
      this.drop(projectId);
      this.resumed(projectId, `${after} in ${st.name}. Claude looks busy, so ccpocket left it alone.`);
      return;
    }
    if (st.tries >= (st.reason === 'limit' ? MAX_TRIES : MAX_ERROR_TRIES)) {
      this.drop(projectId);
      this.deps.notify(projectId, 'needs-you', `Claude still hasn't continued in ${st.name} after ${st.tries} tries. Open ccpocket to check on it.`);
      return;
    }
    st.tries++;
    st.lastTry = this.now();
    // Esc first closes a menu the limit may have opened (it does nothing at an empty prompt), then type and send.
    s.write('\u001b');
    setTimeout(() => {
      if (!s.alive()) return;
      s.write('continue');
      setTimeout(() => { if (s.alive()) s.write('\r'); }, 80);
    }, 300).unref?.();
    this.deps.log(`auto-continue: typed "continue" in ${st.name} (try ${st.tries})`);
    this.resumed(projectId, `${after}: ccpocket typed "continue" in ${st.name}.`);
    st.since = st.lastTry;
    this.arm(projectId, FORGET_MS, () => this.drop(projectId)); // a new limit or error re-arms; a finished turn clears
  }
}

/**
 * True when the transcript shows Claude kept going after its latest Stop hooks: another Stop hook (such as a
 * keep-going hook) told it to continue, so "Claude finished" would be wrong. Unsure means false.
 */
export function continuedAfterStop(tail: string): boolean {
  const lines = tail.split('\n');
  let i = -1;
  for (let k = lines.length - 1; k >= 0; k--) if (lines[k]!.includes('"stop_hook_summary"')) { i = k; break; }
  if (i === -1) return false;
  for (const l of lines.slice(i + 1)) {
    if (!l.trim()) continue;
    try {
      // The hook's "keep going" reason comes back as a user or attachment entry, then Claude answers (assistant).
      const e = JSON.parse(l) as { type?: unknown };
      if (e.type === 'assistant' || e.type === 'user' || e.type === 'attachment') return true;
    } catch { /* a line still being written */ }
  }
  return false;
}

/** The last `bytes` of a file (whole lines only), or '' when it can't be read. */
export function readTail(path: string, bytes = 256 * 1024): string {
  let fd: number | null = null;
  try {
    fd = openSync(path, 'r');
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - start);
    readSync(fd, buf, 0, buf.length, start);
    const text = buf.toString('utf8');
    return start > 0 ? text.slice(text.indexOf('\n') + 1) : text;
  } catch { return ''; }
  finally { if (fd !== null) closeSync(fd); }
}
