# ccpocket website

Vite + React + TypeScript. Text lives in `src/content.ts`, layout in `src/App.tsx`, styles in `src/style.css`.

```bash
npm run dev -w website       # live preview
npm run build -w website     # static site in website/dist
```

Deployed to GitHub Pages by `.github/workflows/pages.yml` (enable **Settings → Pages → Source: GitHub Actions** once).
When `ccpocket` is published to npm, set `NPM_PUBLISHED = true` in `src/content.ts`.
