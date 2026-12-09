# Deploying the relay

ccpocket costs nothing to run. The relay is a small Node server; the default is to run it **on your own PC** and publish it to your phone with **Tailscale Serve** (free Personal plan, HTTPS on a `*.ts.net` name, no domain, no open ports).

## A. Free default: local relay + Tailscale Serve

You need: Tailscale on the PC **and on the phone**, both logged into the same tailnet. Serve publishes only to *your* tailnet (it is not Funnel, so the relay is not on the public internet).

1. PC: install Tailscale and log in (`sudo tailscale up`). Arch/CachyOS: `sudo pacman -S tailscale && sudo systemctl enable --now tailscaled`.
2. Admin console → DNS (https://login.tailscale.com/admin/dns): turn on **MagicDNS** and **HTTPS Certificates** (both free).
3. Optional, so Serve needs no sudo: `sudo tailscale set --operator=$USER`.
4. Phone: install the Tailscale app and sign in to the same account.
5. PC: `ccpocket init --local-relay` (this is also what plain `ccpocket init` does).

What `init --local-relay` does:
- reads your machine's HTTPS name from `tailscale status` (for the author's PC: `https://adis.tail64a645.ts.net`),
- writes `~/.ccpocket/relay.env` (port 3000, `HOST=127.0.0.1`, `ORIGIN`, `RP_ID`, a random `SESSION_SECRET`; mode 600),
- installs and starts the `ccpocket-relay` user service, then runs `tailscale serve --bg 3000`,
- installs the agent service, hooks and VS Code extension and shows the QR code.

`ccpocket doctor` checks every step above and prints the fix for anything missing. Both services start at boot; the PC must stay awake (doctor warns about suspend).

Other flags: `--port 3000`, `--origin https://your.own.name` (you provide the HTTPS front yourself).

### Development
`packages/server/.env` (gitignored) already holds the author's values. Run `npm run build`, then `node --env-file=packages/server/.env packages/server/dist/main.js` and `tailscale serve --bg 3000`.

## B. Optional, later: a small VPS (may cost money)

Only if you want the relay reachable without Tailscale on the phone. Not needed for anything else.

1. A VPS with Docker and a domain pointing at it.
2. `cp deploy/.env.example .env`, fill in `DOMAIN` and `SESSION_SECRET` (`openssl rand -hex 32`), optionally `npm run gen:vapid`.
3. `docker compose up -d` — Caddy gets the HTTPS certificate automatically.
4. On your PC: `ccpocket init --relay https://your.domain`.

Back up the `relay-data` volume (it holds the SQLite database: accounts, paired phones).
