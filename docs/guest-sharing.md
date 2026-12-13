# Guest sharing

`ccpocket share` lets someone else work on a **copy** of one project for a few hours, in their own browser, with no account and nothing to install. They never get your real folder, Claude, git, your phone app or anything else on your PC. When the share ends, their changes come back to you as a patch you review. Nothing is ever applied by itself.

## A friend shares their project with you
You need only a browser. Your friend:
1. installs ccpocket and runs `ccpocket init --no-pair` (or plain `init` to also use the phone app), and allows Tailscale Funnel once (below);
2. runs `ccpocket share ~/code/their-app --guest "<your name>" --mode edit` (`edit+run` adds a sandboxed terminal if they have Docker or Podman);
3. sends you the invite link and, in a second message, the one-time code;
4. types `y` when ccpocket asks to let you in.

You open the link, type the code, and edit in the browser: a file tree, an editor with highlighting and, with `edit+run`, a terminal. You work in a copy of their last commit. When the share ends, your friend reviews your changes (`ccpocket share review <id>`) and applies them to a new branch. You cannot run their Claude Code, and the sandbox terminal has no internet unless they share with `--network`.

## Before your first share
- **Tailscale Funnel** (free) carries the guest's browser to your PC. Allow it once: in the Tailscale admin console open *Access controls* and add the `funnel` node attribute for this PC. ccpocket turns Funnel on (port 8443) only while a share is running. It never runs Funnel for your own phone app; that stays private on your tailnet.
- **Docker or Podman** is only needed for the `edit+run` role (a terminal for the guest). The first time, ccpocket offers to build a small sandbox image (`ccpocket-sandbox:1`: Node 22 on Alpine with git and bash, about 200 MB). Without Docker or Podman you can still share `read-only` and `edit`.

## Share
```
ccpocket share ~/code/my-app --guest "Sam" --mode edit --expires 2h
```
1. ccpocket shows what it will share: the files of your **last commit** (or the folder as it is, if it is not a git repository), what it leaves out because it looks like a secret, and any uncommitted work that will not be included. Answer `y`.
2. Send the **invite link** and the **one-time code** in two separate messages (for example the link by email and the code in a chat).
3. When Sam opens the link and types the code, you are asked to let them in, either in the terminal (`Allow "Sam" to join my-app (edit)? [y/N]`) or in the app (*Sharing & security* → *Allow*, also sent as a notification). Only say yes if you sent that invite a moment ago.
4. Follow what they do as it happens: in the terminal (`ccpocket share watch <id>`) or in the app.

Options: `--expires` 1 minute to 8 hours (default 2h), `--mode` (default `read-only`), `--network` (edit+run only: the guest terminal may reach the internet; off by default), `-y` (do not ask).

## Roles
| Role | The guest can |
| --- | --- |
| `read-only` (default) | look at the files |
| `edit` | also change, create and delete files in the copy |
| `edit+run` | also use a terminal that runs inside a container, without network unless you allowed it |

Change the role while the share runs with `ccpocket share role <id> edit` or the menu in the app. The guest's page follows at once; lowering the role from `edit+run` closes their terminal.

## End
A share ends when you run `ccpocket share end <id>`, tap *End* in the app, the time is up, the guest taps *Leave*, or you press **Panic** (`ccpocket panic`, or the button in the app). Then:
- the guest is cut off at once (their session cookie stops working and their page says the share has ended),
- their terminal and every container of the share are stopped,
- Funnel is turned off when no other share is running,
- their changes are collected into `changes.patch`. Your real project is not touched.

## Review and apply
```
ccpocket share review <id>          # list of changed files and the risk report
ccpocket share review <id> --diff   # every change
ccpocket share apply <id>           # put the changes on a NEW branch share/<guest>-<date>
ccpocket share discard <id>         # throw the copy and the changes away
```
- `apply` creates the branch from the commit you shared. Your current branch, your files and your uncommitted work stay as they were, and your git hooks do not run. Look at the branch, test it, and merge it yourself.
- The **risk report** points at the changes that can run code on your PC or in your CI: install scripts, lockfiles that now download from somewhere other than the npm registry, CI workflows, git hooks and `.gitattributes`, VS Code tasks and settings, instructions for Claude Code (`CLAUDE.md`, `.claude/`, `.mcp.json`), shell start-up files, `eval`, programs that start other programs, network calls, invisible or text-direction characters, long encoded blobs, new binary files and files made executable. If anything is marked HIGH, `apply` asks you to type `apply`.
- Patches that change anything inside `.git`, add symbolic links or submodules, rename or copy files, or point outside the project are refused.
- For a project that is not a git repository, ccpocket cannot make a branch; review `changes.patch` and apply it yourself.

