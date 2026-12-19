import nodemailer from 'nodemailer';
import {
  config as appConfig,
  createLogger,
  decryptString,
  constants,
} from '@aiostreams/core';

const logger = createLogger('mail');

const APIError = constants.APIError;

export interface MailSettings {
  enabled: boolean;
  host: string;
  port: number;
  secure: boolean;
  username: string;
  password: string;
  fromAddress: string;
  inviteTtlHours: number;
  resetTtlHours: number;
  inheritFromUuid: string | null;
}

export function getMailSettings(): MailSettings {
  const mail = appConfig.mail;
  return {
    enabled: mail.enabled,
    host: mail.host,
    port: mail.port,
    secure: mail.secure,
    username: mail.username,
    password: mail.password,
    fromAddress: mail.fromAddress,
    inviteTtlHours: mail.inviteTtlHours,
    resetTtlHours: mail.resetTtlHours,
    inheritFromUuid: mail.inheritFromUuid ?? null,
  };
}

/**
 * Throw a single, user-facing error when mail is not ready. Public flows call
 * this before doing work that depends on delivery.
 */
export function assertMailReady(settings: MailSettings = getMailSettings()) {
  if (!settings.enabled) {
    throw new APIError(
      constants.ErrorCode.MAIL_NOT_ENABLED,
      undefined,
      'Outgoing mail is not enabled on this instance'
    );
  }
  if (!settings.host || !settings.fromAddress) {
    throw new APIError(
      constants.ErrorCode.MAIL_NOT_CONFIGURED,
      undefined,
      'Outgoing mail is not configured'
    );
  }
}

// Rebuilding a transporter on every send re-authenticates the relay each
// time; cache it while the connection settings stay identical.
let cachedTransport: {
  key: string;
  transporter: ReturnType<typeof nodemailer.createTransport>;
} | null = null;

function buildTransport(settings: MailSettings) {
  const key = [
    settings.host,
    settings.port,
    settings.secure,
    settings.username,
    settings.password,
  ].join('|');
  if (cachedTransport && cachedTransport.key === key) {
    return cachedTransport.transporter;
  }
  const transporter = nodemailer.createTransport({
    host: settings.host,
    port: settings.port,
    secure: settings.secure,
    requireTLS: !settings.secure && !!settings.username,
    disableFileAccess: true,
    disableUrlAccess: true,
    tls: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
    auth:
      settings.username && settings.password
        ? { user: settings.username, pass: settings.password }
        : undefined,
  });
  cachedTransport = { key, transporter };
  return transporter;
}

function formatExpiry(expiresAt: Date): string {
  // Readable UTC: the recipient may be anywhere.
  return expiresAt
    .toISOString()
    .replace('T', ' ')
    .replace(/\.\d+Z$/, ' UTC');
}

function decryptSmtpPassword(settings: MailSettings): MailSettings {
  if (!settings.password) return settings;
  const { success, data } = decryptString(settings.password);
  if (!success || !data) {
    throw new APIError(constants.ErrorCode.ENCRYPTION_ERROR);
  }
  return { ...settings, password: data };
}

export interface OutgoingMail {
  to: string;
  subject: string;
  html: string;
  text: string;
}

export async function sendMail(mail: OutgoingMail): Promise<void> {
  const settings = decryptSmtpPassword(getMailSettings());
  assertMailReady(settings);
  const transporter = buildTransport(settings);
  try {
    await transporter.sendMail({
      from: settings.fromAddress,
      to: mail.to,
      subject: mail.subject,
      html: mail.html,
      text: mail.text,
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    logger.error(`Failed to send mail to ${mail.to}: ${msg}`);
    throw new APIError(constants.ErrorCode.MAIL_SEND_FAILED);
  }
}

function page(title: string, body: string): string {
  return `<!doctype html><html><body style="margin:0;padding:24px;background:#0f1115;color:#e8eaed;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;">
<div style="max-width:520px;margin:0 auto;background:#181b21;border:1px solid #2a2f3a;border-radius:12px;padding:28px;">
<h1 style="font-size:18px;margin:0 0 16px;">${title}</h1>
${body}
<p style="font-size:12px;color:#8a919e;margin-top:24px;">Venaryo</p>
</div></body></html>`;
}

function button(url: string, label: string): string {
  return `<p style="margin:20px 0;"><a href="${url}" style="display:inline-block;background:#4f7cff;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px;font-size:14px;">${label}</a></p>
<p style="font-size:12px;color:#8a919e;word-break:break-all;">${url}</p>`;
}

export function absoluteUrl(path: string): string {
  const base = appConfig.bootstrap.baseUrl || '';
  return `${base.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
}

export function renderInviteEmail(link: string, expiresAt: Date) {
  const title = 'You have been invited to Venaryo';
  const body = `
<p style="font-size:14px;line-height:1.6;">You were invited to create your own Venaryo profile with the same sources as this instance. The link below expires on <strong>${formatExpiry(expiresAt)}</strong>.</p>
${button(link, 'Create your profile')}
<p style="font-size:12px;color:#8a919e;">If you were not expecting this, you can safely ignore it.</p>`;
  return {
    subject: 'Your Venaryo invite',
    html: page(title, body),
    text: `You have been invited to Venaryo. Create your profile (username and password) at: ${link}\nThe link expires on ${formatExpiry(expiresAt)}.`,
  };
}

export function renderResetEmail(link: string, expiresAt: Date) {
  const title = 'Reset your Venaryo password';
  const body = `
<p style="font-size:14px;line-height:1.6;">Use the link below to choose a new password. It expires on <strong>${formatExpiry(expiresAt)}</strong> and can be used once.</p>
${button(link, 'Reset password')}
<p style="font-size:12px;color:#8a919e;">If you did not request this, you can safely ignore it.</p>`;
  return {
    subject: 'Reset your Venaryo password',
    html: page(title, body),
    text: `Reset your Venaryo password at: ${link}\nThe link expires on ${formatExpiry(expiresAt)}.`,
  };
}

export function renderTestEmail() {
  const title = 'Venaryo mail test';
  const body = `<p style="font-size:14px;line-height:1.6;">This is a test message from your Venaryo instance. If you received it, outgoing mail is configured correctly.</p>`;
  return {
    subject: 'Venaryo mail test',
    html: page(title, body),
    text: 'This is a test message from your Venaryo instance.',
  };
}
