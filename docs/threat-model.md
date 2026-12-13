# Threat model

ccpocket lets a phone type into Claude Code on your PC, and lets a guest work on a copy of a project. This page lists who might attack it, what they could do, and which control stops them. Every control named here exists in the code and has a test; the honest gaps are listed with each attacker.

Background: [security.md](security.md) (encryption, what the relay sees) and [guest-sharing.md](guest-sharing.md) (sharing in detail).

## 1. Someone who steals your phone
**Could try to:** open the app and drive Claude, push code, approve permission prompts, read project names in notifications, guess the unlock password.

**Stopped by:**
- **App lock.** The app locks after inactivity (default 2 minutes) and when it goes to the background, and wipes project data from memory. Unlocking needs the passkey with user verification (fingerprint, face or the phone's screen lock).
- **Password lockout** (only if you set the optional password): after each wrong password the next try must wait longer (2 s, 4 s, 8 s … up to 15 minutes). After 10 wrong passwords in a row, password sign-in is switched off until you run `ccpocket unlock` at the PC. Passkey checks are also limited per address and per account (30 per 10 minutes).
- **Alerts** (push and in the app): 3 failed unlocks in a row, the password being switched off, and a password change.
- **Step-up.** Push, pull, "commit and push", running plugins, answering numbered prompts, letting a guest in, changing a guest's role and Panic all need a fresh passkey check (60 seconds).
- **From the PC:** `ccpocket devices revoke <id>` removes the phone (sessions, passkey, push, key). `ccpocket panic` signs every phone out.

**Gaps:** while the app is unlocked in someone else's hand, they can do what you can until it locks; step-up guards the risky actions. Notification text shows project names unless you turn on *Generic notification text*.

## 2. Someone who steals an invite link
**Could try to:** join a share and read or change the project copy.

**Stopped by:**
- **Two parts, sent apart.** The link holds a 32-byte token in the `#` part (never sent to servers or logs), and a separate one-time code is needed too. Send them in different messages.
- **Owner approval.** Every join asks you on the PC or the phone, with the guest's browser name, and approving needs step-up on the phone. A request not answered within 5 minutes is refused and the invite stops working.
- **One person, few tries.** An invite works once. 5 wrong codes switch it off. Unknown links get a 404, throttled.
- **Short life.** A share lasts at most 8 hours (default 2). The PC and the guest listener both check the end time on the wall clock, so a PC that slept cannot leave a share open past it.

**Gaps:** someone who has both the link and the code and asks at the moment you expect your guest could be let in by mistake. Check the name and browser shown before saying yes.

## 3. A malicious guest
**Could try to:** read files that were not shared, escape the project folder, run code on your PC, steal secrets, plant code you later run, raise their own role, reach another share, or overload the PC.

**Stopped by:**
- **A copy, not your project.** The guest gets a snapshot of your last commit in its own one-commit repository (no history, no remotes). Secret-looking files (`.env*`, keys, credential files, Terraform state …) are left out and listed for you first.
- **Path rules.** Every guest path is relative with no `..`, checked again after following symlinks (realpath). Writes never pass through a symlink (each folder is opened one by one without following links), new files are created with exclusive-create, and nobody may write to `.git/hooks`, `.git/config` or ccpocket's own folder. Guests cannot touch `.git` at all.
- **The sandbox.** The terminal exists only for `edit+run`, only in a Docker/Podman container: your user id (never root), read-only root filesystem, all capabilities dropped, no-new-privileges, only the copy mounted, no host environment, CPU/memory/process/file-size limits and no network by default. Without a container runtime there is no terminal; guest commands never run on the host.
- **The patch is read, never run.** Changes come back as a patch made inside a container from a pristine snapshot the guest never had, so hooks or git config planted in the copy never run. The patch reader refuses `.git` changes, symlinks, submodules, renames and paths outside the project. A risk report flags install scripts, CI files, editor tasks, Claude instructions, `eval`, network and process calls, invisible characters and binaries. Applying always needs you, and goes to a new branch.
- **Roles are enforced by the listener** on every request. A lowered role closes the terminal at once. The session cookie is HttpOnly, SameSite=Strict, limited to that one share's path, and compared in constant time.
- **Separate process.** The guest listener holds no keys or tokens and has no owner endpoints (each returns 404; tested).
- **Limits:** file reads, writes and API calls per minute, an alert on bulk reads, 3 sockets per share, terminal output capped per second, 300 MB of new data, 1 MB per file.
- **Everything is watched.** Saves, deletes, commands and blocked actions reach your app live and the audit log.

**Gaps:** a guest can copy whatever they can read; command logging is best-effort; a container shares the PC's kernel. See [guest-sharing.md](guest-sharing.md#honest-limits).

## 4. A malicious pull request or dependency
**Could try to:** get code into ccpocket itself, or into your project through a guest's changes.

**Stopped by:**
- **For ccpocket:** a pinned lockfile; CI installs with `npm ci --ignore-scripts` and runs only the three approved install scripts (listed in `package.json` `allowScripts`); `npm audit` and `npm audit signatures` in CI; Dependabot pull requests that must pass CI; CI tokens are read-only; few dependencies.
- **Updates:** ccpocket never updates itself. `ccpocket update` shows what changed (the new commits, or the release notes link), asks, and for npm installs checks the package's npm provenance (built from the public repository, signed) and the registry signatures before installing exactly the version it checked. No provenance, no install.
- **For your project:** guest changes go through the risk report and land on a separate branch (above).

**Gaps:** a reviewed change can still hide a bug; provenance proves where a package was built, not that its code is good. Source checkouts are updated with `git pull --ff-only`; ccpocket does not check commit signatures.

## 5. A curious relay operator
(With the default setup the relay runs on your own PC, so this is you; with a VPS or someone else's relay it is not.)

**Could try to:** read terminal output, prompts, files or git output; forge or replay messages; swap keys during pairing.

**Stopped by:**
- **End-to-end encryption** between phone and PC (X25519 + XSalsa20-Poly1305) with counters that reject replays.
- **Key pinning.** The PC's public key is in the QR code (the `#` part, never sent to the relay). Both sides show a 4-digit code computed from both keys, and pairing needs a `y` at the PC.
- **Hashed secrets.** The relay stores only HMAC hashes of agent tokens and session ids.

**Gaps:** the relay sees metadata (which devices, when, message sizes) and builds push notification text. It checks step-up freshness; a relay you do not control could skip that check, but it still cannot read, create or change messages. It can drop messages (denial of service).

## 6. Someone scanning the internet
**Could try to:** find and attack ccpocket's network ports.

**Stopped by:**
- **Nothing is public by default.** The relay listens on 127.0.0.1 and reaches your phone through Tailscale Serve (your tailnet only). The agent's local API is on 127.0.0.1 with a token, and refuses browser Origins and wrong Host headers (DNS rebinding).
- **Funnel only during a share.** Only the guest listener's port is ever made public, only while a share runs. ccpocket refuses to share if Funnel already exposes any other port, turns Funnel off when the last share ends, on panic, and when it starts after a crash.
- **Web hardening** on the relay and the guest page: a Content-Security-Policy without inline scripts, `frame-ancestors 'none'` and `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, a `Permissions-Policy` that turns off camera, microphone, location and similar, Origin and `Sec-Fetch-Site` checks on every WebSocket and state-changing request, SameSite=Strict cookies, no `eval`. Text from terminals and files is shown as text, never as HTML.
- **Resource caps:** request bodies up to 256 KB, encrypted messages up to 512 KB, per-route and per-socket rate limits, one socket per device, a phone limit per account. Client addresses are taken only from a proxy on this machine (`TRUST_PROXY`), so per-address limits cannot be dodged with a fake `X-Forwarded-For`.

## Across all of them
- **Panic.** `ccpocket panic` (or the app's Panic button, after step-up) ends every share, turns Funnel off, signs every phone out (they stay paired), closes every terminal and writes an audit entry.
- **Rotate.** `ccpocket rotate` gives the PC a new key pair and relay token. The old ones stop working at once, and every phone is removed and pairs again, so nothing that knew the old keys keeps working.
- **Audit log.** `~/.ccpocket/audit.log` (mode 600, append-only) records pairing, sign-ins, step-ups, failed unlocks, password changes and locks, git pushes, guest actions, shares, config changes, rotate, unlock, panic and agent starts. Each line carries the hash of the line before it; `ccpocket audit` shows it and reports any edit, removal or reordering. Secret-looking fields are never written.
- **Alerts** (push and in-app): a new phone paired, 3 failed unlocks in a row, a password set or password sign-in switched off, a guest asking to join, a blocked guest action, and ccpocket starting again after an unexpected stop (crash, kill, power cut).
- **Secrets out of logs.** The agent replaces its token, secret key and local API token in every log line. The relay redacts cookies and authorization headers. There is no crash reporting.
- **Fail closed.** No container runtime means no guest terminal. A guest listener that stops ends every share. An unreadable settings or key file stops ccpocket with a message instead of falling back to defaults. A PC clock more than 5 minutes off the relay's (when the relay is on another machine) blocks sharing. TLS certificates are always verified. An unreadable relay database stops the relay.

## Tests
`packages/server/test/relay.test.ts`
- lockouts, unlock, alerts to the PC, per-account limits;
- rotate;
- headers, cross-site requests.

`packages/agent/test/security.test.ts`
- alerts and audit entries;
- rotate end to end;
- update provenance;
- log redaction;
- restart alert;
- clock and unreadable files.

`packages/agent/test/safe-path.test.ts`
- traversal, symlink escape and swaps;
- forbidden writes;
- fuzzing.

`packages/agent/test/guest-server.test.ts`
- every owner endpoint is 404;
- token reuse and expiry;
- role escalation;
- other shares;
- cross-site requests;
- limits.

`packages/agent/test/share.test.ts`
- the secret scan;
- container flags;
- hostile patches and fuzzing;
- the risk report;
- apply.

`packages/agent/test/share-flow.test.ts`
- the whole share with a real container.

`packages/shared` tests
- replay;
- tampering;
- oversized messages.

`e2e/guest.spec.ts` and `e2e/security.spec.ts`
- the same flows in a real browser.
