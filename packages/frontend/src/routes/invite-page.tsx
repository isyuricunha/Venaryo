import React from 'react';
import { useParams } from '@tanstack/react-router';
import { useQuery, useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import { TextInput } from '@aiostreams/ui/text-input';
import { PasswordInput } from '@aiostreams/ui/password-input';
import { Button } from '@aiostreams/ui/button';
import { Card } from '@aiostreams/ui/card';
import { api, APIError } from '@/lib/api';

interface InviteMeta {
  email: string;
  expiresAt: number;
}

interface AcceptResult {
  uuid: string;
  username: string;
}

export function InvitePage() {
  const { token } = useParams({ strict: false }) as { token: string };

  const meta = useQuery({
    queryKey: ['invite', token],
    queryFn: () => api<InviteMeta>(`/user/invite/${encodeURIComponent(token)}`),
    retry: false,
    staleTime: 0,
  });

  const [username, setUsername] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [confirm, setConfirm] = React.useState('');

  const accept = useMutation({
    mutationFn: () =>
      api<AcceptResult>(
        `POST /user/invite/${encodeURIComponent(token)}/accept`,
        { body: { username, password } }
      ),
    onSuccess: () => {
      toast.success('Profile created. You can sign in now.');
      window.location.replace('/jellyfin/web/index.html');
    },
    onError: (err) => {
      if (err instanceof APIError && err.is('USERNAME_TAKEN')) {
        toast.error('That username is already taken');
      } else if (err instanceof APIError && err.is('RATE_LIMIT_EXCEEDED')) {
        toast.error('Too many attempts. Please try again later.');
      } else {
        toast.error(
          err instanceof Error ? err.message : 'Could not create the profile'
        );
      }
    },
  });

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!username || !password) return;
    if (password !== confirm) {
      toast.error('Passwords do not match');
      return;
    }
    accept.mutate();
  };

  if (meta.isLoading) {
    return (
      <main className="min-h-screen flex items-center justify-center px-6">
        <Card className="w-full max-w-sm p-6">Checking your invite…</Card>
      </main>
    );
  }

  if (meta.isError || !meta.data) {
    return (
      <main className="min-h-screen flex items-center justify-center px-6">
        <Card className="w-full max-w-sm p-6">
          <h1 className="text-lg font-semibold mb-2">Invite unavailable</h1>
          <p className="text-sm text-[--muted]">
            This invite link is invalid, expired, or already used. Ask the
            instance owner for a new one.
          </p>
        </Card>
      </main>
    );
  }

  const error =
    accept.error instanceof APIError
      ? accept.error.message
      : accept.error
        ? 'Could not create the profile. Try again.'
        : null;

  return (
    <main className="min-h-screen flex items-center justify-center px-6">
      <Card className="w-full max-w-sm p-6">
        <div className="flex flex-col items-center gap-2 mb-6">
          <img
            src="/logo.png?v=venaryo-b"
            alt="Venaryo"
            className="max-h-[60px] object-contain"
          />
          <h1 className="text-xl font-semibold">Create your profile</h1>
          <p className="text-sm text-[--muted] text-center">
            Invited for <strong>{meta.data.email}</strong>. Choose a username
            and password for sign-in.
          </p>
        </div>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <TextInput
            label="Username"
            id="username"
            name="username"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            value={username}
            required
            placeholder="Choose a username"
            onValueChange={setUsername}
          />
          <PasswordInput
            label="Password"
            id="password"
            name="password"
            value={password}
            required
            placeholder="At least 6 characters"
            onValueChange={setPassword}
          />
          <PasswordInput
            label="Confirm password"
            id="confirm"
            name="confirm"
            value={confirm}
            required
            placeholder="Repeat the password"
            onValueChange={setConfirm}
          />
          {error ? <p className="text-sm text-red-400">{error}</p> : null}
          <Button
            type="submit"
            intent="primary"
            loading={accept.isPending}
            disabled={accept.isPending}
            className="w-full"
          >
            Create profile
          </Button>
        </form>
      </Card>
    </main>
  );
}
