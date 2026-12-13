import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import './guest.css';
import { CodeEditor } from './editor';

/**
 * The guest page of a shared project, served by the guest listener at /g/<share>/. It is its own small build: none
 * of the owner's app, keys or API are in it, and it only talks to /g/<share>/api and /g/<share>/ws.
 * Everything from the server (file names, file contents, terminal output) is shown as text, never as HTML.
 */

type Mode = 'read-only' | 'edit' | 'edit+run';
interface Me { guest: string; projectName: string; mode: Mode; expiresAt: number; terminal: boolean }
interface Entry { path: string; type: 'dir' | 'file' | 'link'; size: number }
interface FileData { path: string; binary: boolean; size: number; content?: string }
type ServerMsg =
  | { t: 'hello'; mode: Mode; expiresAt: number; terminal: boolean }
  | { t: 'mode'; mode: Mode; terminal: boolean }
  | { t: 'notice'; text: string }
  | { t: 'ended'; reason: string }
  | { t: 'term.data'; data: string }
  | { t: 'term.exit'; code: number | null; reason?: string };
type ClientMsg = { t: 'term.open' | 'term.resize'; cols: number; rows: number } | { t: 'term.input'; data: string } | { t: 'term.close' };

const shareId = location.pathname.split('/')[2] ?? '';
const base = `/g/${shareId}`;
const KEY = `ccg.invite.${shareId}`;
const RANK: Record<Mode, number> = { 'read-only': 0, edit: 1, 'edit+run': 2 };
const ROLE: Record<Mode, string> = { 'read-only': 'can look', edit: 'can edit', 'edit+run': 'can edit and run' };
const root = document.getElementById('app')!;

// ---------------------------------------------------------------- tiny DOM helpers (text only, never HTML)
type Kid = Node | string | null | undefined | false;
function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string | boolean> = {}, ...kids: Kid[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false) continue;
    if (k === 'class') e.className = String(v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids) if (k !== null && k !== undefined && k !== false) e.append(k);
  return e;
}
const show = (...kids: Kid[]) => root.replaceChildren(...kids.filter((k): k is Node | string => k !== null && k !== undefined && k !== false));
const button = (text: string, onClick: () => void, cls = '', label?: string) => {
  const b = el('button', { type: 'button', class: cls, ...(label ? { 'aria-label': label, title: label } : {}) }, text);
  b.addEventListener('click', onClick);
  return b;
};
function message(title: string, text: string) {
  show(el('div', { class: 'card center' }, el('h1', {}, title), el('p', { class: 'dim' }, text)));
}

// ---------------------------------------------------------------- API
interface Reply<T> { status: number; data: Partial<T> & { error?: string } }
async function call<T>(method: string, path: string, body?: unknown): Promise<Reply<T>> {
  let res: Response;
  try {
    res = await fetch(`${base}/api/${path}`, {
      method, credentials: 'same-origin', cache: 'no-store',
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    const data: Partial<T> & { error?: string } = {};
    data.error = 'Could not reach the shared project. Check your connection.';
    return { status: 0, data };
  }
  let data: Partial<T> & { error?: string } = {};
  try { data = (await res.json()) as Partial<T> & { error?: string }; } catch { /* no body */ }
  return { status: res.status, data };
}

// ---------------------------------------------------------------- joining
/**
 * The invite token is in the #fragment, which browsers never send to a server. Take it out of the address bar (and
 * history) at once; keep it in this tab only until the join is done.
 */
function takeToken(): string {
  const fromHash = location.hash.slice(1);
  if (fromHash) {
    try { sessionStorage.setItem(KEY, fromHash); } catch { /* storage off */ }
    history.replaceState(null, '', location.pathname);
    return fromHash;
  }
  try { return sessionStorage.getItem(KEY) ?? ''; } catch { return ''; }
}
const forgetToken = () => { try { sessionStorage.removeItem(KEY); } catch { /* */ } };

function showJoin(token: string) {
  const input = el('input', { class: 'code', autocomplete: 'one-time-code', autocapitalize: 'characters', spellcheck: 'false', maxlength: '20', placeholder: 'ABCD-EFGH', 'aria-label': 'One-time code', required: true });
  const err = el('p', { class: 'error', role: 'alert' });
  const go = el('button', { type: 'submit', class: 'primary' }, 'Join');
  const form = el('form', { class: 'card center' },
    el('h1', {}, 'Join a shared project'),
    el('p', { class: 'dim' }, 'Type the one-time code the owner sent you in a separate message.'),
    input, go, err,
    el('p', { class: 'dim small' }, 'You will work in a copy of the project. The owner sees what you open, save and run, and reviews your changes before using them.'));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    void (async () => {
      go.disabled = true; err.textContent = '';
      const r = await call<{ joinId: string }>('POST', 'join', { token, code: input.value });
      go.disabled = false;
      if (r.status === 202 && r.data.joinId) { waitForOwner(r.data.joinId); return; }
      if (r.status === 410) forgetToken();
      err.textContent = r.data.error ?? 'Could not join.';
    })();
  });
  show(form);
  input.focus();
}

