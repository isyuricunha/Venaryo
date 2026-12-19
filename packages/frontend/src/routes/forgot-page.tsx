import React from 'react';
import { useMutation } from '@tanstack/react-query';
import { TextInput } from '@aiostreams/ui/text-input';
import { Button } from '@aiostreams/ui/button';
import { Card } from '@aiostreams/ui/card';
import { api } from '@/lib/api';

export function ForgotPage() {
  const [email, setEmail] = React.useState('');
  const [sent, setSent] = React.useState(false);

  const request = useMutation({
    mutationFn: () => api('POST /user/forgot-password', { body: { email } }),
    onSuccess: () => setSent(true),
  });

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!email) return;
    request.mutate();
  };

  return (
    <main className="min-h-screen flex items-center justify-center px-6">
      <Card className="w-full max-w-sm p-6">
        <div className="flex flex-col items-center gap-2 mb-6">
          <img
            src="/logo.png?v=venaryo-b"
            alt="Venaryo"
            className="max-h-[60px] object-contain"
          />
          <h1 className="text-xl font-semibold">Forgot your password?</h1>
          <p className="text-sm text-[--muted] text-center">
            Enter the email on your profile and we will send a reset link.
          </p>
        </div>
        {sent ? (
          <p className="text-sm text-[--muted] text-center">
            If that email has an account, a password reset link was sent. Check
            your inbox.
          </p>
        ) : (
          <form onSubmit={submit} className="flex flex-col gap-4">
            <TextInput
              label="Email"
              id="email"
              name="email"
              type="email"
              autoComplete="email"
              value={email}
              required
              placeholder="you@example.com"
              onValueChange={setEmail}
            />
            <Button
              type="submit"
              intent="primary"
              loading={request.isPending}
              disabled={request.isPending}
              className="w-full"
            >
              Send reset link
            </Button>
          </form>
        )}
        <p className="text-sm text-center mt-4">
          <a href="/login" className="text-[--muted] underline">
            Back to sign in
          </a>
        </p>
      </Card>
    </main>
  );
}
