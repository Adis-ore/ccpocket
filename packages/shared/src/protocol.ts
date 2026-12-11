import { z } from 'zod';

// ---- relay envelope (the only thing the relay sees) ----
export const EnvelopeKind = z.enum(['msg', 'risky']);
export const Envelope = z.object({
  to: z.string().min(1).max(64),
  from: z.string().min(1).max(64),
  kind: EnvelopeKind,
  nonce: z.string().max(64),
  ciphertext: z.string().max(400_000),
});
export type Envelope = z.infer<typeof Envelope>;
export const MAX_ENVELOPE_BYTES = 512 * 1024;

// ---- relay control frames (not encrypted, metadata only) ----
export const RelayFrame = z.discriminatedUnion('t', [
  z.object({ t: z.literal('env'), env: Envelope }),
  z.object({ t: z.literal('presence'), id: z.string(), online: z.boolean() }),
  z.object({ t: z.literal('hello'), id: z.string(), peers: z.array(z.string()) }),
  z.object({ t: z.literal('error'), code: z.string(), message: z.string() }),
  z.object({ t: z.literal('revoked') }),
  z.object({ t: z.literal('ping') }),
  // server -> agent: a phone wants to pair
  z.object({
    t: z.literal('pair.request'),
    pairingId: z.string(),
    phoneId: z.string(),
    phoneName: z.string(),
    phonePublicKey: z.string(),
    code: z.string(),
  }),
  // agent -> server: answer
  z.object({ t: z.literal('pair.decision'), pairingId: z.string(), approve: z.boolean() }),
  // server -> agent: a phone was revoked
  z.object({ t: z.literal('phone.revoked'), phoneId: z.string() }),
  // agent -> server: ask for a web push
  z.object({
    t: z.literal('notify'),
    title: z.string().max(200),
    body: z.string().max(400),
    projectId: z.string().max(200).optional(),
    phoneId: z.string().optional(),
  }),
]);
export type RelayFrame = z.infer<typeof RelayFrame>;

// ---- projects ----
export const ProjectStatus = z.enum(['idle', 'working', 'needs-you', 'finished', 'offline']);
export type ProjectStatus = z.infer<typeof ProjectStatus>;

export const ProjectInfo = z.object({
  id: z.string(),
  name: z.string(),
  path: z.string(),
  status: ProjectStatus,
  open: z.boolean(), // open in VS Code now
  saved: z.boolean(),
  lastActivity: z.number().nullable(),
  branch: z.string().nullable(),
  changed: z.number().nullable(),
  sharedSession: z.boolean().default(false),
  terminalRunning: z.boolean().default(false),
});
export type ProjectInfo = z.infer<typeof ProjectInfo>;

export const RecentProject = z.object({ path: z.string(), name: z.string(), lastActivity: z.number() });
export type RecentProject = z.infer<typeof RecentProject>;

export const ActivityEvent = z.object({
  projectId: z.string(),
  kind: z.enum(['finished', 'needs-you', 'error']),
  text: z.string(),
  at: z.number(),
});
export type ActivityEvent = z.infer<typeof ActivityEvent>;

export const GitFile = z.object({ path: z.string(), index: z.string(), worktree: z.string() });
export const GitStatus = z.object({
  branch: z.string().nullable(),
  ahead: z.number(),
  behind: z.number(),
  files: z.array(GitFile),
  diffStat: z.string(),
  log: z.array(z.object({ hash: z.string(), subject: z.string(), when: z.string() })),
  branches: z.array(z.string()),
});
export type GitStatus = z.infer<typeof GitStatus>;

// ---- plugins (optional, installed by the user in ~/.ccpocket/plugins/<id>/) ----
const slug = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,40}$/);
export const PluginField = z.object({
  name: slug, label: z.string().max(80), kind: z.enum(['text', 'textarea']).default('text'),
  required: z.boolean().default(false), placeholder: z.string().max(200).optional(),
});
export const PluginAction = z.object({ id: slug, label: z.string().max(60), description: z.string().max(300).optional(), fields: z.array(PluginField).max(10).default([]) });
export const PluginInfo = z.object({ id: slug, name: z.string().max(80), description: z.string().max(300).optional(), actions: z.array(PluginAction).max(20) });
export type PluginInfo = z.infer<typeof PluginInfo>;