function waitForOwner(joinId: string) {
  show(el('div', { class: 'card center' },
    el('h1', {}, 'Waiting for the owner'),
    el('div', { class: 'dots', 'aria-hidden': 'true' }, el('span'), el('span'), el('span')),
    el('p', { class: 'dim' }, 'The owner was asked to let you in. This page goes on by itself.')));
  const tick = async () => {
    const r = await call<{ status: string }>('GET', `join/${encodeURIComponent(joinId)}`);
    if (r.data.status === 'approved') { forgetToken(); void start(); return; }
    if (r.data.status === 'denied') { forgetToken(); message('Not let in', 'The owner did not let you in, or did not answer in time. Ask them for a new invite.'); return; }
    if (r.status === 404) { message('This share has ended', 'Ask the owner for a new invite if you still need it.'); return; }
    window.setTimeout(() => void tick(), 1500);
  };
  void tick();
}

async function start() {
  const r = await call<Me>('GET', 'me');
  const d = r.data;
  if (r.status === 200 && d.mode && d.projectName !== undefined && d.expiresAt !== undefined) {
    new GuestApp({ guest: d.guest ?? '', projectName: d.projectName, mode: d.mode, expiresAt: d.expiresAt, terminal: !!d.terminal });
    return;
  }
  if (r.status === 401) {
    const token = takeToken();
    if (token) showJoin(token);
    else message('Open your invite link', 'Open the invite link the owner sent you: the whole link, including the part after #.');
    return;
  }
  message('This share is not available', d.error ?? 'It has ended or does not exist.');
}

