import React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DashboardPage } from '@/app/dashboard/dashboard-page';
import { Card } from '@aiostreams/ui/card';
import { Button } from '@aiostreams/ui/button';
import { TextInput } from '@aiostreams/ui/text-input';
import { api, APIError } from '@/lib/api';
import { inviteLocale } from '@/lib/invite-locale';

interface InviteItem {
  id: string;
  email: string | null;
  delivery?: 'email' | 'link';
  createdBy: string;
  createdAt: number;
  expiresAt: number;
  usedAt: number | null;
  status: 'pending' | 'used' | 'expired';
}
interface InviteList {
  invites: InviteItem[];
}
interface InviteSettings {
  enabled: boolean;
  inviteTtlHours: number;
  inheritFromUuid: string | null;
}
interface CreatedInvite {
  id: string;
  expiresAt: number;
  link?: string;
}

export function InvitesPage() {
  const { pt, lang } = inviteLocale();
  const qc = useQueryClient();
  const [delivery, setDelivery] = React.useState<'link' | 'email'>('link');
  const [email, setEmail] = React.useState('');
  const [ttl, setTtl] = React.useState<string | null>(null);
  const [created, setCreated] = React.useState<CreatedInvite>();
  const [creating, setCreating] = React.useState(false);
  const [message, setMessage] = React.useState('');
  const [error, setError] = React.useState('');
  const linkInput = React.useRef<HTMLInputElement>(null);
  const createLock = React.useRef(false);
  const list = useQuery({
    queryKey: ['dashboard', 'invites'],
    queryFn: () => api<InviteList>('/dashboard/invites'),
  });
  const settings = useQuery({
    queryKey: ['dashboard', 'mail'],
    queryFn: () => api<InviteSettings>('/dashboard/mail'),
  });
  const ttlValue = ttl ?? String(settings.data?.inviteTtlHours ?? 48);
  const validTtl =
    /^\d{1,3}$/.test(ttlValue) &&
    Number(ttlValue) >= 1 &&
    Number(ttlValue) <= 168;
  const fmt = (n: number) =>
    new Intl.DateTimeFormat(lang, {
      dateStyle: 'short',
      timeStyle: 'short',
    }).format(n);
  const refresh = () =>
    qc.invalidateQueries({ queryKey: ['dashboard', 'invites'] });

  // A bearer link is shown only in this component's memory, not kept in a
  // mutation cache, persistent storage, or a shareable list response.
  const create = async (event: React.FormEvent) => {
    event.preventDefault();
    if (createLock.current || (delivery === 'link' ? !validTtl : !email.trim()))
      return;
    createLock.current = true;
    setCreating(true);
    setCreated(undefined);
    setError('');
    setMessage('');
    try {
      const next = await api<CreatedInvite>('POST /dashboard/invites', {
        body:
          delivery === 'link'
            ? { delivery: 'link', ttlHours: Number(ttlValue) }
            : { email },
        cache: 'no-store',
      });
      if (next.link) setCreated(next);
      else {
        setEmail('');
        setMessage(pt ? 'Convite enviado.' : 'Invite sent.');
      }
      void refresh();
    } catch (err) {
      const noSource =
        err instanceof APIError && err.is('MISSING_REQUIRED_FIELDS');
      setError(
        delivery === 'link' && noSource
          ? pt
            ? 'Selecione o perfil de origem nas configurações antes de criar o convite.'
            : 'Set the source profile in settings before creating an invite.'
          : pt
            ? 'Não foi possível criar o convite. Confira as configurações e tente novamente.'
            : 'Could not create the invite. Check settings and try again.'
      );
    } finally {
      createLock.current = false;
      setCreating(false);
    }
  };

  const revoke = useMutation({
    mutationFn: (id: string) => api(`DELETE /dashboard/invites/${id}`),
    onSuccess: (_result, id) => {
      setCreated((value) => (value?.id === id ? undefined : value));
      setMessage(pt ? 'Convite revogado.' : 'Invite revoked.');
      void refresh();
    },
    onError: () => {
      setError(
        pt
          ? 'Não foi possível revogar o convite. Ele pode já ter sido usado.'
          : 'Could not revoke the invite. It may already have been used.'
      );
      void refresh();
    },
  });

  const copy = async () => {
    if (!created?.link) return;
    try {
      await navigator.clipboard.writeText(created.link);
      setMessage(pt ? 'Link copiado.' : 'Link copied.');
    } catch {
      linkInput.current?.focus();
      linkInput.current?.select();
      setMessage(
        pt ? 'Selecione e copie o endereço.' : 'Select and copy the address.'
      );
    }
  };

  return (
    <DashboardPage
      className="space-y-4"
      description={
        pt
          ? 'Crie convites privados e controle os acessos.'
          : 'Create private invitations and manage access.'
      }
    >
      <div lang={lang} className="mx-auto flex w-full max-w-2xl flex-col gap-4">
        <Card className="flex flex-col gap-5 p-5">
          <h2 className="text-lg font-semibold">
            {pt ? 'Novo convite' : 'New invitation'}
          </h2>
          <form onSubmit={create} className="flex flex-col gap-4">
            <fieldset disabled={creating} className="flex flex-col gap-2">
              <legend className="mb-2 text-sm font-medium">
                {pt ? 'Como compartilhar?' : 'How to share?'}
              </legend>
              {(['link', 'email'] as const).map((mode) => (
                <label
                  key={mode}
                  className="flex cursor-pointer items-start gap-3 rounded-xl border border-[--border] p-3"
                >
                  <input
                    type="radio"
                    name="delivery"
                    className="mt-1"
                    checked={delivery === mode}
                    onChange={() => {
                      setDelivery(mode);
                      setError('');
                    }}
                  />
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold">
                      {mode === 'link'
                        ? pt
                          ? 'Copiar link'
                          : 'Copy link'
                        : pt
                          ? 'Enviar por e-mail'
                          : 'Send by email'}
                    </span>
                    <span className="mt-1 block text-sm text-[--muted]">
                      {mode === 'link'
                        ? pt
                          ? 'Compartilhe você mesmo. Não precisa de SMTP.'
                          : 'Share it yourself. SMTP is not required.'
                        : pt
                          ? 'O servidor envia o convite pelo SMTP configurado.'
                          : 'The server sends the invite using configured SMTP.'}
                    </span>
                  </span>
                </label>
              ))}
            </fieldset>
            {delivery === 'link' ? (
              <label className="flex flex-col gap-1 text-sm">
                {pt ? 'Validade do link (horas)' : 'Link validity (hours)'}
                <input
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={168}
                  step={1}
                  required
                  value={ttlValue}
                  disabled={creating}
                  onChange={(e) => setTtl(e.target.value)}
                  className="min-h-10 w-full rounded-lg border border-[--border] bg-transparent px-3"
                />
                <span className="text-xs text-[--muted]">
                  {pt
                    ? 'Entre 1 e 168 horas (7 dias).'
                    : 'Between 1 and 168 hours (7 days).'}
                </span>
              </label>
            ) : (
              <TextInput
                label={pt ? 'E-mail da pessoa convidada' : 'Invitee email'}
                value={email}
                onValueChange={setEmail}
                type="email"
                placeholder="person@example.com"
                required
                disabled={creating}
              />
            )}
            {settings.data && !settings.data.inheritFromUuid && (
              <p role="status" className="text-sm text-amber-400">
                {pt
                  ? 'Configure primeiro o perfil de origem. '
                  : 'Configure the source profile first. '}
                <a href="/dashboard/mail" className="underline">
                  {pt ? 'Abrir configurações' : 'Open settings'}
                </a>
              </p>
            )}
            <p className="text-sm text-[--muted]">
              {pt
                ? 'O convite só pode ser utilizado uma vez. A pessoa escolhe seu usuário e senha, e recebe as fontes do perfil de origem.'
                : 'The invite is single-use. The person chooses a username and password, and inherits the source profile.'}
            </p>
            <Button
              type="submit"
              intent="primary"
              loading={creating}
              disabled={
                creating ||
                (delivery === 'link'
                  ? !validTtl || settings.data?.inheritFromUuid === null
                  : !email.trim() || settings.data?.enabled === false)
              }
            >
              <span>
                {delivery === 'link'
                  ? pt
                    ? 'Criar link de convite'
                    : 'Create invite link'
                  : pt
                    ? 'Enviar convite'
                    : 'Send invite'}
              </span>
            </Button>
          </form>
          {created?.link && (
            <section
              aria-label={pt ? 'Link criado' : 'Created link'}
              className="flex flex-col gap-3 rounded-xl border border-[--border] p-3"
            >
              <h3 className="font-semibold">
                {pt ? 'Link pronto para compartilhar' : 'Your link is ready'}
              </h3>
              <p className="text-sm text-[--muted]">
                {pt
                  ? 'Compartilhe em particular. Quem tiver este link poderá criar uma conta. Ele só aparece agora.'
                  : 'Share privately. Anyone with this link can create an account. It is displayed only now.'}
              </p>
              <label className="flex min-w-0 flex-col gap-1 text-sm">
                {pt ? 'Endereço do convite' : 'Invite address'}
                <input
                  ref={linkInput}
                  className="min-h-10 min-w-0 w-full rounded-lg border border-[--border] bg-transparent px-3 text-sm"
                  readOnly
                  value={created.link}
                  onFocus={(e) => e.currentTarget.select()}
                />
              </label>
              <p className="text-xs text-[--muted]">
                {pt ? 'Expira em' : 'Expires'} {fmt(created.expiresAt)}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button intent="primary" onClick={() => void copy()}>
                  {pt ? 'Copiar' : 'Copy'}
                </Button>
                <Button
                  onClick={() => {
                    setCreated(undefined);
                    setMessage('');
                  }}
                >
                  {pt ? 'Fechar' : 'Dismiss'}
                </Button>
                <Button
                  onClick={() => revoke.mutate(created.id)}
                  disabled={revoke.isPending}
                >
                  {pt ? 'Revogar' : 'Revoke'}
                </Button>
              </div>
            </section>
          )}
          {message && (
            <p role="status" className="text-sm text-[--muted]">
              {message}
            </p>
          )}
          {error && (
            <p role="alert" className="text-sm text-red-400">
              {error}
            </p>
          )}
        </Card>
        <Card className="p-5">
          <h2 className="mb-3 text-base font-semibold">
            {pt ? 'Convites recentes' : 'Recent invitations'}
          </h2>
          {list.isLoading ? (
            <p role="status" className="text-sm text-[--muted]">
              {pt ? 'Carregando…' : 'Loading…'}
            </p>
          ) : list.isError ? (
            <div
              role="alert"
              className="flex flex-wrap items-center gap-2 text-sm"
            >
              {pt
                ? 'Não foi possível carregar os convites.'
                : 'Could not load invitations.'}{' '}
              <Button onClick={() => void list.refetch()}>
                {pt ? 'Tentar novamente' : 'Retry'}
              </Button>
            </div>
          ) : !list.data?.invites.length ? (
            <p className="text-sm text-[--muted]">
              {pt ? 'Nenhum convite criado ainda.' : 'No invitations yet.'}
            </p>
          ) : (
            <div className="flex flex-col divide-y">
              {list.data.invites.map((invite) => {
                const status =
                  invite.status === 'pending' && invite.expiresAt <= Date.now()
                    ? 'expired'
                    : invite.status;
                const labels = pt
                  ? { pending: 'Pendente', used: 'Usado', expired: 'Expirado' }
                  : { pending: 'Pending', used: 'Used', expired: 'Expired' };
                return (
                  <div
                    key={invite.id}
                    className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="break-all text-sm font-medium">
                        {invite.delivery === 'link'
                          ? pt
                            ? 'Link compartilhável'
                            : 'Shareable link'
                          : invite.email}
                      </div>
                      <div className="text-xs text-[--muted]">
                        {pt ? 'Criado em' : 'Created'} {fmt(invite.createdAt)} ·{' '}
                        {pt ? 'Expira em' : 'Expires'} {fmt(invite.expiresAt)} ·{' '}
                        {pt ? 'por' : 'by'} {invite.createdBy || 'admin'}
                      </div>
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="rounded bg-white/5 px-2 py-1 text-xs">
                        {labels[status]}
                      </span>
                      {status === 'pending' && (
                        <Button
                          onClick={() => revoke.mutate(invite.id)}
                          disabled={revoke.isPending}
                        >
                          {pt ? 'Revogar' : 'Revoke'}
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      </div>
    </DashboardPage>
  );
}
