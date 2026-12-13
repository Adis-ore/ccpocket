# Publishing to npm

ccpocket is published as one npm package, so people can set it up with `npx <package>@latest init`.

## The name
The package name and the command live in `ccpocket.config.json` (`npmPackage` and `command`). `tools/pack-npm.mjs`, `ccpocket update`, the npx hand-off in `init`, the phone app's landing page and the website all read it from there. To publish under another name, change `npmPackage` (and `command` if the command should change too), then build.

## Try the package without publishing
```bash
npm run pack:npm                 # builds everything and assembles ./dist-npm
cd dist-npm && npm pack          # makes ccpocket-0.1.0.tgz
npm install -g ./ccpocket-0.1.0.tgz
ccpocket init
```
Anyone can install from that tarball the same way. It is also how to give the package to a friend before it is published.

## Publish (from GitHub, with provenance)
`ccpocket update` only installs versions that carry npm provenance (a signed statement that the package was built from this repository by GitHub Actions). So publish from CI, not from a laptop:

1. Once, on npmjs.com: create the package's **trusted publisher** for this repository and the workflow `release.yml` (no token stored anywhere). Or add an `NPM_TOKEN` repository secret instead.
2. Tag a version and push the tag:
   ```bash
   git tag v0.1.0 && git push origin v0.1.0
   ```
   `.github/workflows/release.yml` builds, runs the tests, assembles the package with that version and runs `npm publish --provenance`.
3. In `website/src/content.ts` set `NPM_PUBLISHED = true`, so the website shows the npm install first.

Nothing is published unless a `v*.*.*` tag is pushed.

## npx and the background service
`npx` runs packages from a temporary cache (`~/.npm/_npx`) that npm may clear. The service and the Claude Code hooks that `init` installs point at the running files, so `init` started by npx first runs `npm install -g <package>@<same version>` and hands over to that copy. If npm may not write to its global folder, init stops and explains how to set an npm prefix in your home folder; it never uses sudo.
