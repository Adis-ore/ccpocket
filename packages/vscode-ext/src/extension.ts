import * as vscode from 'vscode';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';

// Reports the folders open in this VS Code window to the local ccpocket agent (127.0.0.1 only).
let ws: WebSocket | null = null;
let timer: NodeJS.Timeout | null = null;
let status: vscode.StatusBarItem;
const windowId = randomUUID();
let stopped = false;

function localInfo(): { port: number; token: string } | null {
  try {
    const home = process.env.CCPOCKET_HOME ?? join(homedir(), '.ccpocket');
    const j = JSON.parse(readFileSync(join(home, 'local.json'), 'utf8')) as { port: number; token: string };
    return typeof j.port === 'number' && typeof j.token === 'string' ? j : null;
  } catch { return null; }
}

function snapshot() {
  const folders = (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === 'file').map((f) => f.uri.fsPath);
  return { t: 'window', id: windowId, folders, focused: vscode.window.state.focused };
}
function push() { if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(snapshot())); }

function connect() {
  if (stopped) return;
  const info = localInfo();
  if (!info) { status.text = '$(circle-slash) ccpocket'; status.tooltip = 'ccpocket agent is not running'; schedule(); return; }
  const sock = new WebSocket(`ws://127.0.0.1:${info.port}/ext`, { headers: { 'x-ccpocket-token': info.token } });
  ws = sock;
  sock.on('open', () => { status.text = '$(broadcast) ccpocket'; status.tooltip = 'Connected to the ccpocket agent'; push(); });
  sock.on('close', () => { if (ws === sock) { ws = null; status.text = '$(circle-slash) ccpocket'; schedule(); } });
  sock.on('error', () => undefined);
}
function schedule() { if (timer || stopped) return; timer = setTimeout(() => { timer = null; connect(); }, 3000); }

export function activate(ctx: vscode.ExtensionContext) {
  status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 0);
  status.text = '$(circle-slash) ccpocket';
  status.show();
  ctx.subscriptions.push(
    status,
    vscode.workspace.onDidChangeWorkspaceFolders(push),
    vscode.window.onDidChangeWindowState(push),
    { dispose: () => deactivate() },
  );
  connect();
}

export function deactivate() {
  stopped = true;
  if (timer) clearTimeout(timer);
  try { if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'window.close', id: windowId })); ws?.close(); } catch { /* */ }
}
