# Manual test on your real PC and phone

Free path: Tailscale on the PC **and** the phone (same account). See `docs/deploy.md` section A. Run `ccpocket doctor` first and fix every ✗.

1. **Pair.** `ccpocket init`. Scan the QR code with the phone camera, tap *Create passkey and link*, use your fingerprint. The phone shows a 4-digit code; the terminal asks `Approve phone "…"? Code NNNN [y/N]` — the codes must match; press `y`. ✔ The Projects screen opens.
2. **Two projects.** Open two different folders in VS Code. ✔ Both cards appear within 5 seconds (the status bar item “ccpocket” in VS Code shows it is connected).
3. **Prompt.** Open a project → Terminal tab, type a prompt, Send. ✔ Real Claude works in the terminal; quick keys (Esc, ⇧Tab, Ctrl+C, 1/2/3) work; pressing 1/2/3 asks for your fingerprint.
4. **Notification.** Settings → *Enable notifications* (iPhone: add to Home Screen first). Give Claude a long task, close the app, wait. ✔ A notification arrives; tapping it opens that project's Terminal tab. With the project on screen you only see an in-app banner.
5. **Git.** Changes tab: commit, then Push (fingerprint). ✔ The commit is on GitHub. Pull works (fast-forward only).
6. **Reboot.** Reboot the PC, do not touch it. ✔ `systemctl --user status ccpocket ccpocket-relay` are active; the app reconnects after unlocking with the fingerprint, saved projects are still there.
7. **Revoke.** `ccpocket devices`, then `ccpocket devices revoke <id>`. ✔ The phone is thrown out at once and cannot unlock again.
8. **Lock.** Leave the app 2 minutes, or switch apps. ✔ It is locked and shows no project content.
9. **Uninstall (optional).** `ccpocket uninstall` ✔ your `~/.claude/settings.json` is byte-for-byte what it was before `init` (a timestamped backup also stays next to it).

Also check: `ccpocket status`, `ccpocket logs`, `ccpocket restart`, and that turning the PC's Wi-Fi off and on brings the phone back from “PC offline”.
