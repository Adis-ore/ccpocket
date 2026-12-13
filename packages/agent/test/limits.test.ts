import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BUSY_MS, FORGET_MS, GRACE_MS, LimitWatch, MAX_POSTPONES, MAX_TRIES, POSTPONE_MS, RETRY_MS,
  clock, continuedAfterStop, parseReset, readTail, type NoticeKind, type SessionHandle,
} from '../src/limits';

// Monday 14 December 2026, 10:00 on the PC's clock (Claude Code prints reset times in local time too).
const MON_10AM = new Date(2026, 11, 14, 10, 0, 0, 0);
const at = (day: number, h: number, m = 0) => new Date(2026, 11, day, h, m, 0, 0).getTime();
const HOUR = 60 * 60_000;

describe('parseReset', () => {
  it.each([
    ["You've hit your session limit · resets 3:45pm", at(14, 15, 45)],
    ['resets 3pm', at(14, 15)],
    ['resets 9am', at(15, 9)], // already past today: tomorrow
    ['resets 12pm', at(14, 12)],
    ['resets 12am', at(15, 0)],
    ['resets 15:45', at(14, 15, 45)],
    ["You've hit your weekly limit · resets Mon 12:00am", at(21, 0)], // this Monday's midnight has passed
    ['resets Wed 8:30pm', at(16, 20, 30)],
    ['resets Monday 11am', at(14, 11)],
    ['Your limit will reset at 5pm (Europe/Berlin)', at(14, 17)],
    ['\u001b[1mresets\u001b[22m 4:05 p.m.', at(14, 16, 5)],
  ])('%s', (text, want) => { expect(parseReset(text, MON_10AM)).toBe(want); });

  it('reads relative times', () => {
    expect(parseReset('Usage limit · resets in 2h 5m', MON_10AM)).toBe(MON_10AM.getTime() + 125 * 60_000);
    expect(parseReset('resets in 45 minutes', MON_10AM)).toBe(MON_10AM.getTime() + 45 * 60_000);
    expect(parseReset('resets in 1 hr 20 min', MON_10AM)).toBe(MON_10AM.getTime() + 80 * 60_000);
  });

  it('returns null without a usable time', () => {
    for (const t of ['API Error: Rate limit reached', 'resets 25:00', 'resets 13pm', 'resets 9:75pm', 'resets soon', '']) {
      expect(parseReset(t, MON_10AM)).toBeNull();
    }
  });

  it('prints times like Claude Code', () => {
    expect(clock(at(14, 15, 45), MON_10AM.getTime())).toBe('3:45pm');
    expect(clock(at(14, 12, 5), MON_10AM.getTime())).toBe('12:05pm');
    expect(clock(at(21, 0), MON_10AM.getTime())).toBe('Mon 12:00am');
  });
});

/** A ccpocket terminal: like the real one, ccpocket's own keys count as input. */
function setup(opts: { enabled?: boolean; session?: boolean } = {}) {
  const notes: { id: string; kind: NoticeKind; text: string }[] = [];
  const changed: string[] = [];
  const s = { alive: true, quietMs: 60_000, typedAt: 0, out: '' };
  const enabled = opts.enabled ?? true;
  const handle: SessionHandle = {
    alive: () => s.alive,
    quietFor: () => s.quietMs,
    typedSince: (t) => s.typedAt > t,
    write: (d) => { s.out += d; s.typedAt = Date.now(); },
  };
  const w = new LimitWatch({
    enabled: () => enabled,
    session: () => (opts.session === false ? null : handle),
    notify: (id, kind, text) => { notes.push({ id, kind, text }); },
    changed: (id) => { changed.push(id); },
    log: () => undefined,
  });
  return { w, s, notes, changed };
}

