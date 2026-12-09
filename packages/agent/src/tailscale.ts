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
