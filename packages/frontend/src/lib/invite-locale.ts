/** The dashboard is not locale-aware globally. Match the browser locale for
 * the invitation flow, with English as the fallback. */
export function inviteLocale() {
  const pt =
    typeof navigator !== 'undefined' && /^pt(?:-|$)/i.test(navigator.language);
  return { pt, lang: pt ? 'pt-BR' : 'en' } as const;
}