describe('LimitWatch', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(MON_10AM); });
  afterEach(() => { vi.useRealTimers(); });

  it('tells the phone about the limit, then types "continue" into a quiet session after the reset', () => {
    const { w, s, notes, changed } = setup();
    w.failure('p', 'demo', 'rate_limit', "You've hit your session limit · resets 3:45pm");
    expect(notes).toEqual([{ id: 'p', kind: 'limited', text: 'Claude hit its usage limit in demo · resets 3:45pm. It continues after the reset.' }]);
    expect(w.waiting('p')).toEqual({ since: MON_10AM.getTime(), resetsAt: at(14, 15, 45), text: "You've hit your session limit · resets 3:45pm" });
    expect(changed).toEqual(['p']);

    // Claude Code's own continue gets GRACE_MS first
    vi.advanceTimersByTime(at(14, 15, 45) + GRACE_MS - MON_10AM.getTime() - 1_000);
    expect(s.out).toBe('');
    vi.advanceTimersByTime(1_000);
    expect(s.out).toBe('\u001b'); // Esc first: closes a menu the limit may have opened
    vi.advanceTimersByTime(400);
    expect(s.out).toBe('\u001bcontinue\r');
    expect(notes.at(-1)).toEqual({ id: 'p', kind: 'resumed', text: 'The usage limit has reset: ccpocket typed "continue" in demo.' });

    vi.advanceTimersByTime(FORGET_MS + 60_000);
    expect(w.waiting('p')).toBeNull();
    expect(s.out).toBe('\u001bcontinue\r');
  });

  it("stands down when Claude Code continues by itself", () => {
    const { w, s, notes } = setup();
    w.failure('p', 'demo', 'rate_limit', 'resets 11am');
    expect(w.quota('p', 'demo', 'quota_auto_resume_fired', '')).toBe(true);
    expect(w.waiting('p')).toBeNull();
    expect(notes.at(-1)).toEqual({ id: 'p', kind: 'resumed', text: 'Claude continued in demo after the usage limit reset.' });
    vi.advanceTimersByTime(5 * HOUR);
    expect(s.out).toBe('');
    expect(w.quota('p', 'demo', 'idle_prompt', '')).toBe(false);
  });

  it('presses Enter when Claude Code waits after the PC slept, and sends one notification', () => {
    const { w, s, notes } = setup();
    w.failure('p', 'demo', 'rate_limit', 'resets 11am');
    expect(w.quota('p', 'demo', 'quota_auto_resume_stale', '')).toBe(true);
    expect(s.out).toBe('\r');
    w.quota('p', 'demo', 'quota_auto_resume_fired', ''); // Claude Code then reports its own continue
    expect(notes.filter((n) => n.kind === 'resumed')).toHaveLength(1);
    expect(notes.at(-1)?.text).toContain('pressed Enter');
  });

  it('does not press Enter when someone typed into the prompt (Enter would send it)', () => {
    const { w, s, notes } = setup();
    w.failure('p', 'demo', 'rate_limit', 'resets 11am');
    vi.advanceTimersByTime(1_000);
    s.typedAt = Date.now();
    w.quota('p', 'demo', 'quota_auto_resume_stale', '');
    expect(s.out).toBe('');
    expect(notes.at(-1)?.kind).toBe('needs-you');
  });

  it('tells you when Claude Code gives up waiting', () => {
    const { w, notes } = setup();
    w.failure('p', 'demo', 'rate_limit', 'resets 11am');
    w.quota('p', 'demo', 'quota_auto_resume_disabled', 'too many automatic continues');
    expect(notes.at(-1)?.kind).toBe('needs-you');
    expect(notes.at(-1)?.text).toContain('too many automatic continues');
    expect(w.waiting('p')).toBeNull();
  });

  it('with auto-continue off it types nothing and only tells you after the reset', () => {
    const { w, s, notes } = setup({ enabled: false });
    w.failure('p', 'demo', 'rate_limit', 'resets 11am');
    expect(notes[0]?.text).toBe('Claude hit its usage limit in demo · resets 11:00am. ccpocket will tell you after the reset.');
    vi.advanceTimersByTime(HOUR + GRACE_MS);
    expect(s.out).toBe('');
    expect(notes.at(-1)).toEqual({ id: 'p', kind: 'needs-you', text: 'The usage limit has reset in demo. Open ccpocket to continue.' });
    expect(w.waiting('p')).toBeNull();
    w.quota('p', 'demo', 'quota_auto_resume_stale', '');
    expect(s.out).toBe('');
  });

  it("asks you to restart when the session isn't one ccpocket runs", () => {
    const { w, notes } = setup({ session: false });
    w.failure('p', 'demo', 'rate_limit', 'resets 11am');
    vi.advanceTimersByTime(HOUR + GRACE_MS);
    expect(notes.at(-1)?.kind).toBe('needs-you');
    expect(notes.at(-1)?.text).toContain("isn't running in ccpocket");
  });

  it('asks you to restart when the session ended', () => {
    const { w, s, notes } = setup();
    w.failure('p', 'demo', 'rate_limit', 'resets 11am');
    s.alive = false;
    vi.advanceTimersByTime(HOUR + GRACE_MS);
    expect(s.out).toBe('');
    expect(notes.at(-1)?.kind).toBe('needs-you');
  });

  it('leaves the session alone when you typed in it after the limit', () => {
    const { w, s, notes } = setup();
    w.failure('p', 'demo', 'rate_limit', 'resets 11am');
    vi.advanceTimersByTime(5 * 60_000);
    s.typedAt = Date.now();
    vi.advanceTimersByTime(HOUR + GRACE_MS);
    expect(s.out).toBe('');
    expect(notes).toHaveLength(1);
    expect(w.waiting('p')).toBeNull();
  });

  it('waits while the terminal is busy, then types once it is quiet', () => {
    const { w, s } = setup();
    s.quietMs = 1_000;
    w.failure('p', 'demo', 'rate_limit', 'resets 11am');
    vi.advanceTimersByTime(HOUR + GRACE_MS);
    expect(s.out).toBe('');
    s.quietMs = BUSY_MS + 1;
    vi.advanceTimersByTime(POSTPONE_MS + 400);
    expect(s.out).toBe('\u001bcontinue\r');
  });

  it('never presses keys into a session that keeps printing', () => {
    const { w, s, notes } = setup();
    s.quietMs = 1_000;
    w.failure('p', 'demo', 'rate_limit', 'resets 11am');
    vi.advanceTimersByTime(HOUR + GRACE_MS + MAX_POSTPONES * POSTPONE_MS + 1_000);
    expect(s.out).toBe('');
    expect(notes.at(-1)?.kind).toBe('resumed');
    expect(notes.at(-1)?.text).toContain('looks busy');
    expect(w.waiting('p')).toBeNull();
  });

  it(`types "continue" at most ${MAX_TRIES} times in a row, then asks you`, () => {
    const { w, s, notes } = setup();
    for (let i = 0; i < MAX_TRIES; i++) {
      w.failure('p', 'demo', 'rate_limit', 'resets in 1h');
      if (i) expect(notes.at(-1)?.text).toContain(`(try ${i + 1} of ${MAX_TRIES})`);
      vi.advanceTimersByTime(HOUR + GRACE_MS + 400);
      vi.advanceTimersByTime(60_000); // the limit hits again a minute after "continue"
    }
    expect(s.out.split('continue')).toHaveLength(MAX_TRIES + 1);
    w.failure('p', 'demo', 'rate_limit', 'resets in 1h');
    expect(notes.at(-1)?.text).toContain(`won't type "continue" again after ${MAX_TRIES} tries`);
    vi.advanceTimersByTime(HOUR + GRACE_MS + 400);
    expect(s.out.split('continue')).toHaveLength(MAX_TRIES + 1);
    expect(notes.at(-1)?.kind).toBe('needs-you');
    expect(notes.at(-1)?.text).toContain(`after ${MAX_TRIES} tries`);
  });

  it('a limit long after the last "continue" starts a new count', () => {
    const { w, s, notes } = setup();
    w.failure('p', 'demo', 'rate_limit', 'resets in 1h');
    vi.advanceTimersByTime(HOUR + GRACE_MS + 400);
    vi.advanceTimersByTime(2 * HOUR);
    w.failure('p', 'demo', 'rate_limit', 'resets in 1h');
    expect(notes.at(-1)?.text).toContain('It continues after the reset.');
    vi.advanceTimersByTime(HOUR + GRACE_MS + 400);
    expect(s.out.split('continue')).toHaveLength(3);
  });

  it('waits five hours when the message has no reset time', () => {
    const { w, s } = setup();
    w.failure('p', 'demo', 'rate_limit', 'API Error: Rate limit reached');
    expect(w.waiting('p')?.resetsAt).toBeNull();
    vi.advanceTimersByTime(5 * HOUR + GRACE_MS - 1_000);
    expect(s.out).toBe('');
    vi.advanceTimersByTime(1_400);
    expect(s.out).toBe('\u001bcontinue\r');
  });

  it('fires on time after the PC slept (Node timers stand still during suspend)', () => {
    const { w, s } = setup();
    w.failure('p', 'demo', 'rate_limit', 'resets 11am');
    vi.setSystemTime(new Date(at(14, 12))); // asleep from 10:00 to 12:00: the clock moved, no timer ran
    vi.advanceTimersByTime(60_000 + 400);
    expect(s.out).toBe('\u001bcontinue\r');
  });

  it('retries once after an overloaded API and reports other errors', () => {
    const { w, s, notes } = setup();
    w.failure('p', 'demo', 'server_error', 'API Error: 529 Overloaded');
    expect(notes.at(-1)).toEqual({ id: 'p', kind: 'error', text: 'Claude stopped with an error in demo: API Error: 529 Overloaded. ccpocket will try once more in 10 minutes.' });
    expect(w.waiting('p')).toBeNull(); // not a usage limit: no card line
    vi.advanceTimersByTime(RETRY_MS + 400);
    expect(s.out).toBe('\u001bcontinue\r');
    expect(notes.at(-1)?.text).toBe('Claude is still stopped after the error: ccpocket typed "continue" in demo.');
    vi.advanceTimersByTime(60_000);
    w.failure('p', 'demo', 'server_error', 'API Error: 529 Overloaded');
    expect(notes.at(-1)?.text).toContain('Open ccpocket to continue.');
    vi.advanceTimersByTime(3 * RETRY_MS);
    expect(s.out).toBe('\u001bcontinue\r');

    w.failure('q', 'other', 'authentication_failed', '');
    expect(notes.at(-1)).toEqual({ id: 'q', kind: 'error', text: 'Claude stopped with an error in other: authentication failed. Open ccpocket to continue.' });
  });

  it('an error after a limit clears the card line', () => {
    const { w, changed } = setup();
    w.failure('p', 'demo', 'rate_limit', 'resets 11am');
    w.failure('p', 'demo', 'billing_error', 'Credit balance too low');
    expect(w.waiting('p')).toBeNull();
    expect(changed).toEqual(['p', 'p']);
  });

  it('a finished turn clears the waiting state; a crash is reported, a deliberate exit is not', () => {
    const { w, notes, changed } = setup();
    w.failure('p', 'demo', 'rate_limit', 'resets 11am');
    w.stopped('p'); // a Stop right next to the limit itself
    expect(w.waiting('p')).not.toBeNull();
    vi.advanceTimersByTime(61_000);
    w.stopped('p');
    expect(w.waiting('p')).toBeNull();
    expect(changed).toEqual(['p', 'p']);

    const n = notes.length;
    w.exited('p', 'demo', 0, null, false);    // /exit
    w.exited('p', 'demo', 130, null, false);  // Ctrl+C
    w.exited('p', 'demo', null, 2, false);    // SIGINT
    w.exited('p', 'demo', 1, null, true);     // ccpocket stopped it
    expect(notes).toHaveLength(n);
    w.exited('p', 'demo', 1, null, false);
    w.exited('p', 'demo', null, 9, false);
    expect(notes.slice(n).map((x) => x.text)).toEqual([
      'Claude Code stopped unexpectedly in demo (exit code 1). Open ccpocket to start it again.',
      'Claude Code stopped unexpectedly in demo (signal 9). Open ccpocket to start it again.',
    ]);
  });

  it('dispose stops every timer', () => {
    const { w, s, notes } = setup();
    w.failure('p', 'demo', 'rate_limit', 'resets 11am');
    w.dispose();
    vi.advanceTimersByTime(3 * HOUR);
    expect(s.out).toBe('');
    expect(notes).toHaveLength(1);
  });
});