## What the guest never gets
- Your real project folder. They work in a copy in `~/.ccpocket/shares/<id>/work` that has its own one-commit git repository, with no history and no remotes.
- Files that look like secrets: `.env*`, keys and certificates, SSH keys, `.npmrc`/`.netrc`/`.git-credentials` and similar, cloud credential files, Terraform state and variables, `secrets.*`, the `.aws`, `.kube`, `.ssh`, `.gnupg`, `.azure`, `.terraform` and `.ccpocket` folders, and Claude login files. Also left out: git-ignored files, submodules, nested repositories and files over 50 MB.
- Claude, git push or pull, downloads of the whole project, your phone app, your relay, ccpocket's local API, or any of your other projects.
- Your PC: guest pages and requests are served by a **separate guest listener process**. It has a clean environment, holds no keys or tokens, and talks to the agent only to report what the guest does. Owner pages do not exist on its port. Every page has a strict Content Security Policy, cross-site requests are refused, and the guest's cookie is HttpOnly, SameSite=Strict and limited to that one share.

## The sandbox (edit+run)
The guest's terminal runs in a fresh container for each share:
- your own user id (never root), a read-only root filesystem, all Linux capabilities dropped, `no-new-privileges`;
- only the copy is mounted (at `/work`), plus a small `/tmp`; no environment variables from your PC;
- 1 CPU, 1 GB memory, 256 processes, 100 MB per file, 300 MB of new files in the copy;
- **no network**, unless you shared with `--network`.

When the share ends, the changes are collected inside a container too, using a pristine copy of the snapshot that the guest never had, so nothing the guest put in the copy's `.git` (hooks, config, filters) runs on your PC.

## Honest limits
- **A guest can copy anything they can see.** `read-only` means they cannot change files, not that they cannot read and copy every shared file. Share only what you would send them anyway.
- **Secrets are found by file name, not content.** A password typed into `src/config.ts` is shared. Read the list ccpocket prints before saying yes.
- **Command logging is best-effort.** You see each line the guest types in the terminal, but someone who wants to hide what they run can (scripts, aliases, programs that start other programs). The container is the protection; the log only helps you follow along.
- **A container is not a virtual machine.** It shares your PC's kernel, and with Docker the daemon itself runs as root. A kernel bug could let a determined attacker out. Give `edit+run` only to people you trust; strangers get `read-only` or `edit`, which run nothing at all. Rootless Podman is the safer runtime.
- **`--network`** lets the guest's terminal download things and reach the internet with your PC's IP address. It is off by default.
- **Funnel makes the guest port public** on the internet while a share runs. Anyone who finds the address reaches only the guest listener, and still needs the invite link, the one-time code (5 tries, then the invite stops working) and your yes within 5 minutes. One person per invite. If Funnel is already making another port public, ccpocket refuses to share. If ccpocket stops unexpectedly, it turns Funnel off and ends the shares when it starts again.
- **The disk limit is checked every 10 seconds**, so a fast writer can go a little over before their terminal is stopped and saving is switched off.
- **The guest's changes are untrusted code.** The risk report catches common tricks, not all of them. Read the diff before you run anything from it.
- Only tested on Linux. Windows and macOS are not tested yet.

## Files
Everything about a share is in `~/.ccpocket/shares/<id>/`: the copy (`work/`), the pristine snapshot (`base.git`), `changes.patch`, the event log and `share.json`. `discard` deletes the copy and the patch, and `apply` deletes the copy once the branch exists. The record of the share stays in the folder. Every start, join decision, role change, end, apply and discard, and every file the guest saves, creates or deletes and every command they type, is also written to the audit log (`ccpocket audit`).
