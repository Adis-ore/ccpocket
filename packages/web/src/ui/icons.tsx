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
