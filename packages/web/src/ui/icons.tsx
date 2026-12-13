import type { ReactNode } from 'react';

const I = ({ children, size = 20 }: { children: ReactNode; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>
);
export const IconBack = () => <I><path d="M15 18l-6-6 6-6" /></I>;
export const IconGear = () => <I><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3h0a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5h0a1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8v0a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></I>;
export const IconLock = () => <I><rect x="4" y="11" width="16" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></I>;
export const IconBranch = () => <I size={14}><circle cx="6" cy="5" r="2" /><circle cx="6" cy="19" r="2" /><circle cx="18" cy="8" r="2" /><path d="M6 7v10M18 10c0 4-6 3-12 7" /></I>;
export const IconSend = () => <I><path d="M5 12h14M13 6l6 6-6 6" /></I>;
export const IconDown = () => <I size={18}><path d="M12 5v14M6 13l6 6 6-6" /></I>;
export const IconChevron = () => <I size={18}><path d="M9 6l6 6-6 6" /></I>;
export const IconFolder = () => <I><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /></I>;
export const IconCheck = () => <I size={18}><circle cx="12" cy="12" r="9" /><path d="M8 12.5l3 3 5-6" /></I>;
export const IconHand = () => <I size={18}><circle cx="12" cy="12" r="9" /><path d="M12 7v6M12 16.5v.5" /></I>;
export const IconAlert = () => <I size={18}><path d="M12 3l10 18H2z" /><path d="M12 10v5M12 18v.5" /></I>;
export const IconClock = () => <I size={18}><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></I>;
export const IconResume = () => <I size={18}><circle cx="12" cy="12" r="9" /><path d="M10 8.5v7l5.5-3.5z" /></I>;
export const IconUp = () => <I size={18}><path d="M12 19V5M6 11l6-6 6 6" /></I>;
export const IconArrowDown = () => <I size={18}><path d="M12 5v14M6 13l6 6 6-6" /></I>;
export const IconLeft = () => <I size={18}><path d="M19 12H5M11 6l-6 6 6 6" /></I>;
export const IconRight = () => <I size={18}><path d="M5 12h14M13 6l6 6-6 6" /></I>;
export const IconEnter = () => <I size={18}><path d="M20 5v8a2 2 0 0 1-2 2H5M9 10l-4 5 4 5" /></I>;
export const IconShiftTab = () => <I size={18}><path d="M20 12H8M12 8l-4 4 4 4M4 6v12" /></I>;
export const IconBolt = () => <I><path d="M13 2L4 14h7l-1 8 9-12h-7z" /></I>;
export const IconClose = () => <I size={14}><path d="M6 6l12 12M18 6L6 18" /></I>;
export const IconShield = () => <I><path d="M12 3l8 3v6c0 4.5-3.4 8.2-8 9-4.6-.8-8-4.5-8-9V6z" /><path d="M9 12l2 2 4-4" /></I>;
export const IconTerminal = ({ size = 18 }: { size?: number }) => <I size={size}><rect x="3" y="4" width="18" height="16" rx="3" /><path d="M7 9l3 3-3 3M13 15h4" /></I>;
export const IconDiff = ({ size = 18 }: { size?: number }) => <I size={size}><circle cx="6" cy="6" r="2" /><circle cx="18" cy="18" r="2" /><path d="M6 8v8a2 2 0 0 0 2 2h8M18 16V8a2 2 0 0 0-2-2H8" /></I>;
export const IconPulse = ({ size = 18 }: { size?: number }) => <I size={size}><path d="M3 12h4l3-7 4 14 3-7h4" /></I>;
export const IconFile = ({ size = 16 }: { size?: number }) => <I size={size}><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5" /></I>;
export const IconPlus = ({ size = 18 }: { size?: number }) => <I size={size}><path d="M12 5v14M5 12h14" /></I>;
export const IconPhone = () => <I size={18}><rect x="7" y="2.5" width="10" height="19" rx="2.5" /><path d="M11 18.5h2" /></I>;
export const IconBell = () => <I size={18}><path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z" /><path d="M10 20.5a2 2 0 0 0 4 0" /></I>;
export const IconKey = () => <I size={18}><circle cx="8" cy="15" r="4" /><path d="M11 12l9-9M16 7l3 3" /></I>;
export const IconType = () => <I size={18}><path d="M4 7V5h16v2M12 5v14M9 19h6" /></I>;
export const IconMoon = () => <I size={18}><path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z" /></I>;
export const IconGlobe = () => <I size={18}><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3z" /></I>;
export const IconLogout = () => <I size={18}><path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 16l-4-4 4-4M6 12h10" /></I>;
export const IconUsers = () => <I size={18}><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M18 14a6.5 6.5 0 0 1 3.5 6" /></I>;
export const IconFinger = ({ size = 20 }: { size?: number }) => <I size={size}><path d="M6.5 6.5A8 8 0 0 1 20 12v1M4 11a8 8 0 0 1 1-3.5M8 20c1-2 1.5-4.5 1.5-7a2.5 2.5 0 0 1 5 0c0 3-.5 5.5-1.5 8M12 13c0 3-.7 6-2 8.5M17.5 16.5c-.3 1.5-.7 3-1.3 4.5M4 15c.8-.8 1.3-2 1.5-3" /></I>;
export const IconCommit = () => <I size={18}><circle cx="12" cy="12" r="3.5" /><path d="M3 12h5.5M15.5 12H21" /></I>;
export const IconSpark = () => <I size={18}><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z" /></I>;
export const IconCopy = () => <I size={18}><rect x="8" y="8" width="12" height="12" rx="2.5" /><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" /></I>;
export const IconMoonZ = () => <I size={18}><circle cx="12" cy="12" r="9" /><path d="M9 9h6l-6 6h6" /></I>;
export const IconOff = () => <I size={18}><circle cx="12" cy="12" r="9" /><path d="M8 12h8" /></I>;
export const IconPlug = () => <I size={18}><path d="M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4" /></I>;

/** The ccpocket mark: a prompt chevron and a cursor, in violet and aqua on ink. */
export const Logo = ({ size = 32 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 100 100" aria-hidden="true" className="logo">
    <rect width="100" height="100" rx="24" fill="var(--logo-bg, #0c0d14)" stroke="var(--line)" strokeWidth="2" />
    <path d="M30 33 50 50 30 67" fill="none" stroke="#8b7cff" strokeWidth="11" strokeLinecap="round" strokeLinejoin="round" />
    <rect x="55" y="63" width="17" height="11" rx="3" fill="#4fd1c5" />
  </svg>
);
