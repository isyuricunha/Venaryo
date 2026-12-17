import { z } from 'zod';
import type { RuntimeConfigSection } from '../types.js';

/**
 * Discord OAuth sign-in for the player, edited from the dashboard. Members of
 * the operator's guild holding an allowed role get a login-only profile that
 * inherits the owner's configuration live. The client secret is stored
 * encrypted with the instance key and only touched by the dedicated dashboard
 * routes (`ui.hidden` keeps the generic settings editor away).
 */
const clientSecret = z
  .string()
  .default('')
  .describe('Discord OAuth client secret, encrypted with the instance key');

export const discordSchema = {
  enabled: {
    schema: z.boolean(),
    default: false,
    label: 'Enable Discord sign-in',
    description:
      'When on, the player login screen offers "Sign in with Discord". Members of the guild below holding an allowed role get a login-only profile inheriting this configuration.',
    env: null,
    requiresRestart: false,
    secret: false,
  },
  clientId: {
    schema: z.string(),
    default: '',
    label: 'OAuth client ID',
    description:
      'Application client ID from discord.com/developers/applications.',
    env: null,
    requiresRestart: false,
    secret: false,
  },
  clientSecret: {
    schema: clientSecret,
    default: '',
    label: 'OAuth client secret',
    description:
      'Stored encrypted with the instance key; managed by the Discord settings editor.',
    env: null,
    requiresRestart: false,
    secret: true,
    ui: { hidden: true },
  },
  guildId: {
    schema: z.string(),
    default: '',
    label: 'Guild ID',
    description:
      'The ONLY Discord server whose members may sign in. Members of other guilds are refused regardless of roles.',
    env: null,
    requiresRestart: false,
    secret: false,
  },
  allowedRoleIds: {
    schema: z.string(),
    default: '',
    label: 'Allowed role IDs',
    description:
      'Comma-separated Discord role IDs; holding any of them grants access. Leave empty to allow every member of the guild.',
    env: null,
    requiresRestart: false,
    secret: false,
  },
  maxAccounts: {
    schema: z.number().int().min(0).max(10000),
    default: 0,
    label: 'Maximum Discord profiles',
    description:
      'Hard cap of Discord-linked profiles (0 = unlimited). Sign-in is refused once the cap is reached.',
    env: null,
    requiresRestart: false,
    secret: false,
  },
} as const satisfies RuntimeConfigSection;
