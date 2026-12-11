# Plugins

Plugins add your own buttons and forms to the phone app and can create projects and start Claude sessions. **Nothing ships with ccpocket**: people who do not install a plugin never see one. Keep private workflows (for example an "idea factory") in your own private repo and link it into the plugin folder.

## Install

A plugin is a folder in `~/.ccpocket/plugins/<id>/` (id: lowercase letters, digits, `-`, `_`).

```
~/.ccpocket/plugins/hello/
  plugin.json
  index.js
```

`ccpocket plugins` lists what was found and why a broken one was skipped. Plugins load on demand: edit, then tap the button again. Try `examples/plugins/hello`.

## plugin.json

```json
{
  "name": "Hello",
  "description": "shown on the phone",
  "actions": [
    { "id": "start", "label": "Start", "fields": [{ "name": "task", "label": "Task", "kind": "textarea", "required": true }] }
  ]
}
```

Field `kind` is `text` or `textarea`. Optional `main` (default `index.js`) must stay inside the plugin folder.

## index.js

```js
export async function run(actionId, values, ctx) {
  const projectId = ctx.startSession('/path/to/folder', 'Read TASK.md and start.');
  return { text: 'Started', projectId }; // projectId makes the phone open that project
}
```

`ctx`: `pluginDir`, `homeDir`, `log(msg)`, `addProject(path)`, `startSession(path, firstPrompt?)` (keep the prompt short and on one line), `sendInput(projectId, text)` (false when no session is running).

## Security

- A plugin is code running with **your user's rights**. Install only plugins you wrote or trust.
- The phone can only trigger declared actions, only with values for declared fields, and **every run needs a fresh passkey check** (`plugin.run` is a risky message).
- A plugin that starts unattended builds should limit Claude with a per-project `.claude/settings.json` (deny `git push`, `sudo`, `rm -rf`); never use `--dangerously-skip-permissions` on your normal system.
