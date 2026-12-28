import { discordRestriction } from './discord-membership.js';
import {
  config,
  DirectMediaSessionRepository,
  readToken,
  sessionHasPermission,
  Permission,
  verifySession,
} from '@aiostreams/core';
import type { Request, RequestHandler } from 'express';
import { readCookie, SESSION_COOKIE } from './middlewares/auth.js';

import { viewerDenial } from './viewer-policy.js';
export { viewerDenial, sourceOwner } from './viewer-policy.js';
export const notice = {
  blocked: 'Seu acesso foi bloqueado. Entre em contato com o administrador.',
  maintenance: 'Estamos em manutenção. Tente novamente em alguns minutos.',
};
export class ViewerDenied extends Error {
  constructor(readonly reason: keyof typeof notice) {
    super(notice[reason]);
  }
}
export function adminRequest(req: Request) {
  const user = verifySession(readCookie(req, SESSION_COOKIE));
  return !!user && sessionHasPermission(user, Permission.Admin);
}
export const viewerStatus: RequestHandler = async (req, res) => {
  const token = readToken(req.get('X-Emby-Token') || '');
  let reason: string | null =
    token && !token.a
      ? (discordRestriction(token.u, token.iat) ??
        viewerDenial(token.u, token.k ?? ''))
      : config.jellyfin.maintenance
        ? 'maintenance'
        : null;
  if (
    !reason &&
    token &&
    !token.a &&
    token.s !== undefined &&
    !(await DirectMediaSessionRepository.activeFor(token.s, token.u))
  ) {
    reason = 'session';
  }
  res.set('Cache-Control', 'private, no-store').json({ reason });
};
export const maintenanceGate: RequestHandler = (req, res, next) => {
  if (!config.jellyfin.maintenance || adminRequest(req)) return next();
  const path = req.path.toLowerCase();
  if (
    /^\/(?:jellyfin(?:-web)?|assets|static|login|dashboard|favicon\.ico|icon0\.svg|logo\.png|apple-icon\.png|manifest\.json|web-app-manifest-[\w.-]+|api\/v1\/(?:health|auth|status|dashboard|viewer-status))(?:\/|$)/.test(
      path
    )
  )
    return next();
  if (path === '/') return void res.redirect('/jellyfin/web/index.html');
  res.status(503).set({ 'Retry-After': '120', 'Cache-Control': 'no-store' });
  if (req.accepts(['html', 'json']) === 'html')
    res
      .type('html')
      .send(
        '<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Venaryo</title><body style="background:#09090b;color:white;font:18px system-ui;text-align:center;padding:18vh 1em"><h1>Venaryo</h1><p>' +
          notice.maintenance +
          '</p><a style="color:#ffbf47" href="/login">Administração</a></body></html>'
      );
  else res.json({ Message: notice.maintenance });
};
