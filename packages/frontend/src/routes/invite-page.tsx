import React from 'react';
import { useLocation, useParams } from '@tanstack/react-router';
import { useQuery, useMutation } from '@tanstack/react-query';
import { TextInput } from '@aiostreams/ui/text-input';
import { PasswordInput } from '@aiostreams/ui/password-input';
import { Button } from '@aiostreams/ui/button';
import { Card } from '@aiostreams/ui/card';
import { api, APIError } from '@/lib/api';
import { inviteLocale } from '@/lib/invite-locale';

interface InviteMeta {
  email: string | null;
  expiresAt: number;
  delivery?: 'email' | 'link';
}
interface AcceptResult {
  uuid: string;
  username: string;
}

function fragmentToken(hash: string): string {
  return new URLSearchParams(hash.replace(/^#/, '')).get('token') ?? '';
}

export function InvitePage() {
  const { token: parameter } = useParams({ strict: false }) as {
    token: string;
  };
  const hash = useLocation({ select: (location) => location.hash });
  const manual = parameter === 'link';
  const token = manual ? fragmentToken(hash) : parameter;
  // A different invite is a different capability, even when the SPA route
  // and its path are unchanged. No previous form, error, or mutation state
  // may carry over through hash navigation or browser back/forward.
  return (
    <InviteForm
      key={JSON.stringify([manual, token])}
      manual={manual}
      token={token}
    />
  );
}

function InviteForm({ manual, token }: { manual: boolean; token: string }) {
  const { pt, lang } = inviteLocale();
  const mounted = React.useRef(false);
  const [initialPath] = React.useState(() => window.location.pathname);
  React.useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const isCurrentInvite = () =>
    mounted.current &&
    window.location.pathname === initialPath &&
    (!manual || fragmentToken(window.location.hash) === token);
  const validManual = !manual || /^[A-Za-z0-9_-]{43}$/.test(token);
  const meta = useQuery({
    queryKey: ['invite', manual ? 'link' : 'email', token],
    queryFn: ({ signal }) =>
      manual
        ? api<InviteMeta>('POST /user/invite-link/check', {
            body: { token },
            cache: 'no-store',
            signal,
          })
        : api<InviteMeta>(`/user/invite/${encodeURIComponent(token)}`, {
            cache: 'no-store',
            signal,
          }),
    enabled: validManual,
    retry: false,
    gcTime: 0,
    staleTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  const [username, setUsername] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [confirm, setConfirm] = React.useState('');
  const [formError, setFormError] = React.useState('');
  const acceptLock = React.useRef(false);
  const accept = useMutation({
    gcTime: 0,
    mutationFn: () =>
      manual
        ? api<AcceptResult>('POST /user/invite-link/accept', {
            body: { token, username, password },
            cache: 'no-store',
          })
        : api<AcceptResult>(
            `POST /user/invite/${encodeURIComponent(token)}/accept`,
            { body: { username, password }, cache: 'no-store' }
          ),
    onSuccess: () => {
      // Remove the capability from this history entry on successful use.
      // An acceptance already in flight may have succeeded server-side
      // after navigating away. It must not redirect the next invitation.
      if (isCurrentInvite())
        window.location.replace('/jellyfin/web/index.html');
    },
    onSettled: () => {
      acceptLock.current = false;
    },
  });

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (
      !isCurrentInvite() ||
      !username ||
      !password ||
      acceptLock.current ||
      accept.isPending ||
      accept.isSuccess
    )
      return;
    if (password !== confirm) {
      setFormError(pt ? 'As senhas não coincidem.' : 'Passwords do not match.');
      return;
    }
    setFormError('');
    acceptLock.current = true;
    accept.mutate();
  };
  const error =
    formError ||
    (accept.error instanceof APIError
      ? accept.error.is('INVALID_TOKEN')
        ? pt
          ? 'Convite indisponível. Peça um novo link ao administrador.'
          : 'This invite is unavailable. Ask the owner for a new link.'
        : accept.error.is('USERNAME_TAKEN')
          ? pt
            ? 'Esse nome de usuário já está em uso.'
            : 'That username is already taken.'
          : accept.error.is('RATE_LIMIT_EXCEEDED')
            ? pt
              ? 'Muitas tentativas. Aguarde um pouco.'
              : 'Too many attempts. Please try again later.'
            : pt
              ? 'Não foi possível criar o perfil. Tente novamente.'
              : 'Could not create the profile. Try again.'
      : accept.error
        ? pt
          ? 'Não foi possível criar o perfil. Tente novamente.'
          : 'Could not create the profile. Try again.'
        : '');
  const unavailable =
    !validManual ||
    (meta.error instanceof APIError && meta.error.is('INVALID_TOKEN'));

  return (
    <main
      lang={lang}
      translate="no"
      className="flex min-h-[100dvh] items-center justify-center px-4 py-8"
    >
      <Card className="w-full max-w-sm p-6">
        <div className="mb-6 flex flex-col items-center gap-3">
          <img
            src="/logo.png?v=venaryo-b"
            alt="Venaryo"
            className="max-h-[60px] object-contain"
          />
        </div>
        {validManual && meta.isLoading ? (
          <p role="status">
            {pt ? 'Verificando seu convite…' : 'Checking your invite…'}
          </p>
        ) : unavailable ? (
          <>
            <h1 className="mb-2 text-lg font-semibold">
              {pt ? 'Convite indisponível' : 'Invite unavailable'}
            </h1>
            <p className="text-sm text-[--muted]">
              {pt
                ? 'O link é inválido, expirou ou já foi utilizado. Peça um novo ao administrador.'
                : 'This invite link is invalid, expired, or already used. Ask the instance owner for a new one.'}
            </p>
          </>
        ) : meta.isError || !meta.data ? (
          <div className="flex flex-col gap-3">
            <h1 className="text-lg font-semibold">
              {pt
                ? 'Não foi possível verificar o convite'
                : 'Could not check your invite'}
            </h1>
            <p role="alert" className="text-sm text-[--muted]">
              {pt
                ? 'Confira sua conexão e tente novamente.'
                : 'Check your connection and try again.'}
            </p>
            <Button onClick={() => void meta.refetch()}>
              {pt ? 'Tentar novamente' : 'Retry'}
            </Button>
          </div>
        ) : (
          <>
            <div className="mb-5 flex flex-col items-center gap-2">
              <h1 className="text-xl font-semibold">
                {pt ? 'Crie seu perfil' : 'Create your profile'}
              </h1>
              {manual ? (
                <p className="text-center text-sm text-[--muted]">
                  {pt
                    ? 'Você recebeu um convite para o Venaryo! Escolha seu usuário e senha. Não precisa de e-mail.'
                    : 'You have been invited to Venaryo! Choose a username and password. No email is required.'}
                </p>
              ) : (
                <p className="max-w-full break-words text-center text-sm text-[--muted]">
                  <span>{pt ? 'Convite para' : 'Invited for'} </span>
                  <strong>{meta.data.email}</strong>
                  <span>
                    .{' '}
                    {pt
                      ? 'Escolha seu usuário e senha.'
                      : 'Choose a username and password for sign-in.'}
                  </span>
                </p>
              )}
              {manual && (
                <p className="text-center text-xs text-[--muted]">
                  {pt
                    ? 'Guarde sua senha: não haverá recuperação por e-mail nesta conta.'
                    : 'Keep your password safe: email recovery is not available for this account.'}
                </p>
              )}
            </div>
            <form onSubmit={submit} className="flex flex-col gap-4">
              <TextInput
                label={pt ? 'Nome de usuário' : 'Username'}
                id="username"
                name="username"
                minLength={2}
                maxLength={64}
                pattern="[a-z0-9][a-z0-9._\\-]{0,62}[a-z0-9]"
                title={
                  pt
                    ? 'Use de 2 a 64 letras, números, pontos, hífens ou sublinhados. Comece e termine com letra ou número.'
                    : 'Use 2–64 letters, digits, dots, dashes or underscores. Start and end with a letter or number.'
                }
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                value={username}
                required
                placeholder={
                  pt ? 'Escolha um nome de usuário' : 'Choose a username'
                }
                onValueChange={(value) => setUsername(value.toLowerCase())}
              />
              <PasswordInput
                label={pt ? 'Senha' : 'Password'}
                id="password"
                name="password"
                minLength={6}
                maxLength={255}
                autoComplete="new-password"
                value={password}
                required
                placeholder={
                  pt ? 'Pelo menos 6 caracteres' : 'At least 6 characters'
                }
                onValueChange={setPassword}
              />
              <PasswordInput
                label={pt ? 'Confirme a senha' : 'Confirm password'}
                id="confirm"
                name="confirm"
                autoComplete="new-password"
                value={confirm}
                required
                placeholder={pt ? 'Repita sua senha' : 'Repeat the password'}
                onValueChange={setConfirm}
              />
              {error && (
                <p role="alert" className="text-sm text-red-400">
                  {error}
                </p>
              )}
              <Button
                type="submit"
                intent="primary"
                loading={accept.isPending}
                disabled={accept.isPending || accept.isSuccess}
                className="w-full"
              >
                <span>{pt ? 'Criar perfil' : 'Create profile'}</span>
              </Button>
            </form>
          </>
        )}
      </Card>
    </main>
  );
}
