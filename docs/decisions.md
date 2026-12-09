# Decisions

- Working dir is ~/projects/ccpocket as the spec says.
- npm 12 blocks dependency install scripts by default; approved only `@homebridge/node-pty-prebuilt-multiarch`, `better-sqlite3`, `esbuild` (needed). Denied `@vscode/vsce-sign`.
- `claude` was not on PATH on the build machine; all tests use tools/fake-claude.js. `ccpocket doctor` reports it.
- Added dev deps not in the spec: `@types/react`, `@types/react-dom`, `@types/web-push` (type definitions only).
- TypeScript 7 lacks the compiler API that tsup's dts plugin needs; shared ships no .d.ts. Consumers bundle/alias shared from source.
- Hooks format verified against code.claude.com/docs/en/hooks: `hooks.<Event>: [{ matcher?, hooks: [{ type: "command", command, timeout }] }]`; Stop has no matcher; stdin JSON always has `cwd`, `session_id`, `hook_event_name`. The Notification `message` field was not confirmed in the docs excerpt, so it is read defensively (optional). Settings edits are hot-reloaded by Claude Code.
- Local API (hooks, VS Code ext, CLI) is one HTTP+WS server on 127.0.0.1 with a random port; the token is in local.json (mode 600). Requests with an Origin header or wrong Host are refused (DNS rebinding).
- Pairing prompt is handled by the CLI via long-poll against the running service, so the service keeps the only relay connection.
- Message counters start at Date.now() on each process start so they keep growing across restarts; the agent persists the phone's last counter (replay protection survives restarts).
- Phone `project.add` only accepts recent/open projects, not arbitrary paths.
- `git pull` uses `--ff-only` so it can never open an editor or create merge commits on the PC.
- tweetnacl-util is CommonJS and its named exports fail under native ESM, so shared uses btoa/atob/TextEncoder instead (the dependency stays installed but unused; remove before publishing).

## Cost rule (added by the user, 2026-12-09): everything must run free
- Default deployment = local relay: the relay runs on the user's PC next to the agent, listening on 127.0.0.1, published to the phone with **Tailscale Serve** (free Personal plan, HTTPS on a *.ts.net name, no domain). `ccpocket init --local-relay` is the default path.
- Config gets `publicUrl` (what the phone opens, e.g. https://pc.tail1234.ts.net) separate from `relayUrl` (what the agent connects to, http://127.0.0.1:8787). The QR code uses `publicUrl`. Server ORIGIN/RP_ID are derived from the ts.net name.
- `ccpocket doctor` checks: tailscale installed, logged in, HTTPS certificates enabled for the tailnet, serve configured.
- VPS, Docker, Caddy and cloudflared are optional/later paths only; no dependency may need a paid plan or credit card.
- Web push uses VAPID keys generated locally (no paid push service).
- Known values for local-relay mode (given by the user): machine name `adis`, tailnet HTTPS address https://adis.tail64a645.ts.net (ORIGIN, RP_ID = adis.tail64a645.ts.net). Relay listens on 127.0.0.1:3000 and is published with `tailscale serve --bg 3000`. Tailscale 1.104.7 is running on the PC. All values stay configurable (env / `init --local-relay`). The dev `.env` (gitignored) carries them; `.env.example` stays generic.
- Service worker is registered with plain navigator.serviceWorker.register: workbox-window's register() never fired in testing. workbox-window stays installed but unused (remove before publishing).
- Service units capture PATH at install time (systemd user services do not inherit the login shell PATH, so `claude`/`git`/`code` would not be found).
- `init` runs the free local-relay path unless `--relay <url>` is given. The relay service is installed as a systemd user unit on Linux; on Windows/macOS it is currently started as a detached process (todo).
- Tailscale Serve (tailnet-only) is used, never Funnel; the phone therefore needs the free Tailscale app.
- Docker/Caddy files exist but are optional and were not built in this environment.
