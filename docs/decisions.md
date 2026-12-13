# Decisions

- Working dir is the project folder as the spec says.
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

## Usage limits and auto-continue (2026-12-13)
- Claude Code (2.1.234+) waits out a claude.ai usage limit in an open session and continues by itself (`autoContinueAtUsageLimit`, on by default), except for resets more than 24 hours out (weekly limits), Remote Control sessions, and after 3 continues. ccpocket builds on that instead of replacing it: the `StopFailure` hook (`error: rate_limit`) starts a watch, and the Notification types `quota_auto_resume_fired` / `_stale` / `_disabled` end it.
- The watchdog types `continue` only 10 minutes after the reset, so it never races Claude Code's own continue; with no reset time in the message it assumes the 5-hour session window. At most 3 tries in a row (a new limit within 15 minutes of a try counts as the same episode).
- It types only into sessions that run in ccpocket's own terminal, only if nobody typed since the limit, and only when the terminal has been quiet for 20 seconds. A session that keeps printing gets no keys at all, because Esc (sent first to close a menu the limit may have opened) would interrupt a working Claude.
- `quota_auto_resume_stale` (the PC slept more than 30 minutes past the reset; Claude Code waits for Enter): ccpocket presses Enter only when nobody typed since the limit, because Enter would also send half-typed text.
- Timers are checked against the wall clock every minute, because Node's timers stand still while the PC is suspended.
- The limit state is kept in memory only: if the agent restarts, its terminals end too, so there is nothing left to continue.
- No new project status (an older cached phone app would reject the whole project list over an unknown enum value). The card gets an optional `waiting` field instead; the timeline gets two new event kinds, `limited` and `resumed`, which an old app simply drops.
- A crash of a ccpocket-run Claude (exit code other than 0 and 130, or a signal other than SIGINT, not stopped by ccpocket) sends a notification so the session can be started again from the phone.
- "Claude finished" waits 8 seconds after Stop and reads the end of the session transcript (only inside Claude's own projects folder): if another Stop hook sent Claude back to work, there is no "finished" notification. When unsure it notifies.
- The `/hook` payload schema turns non-string fields into text instead of rejecting the event, because Claude Code may change a field's shape between versions.

## Guest sharing (milestone 10, 2026-12-13)
- The guest gets a snapshot of the last commit (or the folder for non-git projects) in its own one-commit repository; uncommitted work is not shared. Secrets are found by file name and path only; the list is shown before sharing.
- The guest listener is a separate child process (`ccpocket guest-listener`, forked with a clean environment and an IPC channel). It holds no keys or tokens; the agent decides joins and roles and sends them over IPC. If it exits, every share ends (fail closed).
- The guest page is a separate Vite build (`packages/web/dist-guest`, `vite.guest.config.ts`), vanilla TypeScript, no React, all text set with `textContent`. Editor: CodeMirror 6 with languages loaded on demand; its button gradient is overridden (palette rule).
- Invites: a 32-byte token in the `#` part of the link plus an 8-character one-time code, sent separately; one person per invite; 5 wrong codes switch it off; the owner must approve within 5 minutes; approving on the phone needs step-up.
- Funnel serves only the guest port (8443), only while a share is active. ccpocket refuses to share if Funnel already exposes another port, and turns it off when the last share ends, on panic and after a crash (a marker file records that it was on).
- Changes are collected as a binary patch inside a container (or with neutral git settings on the host for file-only shares) from a pristine `base.git` the guest never had. Apply creates `share/<guest>-<date>` from the shared commit with a temporary worktree and no hooks; the current branch is never touched.
- Share end times are checked against the wall clock every 30 s (agent) and 10 s (listener), because Node's timers stand still while the PC sleeps.
- The test image for e2e/share-flow is `alpine/git` (has sh and git); the default sandbox image is built locally on first use from `node:22-alpine` + git + bash.

## Security hardening (milestone 11, 2026-12-13)
- The relay tells the PC about sign-in events with a new metadata-only frame (`security`: login, step-up, unlock-failed with a count, password-locked, password-set). The PC writes them to the audit log and raises alerts. Older agents drop the unknown frame.
- Password lockout: wait 2^n seconds after the n-th wrong password in a row (at most 15 min); after 10, `password_locked` is set (new column, added in place for existing databases) until `ccpocket unlock` (`POST /api/agent/unlock` with the agent token). The passkey keeps working. Passkey checks: 30 per account per 10 minutes on top of the per-address limits.
- `ccpocket rotate` = new key pair and token, and every phone is removed. Handing a new key to phones over the old channel was rejected: if the old key leaked, an attacker who also controls the relay could hand phones a key of their own. A fresh QR code is the only trustworthy path. Rotation goes through the running service (it holds the device record in memory) or, when the service is stopped, through the CLI.
- `TRUST_PROXY` (default `loopback`): client addresses come only from a proxy on this machine (Tailscale Serve), so a client cannot dodge per-address limits with its own `X-Forwarded-For`. docker-compose sets `uniquelocal` for Caddy.
- Relay headers: `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, a `Permissions-Policy` that turns off unused browser features. `Sec-Fetch-Site` other than `same-origin` is refused on WebSockets and state-changing API calls (the agent sends neither header and signs in with its token).
- `ccpocket update`: shows the new commits (source) or the release-notes link (npm), asks, and for npm installs requires an npm provenance attestation and a passing `npm audit signatures` on a script-free download before installing that exact version. Never `@latest` (it could change in between). Source checkouts still update with `git pull --ff-only`; commit signatures are not checked.
- Unreadable `config.json` / `device.json` now stop ccpocket with a message (`UnreadableFile`) instead of silently falling back to defaults; `local.json` (used by hooks) stays lenient so a bad file can never break Claude Code.
- The agent masks its relay token, secret key and local API token in every log line (`redactSecrets`). `ccpocket rotate` updates the device record in place so the masking follows.
- An unexpected stop is detected by `local.json` still being there at start (it is removed on every clean stop); the alert's push waits until the relay connection is up.
- Clock: compared with the relay's `Date` header only when the relay is on another machine (with the default local relay both share one clock). More than 5 minutes off blocks sharing; `doctor` shows it.
- CI: `npm ci --ignore-scripts`, then `npm rebuild` of the three approved packages, `npm audit --omit=dev --audit-level=high`, `npm audit signatures`, read-only token. Dependabot for npm and GitHub Actions.
- The security e2e test expected the projects list after unlocking from a panic; the app correctly returns to the screen it was on (Sharing & security), so the test now checks that screen and then goes back.
