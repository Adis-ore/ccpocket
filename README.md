# ccpocket

Watch and control the **Claude Code** sessions of the **VS Code** projects open on your PC, from your phone.

- See every open project and its live status (working, needs you, finished, idle).
- Open a project's real Claude Code terminal: type prompts, answer permission prompts, interrupt, continue.
- Review git changes, commit, push and pull.
- Add your own buttons and forms with [plugins](docs/plugins.md) (private workflows stay private).
- Save quick replies and scroll the terminal by touch.
- Get a push notification when Claude finishes or needs you.
- Locked with your fingerprint or face (passkey); a password is an optional fallback.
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

From source (until the npm package is published):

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
ccpocket update --check   # is there something new?
ccpocket update           # pull, rebuild, restart services
```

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
| `ccpocket update [--check]` | Get the latest version |
| `ccpocket uninstall [--purge]` | Remove services, hooks, extension; restore your Claude settings exactly |

## Security in one paragraph

Keys are generated on each device; the PC's public key travels in the QR code, so the relay cannot swap it. Pairing needs an explicit `y` in your terminal. Push, pull and answering prompts need a fresh passkey check. Read [docs/security.md](docs/security.md) for what the relay can and cannot see. Report vulnerabilities privately, see [SECURITY.md](SECURITY.md).

## Develop

```bash
npm run build
npm test                # unit + integration (vitest)
npx playwright test     # browser end-to-end (fake Claude, virtual passkey)
```

Layout: `packages/{shared,agent,server,web,vscode-ext}`, `tools/fake-claude.js`, `e2e/`, `docs/`. Rename the product in `ccpocket.config.json`. See [CONTRIBUTING.md](CONTRIBUTING.md), [docs/decisions.md](docs/decisions.md) and [docs/todo.md](docs/todo.md). Manual hardware checklist: [docs/manual-test.md](docs/manual-test.md). Optional VPS deployment: [docs/deploy.md](docs/deploy.md).

## License

[MIT](LICENSE)
