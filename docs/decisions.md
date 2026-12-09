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
