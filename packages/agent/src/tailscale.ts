import { spawnSync } from 'node:child_process';

export interface TailscaleInfo {
  installed: boolean;
  running: boolean;          // BackendState === "Running"
  dnsName: string | null;    // e.g. adis.tail64a645.ts.net
  httpsEnabled: boolean;     // CertDomains lists this machine => HTTPS certificates are enabled for the tailnet
  backendState?: string;
  error?: string;
}

/** Parse `tailscale status --json`. Pure so it can be tested with fixtures. */
export function parseStatus(json: string): Omit<TailscaleInfo, 'installed'> {
  try {
    const s = JSON.parse(json) as { BackendState?: string; Self?: { DNSName?: string }; CertDomains?: string[] | null };
    const dns = (s.Self?.DNSName ?? '').replace(/\.$/, '') || null;
    return { running: s.BackendState === 'Running', backendState: s.BackendState, dnsName: dns, httpsEnabled: !!dns && !!s.CertDomains?.includes(dns) };
  } catch { return { running: false, dnsName: null, httpsEnabled: false, error: 'could not read tailscale status' }; }
}

export function tailscaleInfo(bin = process.env.CCPOCKET_TAILSCALE_BIN ?? 'tailscale'): TailscaleInfo {
  const r = spawnSync(bin, ['status', '--json'], { encoding: 'utf8', timeout: 10_000 });
  if (r.error) return { installed: false, running: false, dnsName: null, httpsEnabled: false };
  const out = r.stdout?.trim();
  if (!out) return { installed: true, running: false, dnsName: null, httpsEnabled: false, error: r.stderr?.trim() };
  return { installed: true, ...parseStatus(out) };
}

export const FIX = {
  install: 'Install Tailscale (free): https://tailscale.com/download  (Arch/CachyOS: sudo pacman -S tailscale && sudo systemctl enable --now tailscaled)',
  login: 'Log in: sudo tailscale up   (your own PC, once)',
  https: 'Enable HTTPS certificates for your tailnet (free): open https://login.tailscale.com/admin/dns , turn on "MagicDNS" and then "HTTPS Certificates".',
  operator: 'Let your user manage Tailscale Serve without sudo: sudo tailscale set --operator=$USER',
};

/** Publish 127.0.0.1:<port> to the tailnet over HTTPS (tailnet only; this is NOT Funnel/public internet). */
export function tailscaleServe(port: number, bin = process.env.CCPOCKET_TAILSCALE_BIN ?? 'tailscale'): { ok: boolean; note: string } {
  const r = spawnSync(bin, ['serve', '--bg', String(port)], { encoding: 'utf8', timeout: 30_000 });
  return { ok: r.status === 0, note: (r.stderr || r.stdout || '').trim() };
}
export function tailscaleServeStatus(bin = process.env.CCPOCKET_TAILSCALE_BIN ?? 'tailscale'): string {
  return spawnSync(bin, ['serve', 'status'], { encoding: 'utf8', timeout: 10_000 }).stdout ?? '';
}

// ---- Funnel: only for guest sharing, only on GUEST_FUNNEL_PORT, only while a share is active ----
/** Funnel can use 443, 8443 or 10000. The owner's private app uses 443 (Serve, tailnet only); guests get 8443. */
export const GUEST_FUNNEL_PORT = 8443;
const tsBin = () => process.env.CCPOCKET_TAILSCALE_BIN ?? 'tailscale';

/** Ports that Funnel currently makes public, from `tailscale serve status --json` (AllowFunnel: {"host:port": true}). */
export function parsePublicPorts(json: string): number[] {
  try {
    const s = JSON.parse(json || '{}') as { AllowFunnel?: Record<string, boolean> | null };
    return Object.entries(s.AllowFunnel ?? {}).filter(([, on]) => on).map(([k]) => Number(k.slice(k.lastIndexOf(':') + 1))).filter((n) => Number.isInteger(n));
  } catch { return []; }
}
export function publicPorts(bin = tsBin()): { ports: number[]; error?: string } {
  const r = spawnSync(bin, ['serve', 'status', '--json'], { encoding: 'utf8', timeout: 15_000 });
  if (r.error) return { ports: [], error: 'Tailscale is not installed' };
  if (r.status !== 0) return { ports: [], error: (r.stderr || r.stdout || 'tailscale serve status failed').trim() };
  return { ports: parsePublicPorts(r.stdout) };
}
export function funnelOn(localPort: number, bin = tsBin()): { ok: boolean; note: string } {
  const r = spawnSync(bin, ['funnel', '--bg', `--https=${GUEST_FUNNEL_PORT}`, `http://127.0.0.1:${localPort}`], { encoding: 'utf8', timeout: 30_000 });
  return { ok: r.status === 0, note: (r.stderr || r.stdout || r.error?.message || '').trim() };
}
export function funnelOff(bin = tsBin()): { ok: boolean; note: string } {
  const r = spawnSync(bin, ['funnel', `--https=${GUEST_FUNNEL_PORT}`, 'off'], { encoding: 'utf8', timeout: 30_000 });
  return { ok: r.status === 0, note: (r.stderr || r.stdout || r.error?.message || '').trim() };
}
export const FUNNEL_HELP = 'Guests reach your PC through Tailscale Funnel (free). Allow it once: in the Tailscale admin console open Access controls and add the "funnel" node attribute for this PC (see docs/guest-sharing.md).';
