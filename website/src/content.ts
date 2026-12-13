import brand from '../../ccpocket.config.json';
export const REPO = 'https://github.com/Adis-ore/ccpocket';
export const AUTHOR = {
  name: 'Adis',
  links: [
    { label: 'GitHub', handle: 'Adis-ore', href: 'https://github.com/Adis-ore' },
    { label: 'X', handle: '@adisdtechie', href: 'https://x.com/adisdtechie' },
    { label: 'LinkedIn', handle: 'Adigun Oreoluwa', href: 'https://www.linkedin.com/in/adigun-oreoluwa-78b500237/' },
  ],
};
// Flip to true once `ccpocket` is published to npm: the npm tab becomes the default and loses its "coming soon" tag.
export const NPM_PUBLISHED = false;

export const FEATURES = [
  { title: 'See every project', tag: 'Live status for each one.', text: 'Every folder open in VS Code shows up with a live status: working, needs you, finished or idle.' },
  { title: 'The real terminal', tag: 'Not a chat clone.', text: "Not a chat clone. You get the actual Claude Code session: type prompts, answer permission questions, interrupt, scroll the history." },
  { title: 'Quick keys', tag: 'Answer prompts with one thumb.', text: 'Esc, Tab, Shift+Tab, Ctrl+C, arrows, Enter and 1/2/3 sit under your thumb for answering prompts fast.' },
  { title: 'Git from your phone', tag: 'Nothing destructive.', text: 'Review changes, commit, push and pull. Nothing destructive: no force-push, no reset, no clean.' },
  { title: 'Push notifications', tag: 'Only when it matters.', text: 'Get pinged when Claude finishes or needs you, and only when you are not already looking at that project.' },
  { title: 'Locked to you', tag: 'Your fingerprint, your face.', text: 'Fingerprint or face unlock via passkey, with an optional password. Risky actions ask again.' },
];

export const SECURITY = [
  { title: 'End-to-end encrypted', text: 'Messages are sealed on your phone and opened on your PC. The relay only forwards ciphertext and cannot read your code or prompts.' },
  { title: 'You approve every phone', text: 'Pairing needs an explicit y in your PC terminal after you compare a 4-digit code. Revoke any phone with ccpocket devices revoke.' },
  { title: 'Fresh check for risky actions', text: 'Push, pull and answering prompts need your passkey again within the last minute.' },
  { title: 'Clean uninstall', text: 'ccpocket uninstall removes services and hooks and restores your Claude settings exactly as they were.' },
];

export const FAQ = [
  { q: 'Does it cost anything?', a: 'No. It runs on your PC and uses free Tailscale to reach your phone. Nothing in it needs a paid plan.' },
  { q: 'Does my PC have to stay on?', a: 'Yes, awake and online. ccpocket doctor warns you if sleep or lid-close settings would cut you off.' },
  { q: 'Does it work with other editors or AI tools?', a: 'No. It is built for Claude Code and VS Code only.' },
  { q: 'Which computers does it run on?', a: 'Linux is the tested system. Windows and macOS have service support but are experimental.' },
  { q: 'Is it from Anthropic or Microsoft?', a: 'No, it is an independent open source project and is not affiliated with Anthropic or Microsoft.' },
  { q: 'Something is broken. Where do I look?', a: 'Run ccpocket doctor, then ccpocket logs. Still stuck? Open an issue on GitHub.' },
];

export const INSTALL = {
  source: ['git clone https://github.com/Adis-ore/ccpocket.git', 'cd ccpocket', 'npm install', 'npm run build', 'alias ccpocket="node $PWD/packages/agent/dist/cli.js"'].join('\n'),
  npm: `npx ${brand.npmPackage}@latest init`,
  setup: 'ccpocket doctor   # tells you what is missing and how to fix it\nccpocket init     # sets everything up and shows a QR code',
  update: 'ccpocket update --check   # is there something new?\nccpocket update           # pull, rebuild, restart',
};

export const WHAT = 'ccpocket is a small program on your PC plus a phone app. It shows the Claude Code sessions in your VS Code projects and lets you steer them from anywhere: read the terminal, answer questions, commit and push.';
export const BEATS = [
  { n: '1', title: 'Start at your desk', text: 'Give Claude Code a task in VS Code like you always do.' },
  { n: '2', title: 'Walk away', text: 'Your PC keeps working. ccpocket quietly watches every project.' },
  { n: '3', title: 'Get pinged', text: 'A push arrives the moment Claude finishes or needs an answer.' },
  { n: '4', title: 'Answer from your phone', text: 'Tap 1, 2 or 3, type a prompt, or commit and push. Then carry on with your day.' },
];