describe('continuedAfterStop', () => {
  const line = (o: object) => JSON.stringify(o);
  const stop = line({ type: 'system', subtype: 'stop_hook_summary', preventedContinuation: false });
  it.each([
    ['no Stop hook yet', [line({ type: 'assistant' })], false],
    ['the Stop hooks were the last thing', [line({ type: 'assistant' }), stop], false],
    ['a keep-going reason came back', [stop, line({ type: 'user', isMeta: true })], true],
    ['Claude answered after the Stop hooks', [stop, line({ type: 'assistant' })], true],
    ['an attachment came back', [stop, line({ type: 'attachment' })], true],
    ['only a half-written line', [stop, '{"type":"assi'], false],
    ['only system lines', [stop, line({ type: 'system', subtype: 'turn_duration' })], false],
    ['an earlier Stop, more work, then a final Stop', [stop, line({ type: 'assistant' }), stop], false],
  ])('%s', (_name, lines, want) => { expect(continuedAfterStop(lines.join('\n') + '\n')).toBe(want); });
});

describe('readTail', () => {
  it('returns whole lines from the end, or "" when the file is missing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ccp-tail-'));
    try {
      const f = join(dir, 't.jsonl');
      writeFileSync(f, 'aaaa\nbbbb\ncccc\n');
      expect(readTail(f)).toBe('aaaa\nbbbb\ncccc\n');
      expect(readTail(f, 7)).toBe('cccc\n');
      expect(readTail(join(dir, 'missing.jsonl'))).toBe('');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
