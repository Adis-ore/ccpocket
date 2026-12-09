# Decisions

- Working dir is ~/projects/ccpocket as the spec says.
- npm 12 blocks dependency install scripts by default; approved only `@homebridge/node-pty-prebuilt-multiarch`, `better-sqlite3`, `esbuild` (needed). Denied `@vscode/vsce-sign`.
- `claude` was not on PATH on the build machine; all tests use tools/fake-claude.js. `ccpocket doctor` reports it.
- Added dev deps not in the spec: `@types/react`, `@types/react-dom`, `@types/web-push` (type definitions only).
- TypeScript 7 lacks the compiler API that tsup's dts plugin needs; shared ships no .d.ts. Consumers bundle/alias shared from source.
