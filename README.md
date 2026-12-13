# ccpocket

Watch and control the **Claude Code** sessions of the **VS Code** projects open on your PC, from your phone.

- See every open project and its live status (working, needs you, finished, idle).
- Open a project's real Claude Code terminal: type prompts, answer permission prompts, interrupt, continue.
- Review git changes, commit, push and pull.
- Add your own buttons and forms with [plugins](docs/plugins.md) (private workflows stay private).
- Save quick replies and scroll the terminal by touch.
- Get a push notification when Claude finishes or needs you, hits a usage limit, stops with an error, or crashes.
- Keeps going after a usage limit: when Claude hasn't continued by itself after the reset, ccpocket types `continue` for you (see [Usage limits](#usage-limits)).
- Share a **copy** of a project with a guest for a few hours: they edit in their browser (and run commands in a container if you allow it); you review their changes and put them on a new branch (see [docs/guest-sharing.md](docs/guest-sharing.md)).
- Locked with your fingerprint or face (passkey); a password is an optional fallback. Security alerts, an audit log and a Panic button.
- **End-to-end encrypted** between phone and PC. **Free to run**: no server rental, no domain.

> Status: early (v0.x). Built for Linux first; Windows and macOS service generators exist but are untested. Works with Claude Code and VS Code only. Not affiliated with Anthropic or Microsoft.

## How it works

```
 phone (PWA)  <--encrypted-->  relay (on your PC, 127.0.0.1)  <--encrypted-->  agent (on your PC)
        \__ Tailscale Serve: https://<your-pc>.<tailnet>.ts.net (private to your tailnet) __/
```

The **agent** runs the real `claude` command in a pseudo-terminal per project. The **relay** only forwards ciphertext. The **PWA** is the phone app. A small **VS Code extension** tells the agent which folders are open. Details: [docs/security.md](docs/security.md).

## Requirements

- Node.js 22+, git, VS Code (`code` on PATH), [Claude Code](https://code.claude.com/docs/en/quickstart) installed and logged in
- Free [Tailscale](https://tailscale.com) on the PC **and** the phone (same account), with **MagicDNS** and **HTTPS Certificates** enabled in the admin console DNS page
- Once: `sudo tailscale set --operator=$USER` so Serve needs no sudo

## Install

With npm (once the package is published; see [docs/publishing.md](docs/publishing.md)):

```bash
npx ccpocket@latest init
```

`init` installs ccpocket globally first, so the background service keeps working after npx's temporary copy is gone. Only want to share projects, no phone? `ccpocket init --no-pair`.

From source:

```bash
git clone https://github.com/Adis-ore/ccpocket.git
cd ccpocket
npm install
npm run build
alias ccpocket="node $PWD/packages/agent/dist/cli.js"   # put in your shell config
ccpocket doctor     # tells you what is missing and how to fix it
ccpocket init       # sets everything up and shows a QR code
```

Scan the QR code with the phone, create the passkey, check that the 4-digit code matches your terminal, type `y`.

## Update

```bash
ccpocket update --check   # is there something new, and what changed?
ccpocket update           # shows what changed, asks, then installs and restarts
```

ccpocket never updates itself. For npm installs, `update` installs only a version whose npm provenance and registry signatures check out.

The phone app refreshes itself; close and reopen it after an update.

## Commands

| Command | What it does |
| --- | --- |
| `ccpocket init` | Set up the relay, service, VS Code extension and hooks; show the pairing QR code |
| `ccpocket pair` | Link another phone |
| `ccpocket status` | Service, relay, projects, phones |
| `ccpocket projects [add\|remove <path>]` | List or manage saved projects |
| `ccpocket devices [revoke <id>]` | List or revoke phones |
| `ccpocket start / stop / restart / logs` | Control the background service |
| `ccpocket doctor` | Check Node, claude, git, code, hooks, relay, Tailscale, sleep settings |
| `ccpocket plugins` | List installed plugins (see [docs/plugins.md](docs/plugins.md)) |
| `ccpocket update [--check]` | Show what changed, verify it and install it |
| `ccpocket share <project> --guest "<name>"` | Share a copy with a guest (`--mode read-only\|edit\|edit+run`, `--expires 2h`) |
| `ccpocket share list / watch / end / role / review / apply / discard` | Follow, end and review shares; apply puts the changes on a new branch |
| `ccpocket panic` | End every share, turn Funnel off, sign every phone out, close every terminal |
| `ccpocket audit` | Show the audit log and check nobody changed it |
| `ccpocket unlock` | Allow password sign-in again after too many wrong passwords |
| `ccpocket rotate` | New keys and relay token for this PC; phones pair again |
| `ccpocket uninstall [--purge]` | Remove services, hooks, extension; restore your Claude settings exactly |

## Usage limits

When Claude hits a usage limit, the phone gets a notification with the reset time, and the project card shows when it continues. Claude Code (2.1.234 or newer) usually waits out the limit and continues by itself; you then get a "continued" notification.

If Claude still hasn't continued 10 minutes after the reset, ccpocket types `continue` into the session for you. That covers weekly limits, which Claude Code doesn't wait out by itself. If the message had no reset time, ccpocket waits 5 hours. It types only when all of these hold:

- the session runs in ccpocket's terminal (sessions in VS Code's own terminal get a notification instead);
- nobody typed in it since the limit;
- the terminal has been quiet for 20 seconds, so a working Claude is never interrupted.

It tries at most 3 times in a row, then asks you. If the PC slept through the reset and Claude Code waits for Enter, ccpocket presses Enter, but only when nobody typed into the prompt. After an overloaded API (`server_error`) it tries once more after 10 minutes.

You get a notification in every case, so you can take over from the phone, including when Claude Code stops with an error or crashes. Turn the typing off in **Settings → Continue after usage limits**; you still get the notifications.

This needs the `StopFailure` hook, so after updating run `ccpocket hooks install` once.

## Security in one paragraph

Keys are generated on each device; the PC's public key travels in the QR code, so the relay cannot swap it. Pairing needs an explicit `y` in your terminal. Push, pull, answering prompts, letting a guest in and Panic need a fresh passkey check. Wrong passwords lock out, unusual events raise alerts, and everything important goes into a tamper-evident audit log. Read [docs/security.md](docs/security.md) for what the relay can and cannot see and [docs/threat-model.md](docs/threat-model.md) for who could attack and what stops them. Report vulnerabilities privately, see [SECURITY.md](SECURITY.md).

## Develop

```bash
npm run build
npm test                # unit + integration (vitest)
npx playwright test     # browser end-to-end (fake Claude, virtual passkey)
```

Layout: `packages/{shared,agent,server,web,vscode-ext}`, `tools/fake-claude.js`, `e2e/`, `docs/`. Rename the product in `ccpocket.config.json`. See [CONTRIBUTING.md](CONTRIBUTING.md), [docs/decisions.md](docs/decisions.md) and [docs/todo.md](docs/todo.md). Manual hardware checklist: [docs/manual-test.md](docs/manual-test.md). Optional VPS deployment: [docs/deploy.md](docs/deploy.md).

## License

[MIT](LICENSE)
