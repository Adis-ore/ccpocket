import { homedir } from 'node:os';
import { join } from 'node:path';
import { BRAND } from './brand.js';

export const home = () => process.env[BRAND.homeEnvVar] ?? join(homedir(), BRAND.homeDirName);
export const configPath = () => join(home(), 'config.json');
export const devicePath = () => join(home(), 'device.json');
export const localPath = () => join(home(), 'local.json');
export const logDir = () => join(home(), 'logs');
/** Claude Code's own config dir (never read for credentials; only session metadata). */
export const claudeDir = () => process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude');
export const claudeProjectsDir = () => join(claudeDir(), 'projects');
export const claudeSettingsPath = () => process.env.CCPOCKET_CLAUDE_SETTINGS ?? join(claudeDir(), 'settings.json');
/** Claude stores sessions under a folder named after the project path with / and . replaced by -. */
export const encodeProjectDir = (p: string) => p.replace(/[/\\:.]/g, '-');