// ---------------------------------------------------------------- the shared project
const fmtSize = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
const timeLeft = (t: number) => {
  const m = Math.max(0, Math.ceil((t - Date.now()) / 60_000));
  return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min left` : `${m} min left`;
};

class GuestApp {
  private me: Me;
  private entries: Entry[] = [];
  private collapsed = new Set<string>();
  private file: { path: string; saved: string } | null = null;
  private ws: WebSocket | null = null;
  private wsTries = 0;
  private ended = false;
  private term: Terminal | null = null;
  private fit: FitAddon | null = null;
  private termOpen = false;
  private timers: number[] = [];
  private resizeObs: ResizeObserver | null = null;

  // elements
  private roleChip = el('span', { class: 'chip' });
  private left = el('span', { class: 'dim small' });
  private notice = el('div', { class: 'notice', role: 'status', hidden: true });
  private list = el('ul', { class: 'tree', 'aria-label': 'Files' });
  private newRow = el('form', { class: 'newfile', hidden: true });
  private newInput = el('input', { placeholder: 'folder/name.ext', 'aria-label': 'New file path', spellcheck: 'false', autocapitalize: 'off', maxlength: '300' });
  private newBtn = button('New file', () => this.toggleNew(), 'small', 'Create a new file');
  private pathLabel = el('span', { class: 'path mono' }, 'No file open');
  private dirtyDot = el('span', { class: 'dirty', title: 'Unsaved changes', hidden: true }, '●');
  private saveBtn = button('Save', () => void this.save(), 'primary small', 'Save (Ctrl+S)');
  private delBtn = button('Delete', () => void this.remove(), 'danger small', 'Delete this file');
  private ed = new CodeEditor({ change: () => this.updateDirty(), save: () => void this.save() });
  private editorBody = el('div', { class: 'editor-body' }, this.ed.dom);
  private placeholder = el('div', { class: 'placeholder dim' }, 'Pick a file on the left.');
  private status = el('div', { class: 'status small', role: 'status' });
  private termPanel = el('section', { class: 'panel term', hidden: true });
  private termBox = el('div', { class: 'term-box' });
  private termBtn = button('Open terminal', () => this.toggleTerm(), 'small');

  constructor(me: Me) {
    this.me = me;
    this.build();
    this.applyMode();
    void this.loadTree();
    this.connect();
    this.timers.push(window.setInterval(() => this.tickClock(), 20_000));
    this.tickClock();
    window.addEventListener('beforeunload', (e) => { if (this.isDirty() && !this.ended) e.preventDefault(); });
  }

  private may(need: Mode) { return RANK[this.me.mode] >= RANK[need]; }

  private build() {
    const leave = button('Leave', () => void this.leave(), 'small', 'Leave the shared project');
    const refresh = button('Refresh', () => void this.loadTree(), 'small', 'Reload the file list');
    this.newRow.append(this.newInput, el('button', { type: 'submit', class: 'small primary' }, 'Create'));
    this.newRow.addEventListener('submit', (e) => { e.preventDefault(); void this.create(); });

    this.editorBody.hidden = true;

    this.termPanel.append(el('div', { class: 'bar' }, el('b', {}, 'Terminal'), el('span', { class: 'dim small grow' }, 'runs in a sandbox, no internet'), this.termBtn), this.termBox);

    show(
      el('header', { class: 'top' },
        el('div', { class: 'grow' }, el('h1', {}, this.me.projectName), el('div', { class: 'row' }, this.roleChip, this.left)),
        leave),
      this.notice,
      el('main', { class: 'layout' },
        el('aside', { class: 'panel files' },
          el('div', { class: 'bar' }, el('b', { class: 'grow' }, 'Files'), refresh, this.newBtn),
          this.newRow, this.list),
        el('section', { class: 'panel editor' },
          el('div', { class: 'bar' }, this.pathLabel, this.dirtyDot, el('span', { class: 'grow' }), this.delBtn, this.saveBtn),
          this.placeholder, this.editorBody, this.status),
        this.termPanel),
      el('footer', { class: 'dim small' }, 'You are working in a copy. The owner sees what you open, save and run, and reviews your changes before using them. Downloading the project is not offered.'),
    );
  }

  private applyMode() {
    const canEdit = this.may('edit');
    this.roleChip.textContent = `${this.me.mode} · ${ROLE[this.me.mode]}`;
    this.roleChip.className = `chip ${canEdit ? 'on' : ''}`;
    this.ed.setReadOnly(!canEdit);
    this.saveBtn.hidden = !canEdit;
    this.delBtn.hidden = !canEdit || !this.file;
    this.newBtn.hidden = !canEdit;
    if (!canEdit) this.newRow.hidden = true;
    const term = this.me.mode === 'edit+run' && this.me.terminal;
    this.termPanel.hidden = !term;
    if (!term && this.termOpen) this.closeTermView('Your role has no terminal now.');
  }

  private tickClock() {
    this.left.textContent = timeLeft(this.me.expiresAt);
    if (Date.now() > this.me.expiresAt + 5_000) this.end('The time for this share is up.');
  }

  private say(text: string) {
    this.notice.textContent = text;
    this.notice.hidden = false;
    this.timers.push(window.setTimeout(() => { if (this.notice.textContent === text) this.notice.hidden = true; }, 12_000));
  }
  private setStatus(text: string, bad = false) { this.status.textContent = text; this.status.className = `status small${bad ? ' error' : ''}`; }

  // ---------- files
  private async loadTree() {
    const r = await call<{ entries: Entry[]; truncated: boolean }>('GET', 'tree');
    if (r.status !== 200 || !Array.isArray(r.data.entries)) { if (r.status === 401 || r.status === 404) this.end('The share has ended.'); else this.setStatus(r.data.error ?? 'Could not load the files.', true); return; }
    const first = !this.entries.length;
    this.entries = r.data.entries;
    if (first && this.entries.length > 80) for (const e of this.entries) if (e.type === 'dir') this.collapsed.add(e.path);
    this.renderTree(!!r.data.truncated);
  }

  private renderTree(truncated: boolean) {
    const items: HTMLLIElement[] = [];
    for (const e of this.entries) {
      const parts = e.path.split('/');
      let hidden = false;
      for (let i = 1; i < parts.length && !hidden; i++) hidden = this.collapsed.has(parts.slice(0, i).join('/'));
      if (hidden) continue;
      const name = parts[parts.length - 1] ?? e.path;
      const li = el('li');
      li.style.paddingLeft = `${(parts.length - 1) * 14 + 6}px`;
      if (e.type === 'dir') {
        const open = !this.collapsed.has(e.path);
        li.append(button(`${open ? '▾' : '▸'} ${name}`, () => { if (open) this.collapsed.add(e.path); else this.collapsed.delete(e.path); this.renderTree(truncated); }, 'item dir'));
      } else if (e.type === 'link') {
        li.append(el('span', { class: 'item link dim', title: 'Links are not followed' }, `${name} (link)`));
      } else {
        const b = button(name, () => void this.openFile(e.path), `item file${this.file?.path === e.path ? ' current' : ''}`);
        b.title = `${e.path} · ${fmtSize(e.size)}`;
        li.append(b);
      }
      items.push(li);
    }
    if (!items.length) items.push(el('li', { class: 'dim small pad' }, 'No files.'));
    if (truncated) items.push(el('li', { class: 'dim small pad' }, 'Only the first 5000 entries are listed.'));
    this.list.replaceChildren(...items);
  }

  private isDirty() { return !!this.file && this.ed.text !== this.file.saved; }
  private updateDirty() { this.dirtyDot.hidden = !this.isDirty(); }

  private async openFile(path: string) {
    if (this.isDirty() && !window.confirm('Discard your unsaved changes?')) return;
    this.setStatus('Opening…');
    const r = await call<FileData>('GET', `file?path=${encodeURIComponent(path)}`);
    if (r.status !== 200) { this.setStatus(r.data.error ?? `Could not open ${path}.`, true); return; }
    this.pathLabel.textContent = path;
    if (r.data.binary || typeof r.data.content !== 'string') {
      this.file = null;
      this.editorBody.hidden = true;
      this.placeholder.hidden = false;
      this.placeholder.textContent = `${path} is not a text file (${fmtSize(r.data.size ?? 0)}), so it can't be shown here.`;
      this.setStatus('');
    } else {
      this.file = { path, saved: r.data.content };
      this.ed.load(r.data.content, path);
      this.placeholder.hidden = true;
      this.editorBody.hidden = false;
      this.setStatus(this.may('edit') ? '' : 'You can look at files in this share, not change them.');
    }
    this.updateDirty();
    this.applyMode();
    this.renderTree(false);
  }

  private async save() {
    if (!this.file || !this.may('edit')) return;
    const content = this.ed.text;
    this.setStatus('Saving…');
    const r = await call<{ ok: boolean }>('PUT', 'file', { path: this.file.path, content });
    if (r.status === 200) { this.file.saved = content; this.updateDirty(); this.setStatus('Saved in the copy.'); void this.loadTree(); }
    else this.setStatus(r.data.error ?? `Could not save (${r.status}).`, true);
  }

  private async remove() {
    if (!this.file || !this.may('edit')) return;
    const path = this.file.path;
    if (!window.confirm(`Delete ${path} from the copy?`)) return;
    const r = await call<{ ok: boolean }>('DELETE', `file?path=${encodeURIComponent(path)}`);
    if (r.status !== 200) { this.setStatus(r.data.error ?? 'Could not delete.', true); return; }
    this.file = null;
    this.ed.load('', '');
    this.editorBody.hidden = true;
    this.placeholder.hidden = false;
    this.placeholder.textContent = `Deleted ${path}.`;
    this.pathLabel.textContent = 'No file open';
    this.updateDirty();
    this.applyMode();
    void this.loadTree();
  }

  private toggleNew() {
    this.newRow.hidden = !this.newRow.hidden;
    if (!this.newRow.hidden) this.newInput.focus();
  }
  private async create() {
    const path = this.newInput.value.trim().replace(/^\/+/, '');
    if (!path) return;
    const r = await call<{ ok: boolean }>('PUT', 'file', { path, content: '', create: true });
    if (r.status !== 200) { this.setStatus(r.data.error ?? 'Could not create the file.', true); return; }
    this.newInput.value = '';
    this.newRow.hidden = true;
    await this.loadTree();
    await this.openFile(path);
  }

  // ---------- live channel: role changes, notices, the end, terminal
  private connect() {
    if (this.ended) return;
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${base}/ws`);
    this.ws = ws;
    ws.onopen = () => { this.wsTries = 0; };
    ws.onmessage = (ev) => {
      let m: ServerMsg;
      try { m = JSON.parse(String(ev.data)) as ServerMsg; } catch { return; }
      this.onMsg(m);
    };
    ws.onclose = (ev) => {
      if (this.ws !== ws || this.ended) return;
      this.ws = null;
      if (ev.code === 4001) { this.end('The owner ended the share.'); return; }
      if (this.termOpen) this.closeTermView('Connection lost.');
      // gone for good (revoked, expired) or just a hiccup?
      void call<Me>('GET', 'me').then((r) => {
        if (r.status === 401 || r.status === 404) { this.end('The share has ended.'); return; }
        const wait = Math.min(15_000, 1000 * 2 ** this.wsTries++);
        this.timers.push(window.setTimeout(() => this.connect(), wait));
      });
    };
  }
  private send(m: ClientMsg) { if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m)); }

  private onMsg(m: ServerMsg) {
    switch (m.t) {
      case 'hello': this.me = { ...this.me, mode: m.mode, expiresAt: m.expiresAt, terminal: m.terminal }; this.applyMode(); this.tickClock(); break;
      case 'mode':
        if (m.mode !== this.me.mode) this.say(`The owner changed your role to ${m.mode} (${ROLE[m.mode]}).`);
        this.me = { ...this.me, mode: m.mode, terminal: m.terminal };
        this.applyMode();
        break;
      case 'notice': this.say(m.text); break;
      case 'ended': this.end(m.reason ? `The share has ended (${m.reason}).` : 'The share has ended.'); break;
      case 'term.data': this.ensureTerm().write(m.data); break;
      case 'term.exit': this.closeTermView(m.reason ? `Terminal closed: ${m.reason}.` : 'Terminal closed.'); break;
    }
  }

  // ---------- terminal (in a container on the owner's PC)
  private ensureTerm(): Terminal {
    if (this.term) return this.term;
    const term = new Terminal({
      fontSize: 13, scrollback: 3000, cursorBlink: true, fontFamily: 'ui-monospace, Menlo, Consolas, monospace',
      theme: { background: '#0c0d14', foreground: '#e9e9f2', cursor: '#8b7cff', selectionBackground: '#8b7cff55' },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(this.termBox);
    term.onData((d) => this.send({ t: 'term.input', data: d }));
    this.resizeObs = new ResizeObserver(() => this.refit());
    this.resizeObs.observe(this.termBox);
    this.term = term; this.fit = fit;
    this.termPanel.classList.add('open');
    return term;
  }
  private refit() {
    if (!this.term || !this.fit || this.termPanel.hidden) return;
    try { this.fit.fit(); } catch { return; }
    if (this.termOpen) this.send({ t: 'term.resize', cols: this.term.cols, rows: this.term.rows });
  }
  private toggleTerm() {
    if (this.termOpen) { this.send({ t: 'term.close' }); this.closeTermView('Terminal closed.'); return; }
    const term = this.ensureTerm();
    try { this.fit?.fit(); } catch { /* not visible yet */ }
    term.focus();
    this.termOpen = true;
    this.termBtn.textContent = 'Close terminal';
    this.send({ t: 'term.open', cols: term.cols, rows: term.rows });
  }
  private closeTermView(why: string) {
    if (!this.termOpen) return;
    this.termOpen = false;
    this.termBtn.textContent = 'Open terminal';
    this.term?.write(`\r\n\x1b[2m[${why}]\x1b[0m\r\n`);
    void this.loadTree(); // commands may have changed files
  }

  // ---------- leaving and the end
  private async leave() {
    if (!window.confirm(this.isDirty() ? 'Leave? Your unsaved changes are lost; saved changes stay in the copy for the owner.' : 'Leave the shared project? You will need a new invite to come back.')) return;
    await call('POST', 'leave');
    this.end('You left the shared project.');
  }
  private end(text: string) {
    if (this.ended) return;
    this.ended = true;
    for (const t of this.timers) { window.clearTimeout(t); window.clearInterval(t); }
    this.resizeObs?.disconnect();
    try { this.ws?.close(); } catch { /* */ }
    this.term?.dispose();
    this.term = null;
    this.ed.destroy();
    forgetToken();
    message('The share has ended', `${text} Thanks for helping! Saved changes stay with the owner, who reviews them.`);
  }
}

// Pasting the full invite link into a tab that shows this page only changes the #part, which does not reload it.
window.addEventListener('hashchange', () => { if (location.hash.length > 1 && !document.querySelector('.layout')) void start(); });
void start();
