# Contributing

Thanks for helping! Issues and pull requests are welcome.

1. Fork and clone, then `npm install && npm run build`.
2. Make your change with tests. `npm test` and `npx playwright test` must pass.
3. Tests must never touch your real `~/.claude`, `~/.ccpocket`, systemd or VS Code. Use `CCPOCKET_HOME`, `CCPOCKET_CLAUDE_SETTINGS`, `CCPOCKET_NO_SERVICE_MANAGER=1` and `CCPOCKET_SKIP_EXTENSION=1` (see `e2e/stack.ts`).
4. TypeScript strict mode; no `any` without a comment. Add a dependency only with a reason in `docs/decisions.md`, and never one that needs a paid plan.
5. Never log secrets, ciphertext or tokens. Keep git operations non-destructive (no force-push, `reset --hard`, `clean`).

Good first areas: Windows and macOS relay autostart, packaging for `npx`, translations, UI polish. See `docs/todo.md`.
