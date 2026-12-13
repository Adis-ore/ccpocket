# Security: what the relay can and cannot see

ccpocket lets a phone type into a terminal on your PC, so the design assumes the relay is **not trusted**.

## End-to-end encryption
- Phone and agent each have an X25519 key pair (tweetnacl `box`: X25519 + XSalsa20-Poly1305). Secret keys never leave their device.
- The **agent's public key is in the QR code** (the `#` part of the pairing URL is never sent to the server), so the relay cannot substitute its own key.
- Pairing needs an explicit `y` in the PC terminal. Both sides compute a 4-digit code from both public keys; if the relay tampered with a key, the codes differ.
- Every message has a fresh random nonce and a counter inside the ciphertext; the receiver rejects replays and out-of-order messages. The agent persists the last counter per phone across restarts.
- The envelope `kind` (`msg`/`risky`) is bound into the ciphertext.

## What the relay CAN see
- That an agent and phones exist, their ids, names you chose ("Pixel 7"), IP addresses, connection times.
- Message sizes and timing, and the envelope kind (it enforces step-up on `risky`).
- **Push notification text.** Web push goes through the relay, so by default it contains the project name ("Claude finished in api-server"). Turn on *Generic notification text* in Settings to send "Claude finished in a project" instead. (Push payloads are encrypted for your phone by the Web Push standard on the way to the browser vendor's push service, but the relay builds them in plain text first.)
- The VAPID-signed push endpoints of your phone.

## What the relay CANNOT see
Terminal output, your prompts, file names and contents, git output, project paths, or your Claude login. It cannot read or forge messages without a paired key.

## Local safety
- The agent's local API listens on `127.0.0.1` only (random port), needs a token from `~/.ccpocket/local.json` (mode 600) on every request, and refuses requests that carry an `Origin` header or the wrong `Host` (browser / DNS-rebinding protection).
- Keys and tokens are in files with mode 600. The relay stores only HMAC hashes of agent tokens and session ids.
- The agent runs the real `claude` command in a pseudo-terminal. It never reads, copies or sends Claude credentials and never uses any API for Claude.
- Phones can only open projects that VS Code has open, that you saved, or that appear in "Recent" — not arbitrary paths.
- Git: no force-push, no `reset --hard`, no `clean`; `pull` is fast-forward only; git's own error text is returned unchanged.

## Unlock and step-up
- The app locks after inactivity (default 2 min), when it goes to the background, and on demand; locking wipes project data from memory and closes the connection.
- Unlocking needs a WebAuthn passkey with user verification (fingerprint, face or screen lock). A password is an optional fallback (min. 10 chars, argon2id); it can never pair a phone. After each wrong password the next try waits longer (2 s, doubling, up to 15 minutes); after 10 in a row password sign-in is off until `ccpocket unlock` on the PC. Passkey checks are limited per address and per account.
- Push, pull, "Ask Claude to commit and push", running plugins, revoking phones, setting a password, answering numbered prompts (digits), letting a guest in, changing a guest's role and Panic need a passkey check no older than 60 seconds. The relay refuses such envelopes otherwise.
- The phone's secret key is stored in IndexedDB wrapped by a non-extractable AES-GCM key. (WebCrypto cannot hold X25519/XSalsa20 keys directly, so malware running inside the page itself could still use it.) It is wiped when the phone is revoked.

## Revocation, panic, rotation
- `ccpocket devices revoke <id>` or Settings → Revoke: the phone is disconnected immediately, its sessions, passkey and push subscription are deleted, and the agent forgets its key.
- `ccpocket panic` or the Panic button (Sharing & security): ends every guest share, turns Funnel off, signs every phone out (they stay paired), closes every terminal.
- `ccpocket rotate`: new key pair and relay token for the PC; every phone is removed and pairs again.
- Alerts, the hash-chained audit log (`ccpocket audit`) and the full list of attackers and controls: [threat-model.md](threat-model.md).

## Limits (be honest with yourself)
- Anyone who gets a pairing QR code **and** a `y` at your terminal can pair; keep the QR private for 5 minutes. Codes work once.
- If the PC is compromised, so is everything the agent can do. If your phone is unlocked and in someone's hands, they can use the app until it locks.
- With the default Tailscale setup the relay is reachable only from your tailnet, and Tailscale itself sees connection metadata, not content.
- The relay can drop or delay messages (denial of service) but not alter or forge them.