// ---- phone -> agent (inside the encrypted payload) ----
const req = { reqId: z.string().max(64) };
const pid = { projectId: z.string().max(200) };
export const PhoneMsg = z.discriminatedUnion('t', [
  z.object({ t: z.literal('projects.list'), ...req }),
  z.object({ t: z.literal('project.add'), ...req, path: z.string().max(4096) }),
  z.object({ t: z.literal('project.remove'), ...req, ...pid }),
  z.object({ t: z.literal('term.open'), ...pid, cols: z.number().int().min(20).max(500), rows: z.number().int().min(5).max(200) }),
  z.object({ t: z.literal('term.input'), ...pid, data: z.string().max(100_000) }),
  z.object({ t: z.literal('term.resize'), ...pid, cols: z.number().int().min(20).max(500), rows: z.number().int().min(5).max(200) }),
  z.object({ t: z.literal('term.close'), ...pid }),
  z.object({ t: z.literal('git.status'), ...req, ...pid }),
  z.object({ t: z.literal('git.commit'), ...req, ...pid, message: z.string().min(1).max(5000), addAll: z.boolean().default(true) }),
  z.object({ t: z.literal('git.push'), ...req, ...pid }),
  z.object({ t: z.literal('git.pull'), ...req, ...pid }),
  z.object({ t: z.literal('git.checkout'), ...req, ...pid, branch: z.string().min(1).max(200) }),
  z.object({ t: z.literal('git.ask'), ...req, ...pid }),
  z.object({ t: z.literal('activity.list'), ...req }),
  z.object({ t: z.literal('settings.set'), genericPush: z.boolean() }),
  z.object({ t: z.literal('plugins.list'), ...req }),
  z.object({ t: z.literal('plugin.run'), ...req, plugin: z.string().max(60), action: z.string().max(60), values: z.record(z.string().max(60), z.string().max(20_000)).default({}) }),
]);
export type PhoneMsg = z.infer<typeof PhoneMsg>;

/** Messages that must arrive as envelope kind "risky" (step-up required by the relay). */
export function isRisky(m: PhoneMsg): boolean {
  if (m.t === 'git.push' || m.t === 'git.pull' || m.t === 'git.ask' || m.t === 'plugin.run') return true; // plugins run code on the PC
  // digits answer numbered prompts, including permission prompts
  if (m.t === 'term.input' && /^[0-9]$/.test(m.data)) return true;
  return false;
}

// ---- agent -> phone ----
export const AgentMsg = z.discriminatedUnion('t', [
  z.object({ t: z.literal('projects'), reqId: z.string().optional(), projects: z.array(ProjectInfo), recent: z.array(RecentProject) }),
  z.object({ t: z.literal('project.update'), project: ProjectInfo }),
  z.object({ t: z.literal('term.replay'), ...pid, data: z.string() }),
  z.object({ t: z.literal('term.data'), ...pid, data: z.string() }),
  z.object({ t: z.literal('term.exit'), ...pid, code: z.number().nullable() }),
  z.object({ t: z.literal('result'), reqId: z.string(), ok: z.boolean(), error: z.string().optional(), git: GitStatus.optional(), text: z.string().optional(), projectId: z.string().optional(), plugins: z.array(PluginInfo).optional() }),
  z.object({ t: z.literal('event'), event: ActivityEvent }),
  z.object({ t: z.literal('activity'), reqId: z.string(), events: z.array(ActivityEvent) }),
  z.object({ t: z.literal('warning'), ...pid, kind: z.literal('session-shared'), on: z.boolean() }),
  z.object({ t: z.literal('hello'), agentName: z.string(), genericPush: z.boolean() }),
]);
export type AgentMsg = z.infer<typeof AgentMsg>;

// ---- pairing QR payload ----
export interface PairLink {
  code: string;
  agentPublicKey: string;
}
export function buildPairUrl(site: string, link: PairLink): string {
  return `${site.replace(/\/$/, '')}/pair#${link.code}.${link.agentPublicKey}`;
}
export function parsePairHash(hash: string): PairLink | null {
  const m = /^#?([A-Za-z0-9]{6,16})\.([A-Za-z0-9_-]{40,50})$/.exec(hash);
  return m ? { code: m[1]!, agentPublicKey: m[2]! } : null;
}

export function projectIdFor(path: string): string {
  // stable, url-safe id from the path
  let h = 5381;
  for (let i = 0; i < path.length; i++) h = ((h * 33) ^ path.charCodeAt(i)) >>> 0;
  return h.toString(36) + path.length.toString(36);
}
