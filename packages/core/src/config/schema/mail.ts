import { z } from 'zod';
import type { RuntimeConfigSection } from '../types.js';

/**
 * Outgoing mail for account invites and password resets, edited from the
 * dashboard. The SMTP password and the inheritance snapshot are stored
 * encrypted with the instance key and only touched by their dedicated
 * dashboard routes (`ui.hidden` keeps the generic settings editor away).
 */
const passwordSecret = z
  .string()
  .default('')
  .describe('SMTP password, encrypted with the instance key');

const nullableUuid = z
  .string()
  .regex(
    /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/
  )
  .nullable();

export const mailSchema = {
  enabled: {
    schema: z.boolean(),
    default: false,
    label: 'Enable outgoing mail',
    description:
      'When on, profile invites and password resets are delivered by email using the SMTP settings below.',
    env: null,
    requiresRestart: false,
    secret: false,
  },
  host: {
    schema: z.string(),
    default: '',
    label: 'SMTP host',
    description: 'Hostname of the SMTP relay (e.g. mail.example.com).',
    env: null,
    requiresRestart: false,
    secret: false,
  },
  port: {
    schema: z.number().int().min(1).max(65535),
    default: 587,
    label: 'SMTP port',
    description: 'SMTP port. 587 with STARTTLS or 465 with implicit TLS.',
    env: null,
    requiresRestart: false,
    secret: false,
  },
  secure: {
    schema: z.boolean(),
    default: false,
    label: 'Use implicit TLS',
    description:
      'On connects with TLS from the start (port 465). Off uses STARTTLS when the server offers it.',
    env: null,
    requiresRestart: false,
    secret: false,
  },
  username: {
    schema: z.string(),
    default: '',
    label: 'SMTP username',
    description: 'Login used against the SMTP relay, when it requires auth.',
    env: null,
    requiresRestart: false,
    secret: false,
  },
  password: {
    schema: passwordSecret,
    default: '',
    label: 'SMTP password',
    description:
      'Stored encrypted with the instance key; managed by the mail settings editor.',
    env: null,
    requiresRestart: false,
    secret: true,
    ui: { hidden: true },
  },
  fromAddress: {
    schema: z.string(),
    default: '',
    label: 'From address',
    description: 'Sender address for outgoing mail (e.g. Venaryo <noreply@example.com>).',
    env: null,
    requiresRestart: false,
    secret: false,
  },
  inviteTtlHours: {
    schema: z.number().int().min(1).max(24 * 30),
    default: 48,
    label: 'Invite link expiry (hours)',
    description: 'How long an invite link can be accepted after it is sent.',
    env: null,
    requiresRestart: false,
    secret: false,
  },
  resetTtlHours: {
    schema: z.number().int().min(1).max(24),
    default: 24,
    label: 'Password reset link expiry (hours)',
    description: 'How long a password reset link stays valid after it is sent.',
    env: null,
    requiresRestart: false,
    secret: false,
  },
  inheritFromUuid: {
    schema: nullableUuid,
    default: null,
    label: 'Source configuration for profile inheritance',
    description:
      'New invited profiles receive a copy of this configuration\'s sources. Managed by the mail settings editor.',
    env: null,
    requiresRestart: false,
    secret: false,
    ui: { hidden: true },
  },
  inheritConfigBlob: {
    schema: passwordSecret,
    default: '',
    label: 'Inheritance snapshot',
    description:
      'The source configuration, encrypted with the instance key, captured when inheritance was last updated.',
    env: null,
    requiresRestart: false,
    secret: true,
    ui: { hidden: true },
  },
} as const satisfies RuntimeConfigSection;
