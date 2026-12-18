import React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { DashboardPage } from '@/app/dashboard/dashboard-page';
import { Card } from '@aiostreams/ui/card';
import { Button } from '@aiostreams/ui/button';
import { TextInput } from '@aiostreams/ui/text-input';
import { api } from '@/lib/api';
import { formatDateTime } from '@aiostreams/ui/core/format';

interface InviteItem {
  id: string;
  email: string;
  createdBy: string;
  createdAt: number;
  expiresAt: number;
  usedAt: number | null;
  status: 'pending' | 'used' | 'expired';
}

interface InviteList {
  invites: InviteItem[];
}

export function InvitesPage() {
  const qc = useQueryClient();
  const [email, setEmail] = React.useState('');

  const list = useQuery({
    queryKey: ['dashboard', 'invites'],
    queryFn: () => api<InviteList>('/dashboard/invites'),
  });

  const create = useMutation({
    mutationFn: () => api('POST /dashboard/invites', { body: { email } }),
    onSuccess: () => {
      toast.success('Invite sent');
      setEmail('');
      qc.invalidateQueries({ queryKey: ['dashboard', 'invites'] });
    },
  });

  const revoke = useMutation({
    mutationFn: (id: string) => api(`DELETE /dashboard/invites/${id}`),
    onSuccess: () => {
      toast.success('Invite revoked');
      qc.invalidateQueries({ queryKey: ['dashboard', 'invites'] });
    },
  });

  return (
    <DashboardPage
      className="space-y-4"
      description="Invite new profiles and manage sent invites"
    >
      <div className="flex flex-col gap-4 max-w-2xl">
        <Card className="p-5 flex flex-col gap-3">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <div className="flex-1">
              <TextInput
                label="Invite a new profile by email"
                value={email}
                onValueChange={setEmail}
                type="email"
                placeholder="person@example.com"
              />
            </div>
            <Button
              intent="primary"
              onClick={() => create.mutate()}
              loading={create.isPending}
              disabled={create.isPending || !email}
            >
              Send invite
            </Button>
          </div>
          <p className="text-xs text-[--muted]">
            The invite link expires and can be used once. The invited person
            chooses their own username and password, and the profile inherits
            the sources of the configured source profile.
          </p>
        </Card>

        <Card className="p-5">
          <h2 className="text-base font-semibold mb-3">Sent invites</h2>
          {list.isLoading ? (
            <p className="text-sm text-[--muted]">Loading…</p>
          ) : !list.data?.invites.length ? (
            <p className="text-sm text-[--muted]">No invites sent yet.</p>
          ) : (
            <div className="flex flex-col divide-y">
              {list.data.invites.map((invite) => (
                <div
                  key={invite.id}
                  className="flex flex-col sm:flex-row sm:items-center gap-2 py-3"
                >
                  <div className="flex-1">
                    <div className="text-sm font-medium">{invite.email}</div>
                    <div className="text-xs text-[--muted]">
                      Created {formatDateTime(invite.createdAt)} · Expires{' '}
                      {formatDateTime(invite.expiresAt)} · by{' '}
                      {invite.createdBy || 'admin'}
                    </div>
                  </div>
                  <div className="flex items-center gap-3">
                    <span
                      className={`text-xs px-2 py-1 rounded ${
                        invite.status === 'pending'
                          ? 'bg-blue-500/10 text-blue-400'
                          : invite.status === 'used'
                            ? 'bg-green-500/10 text-green-400'
                            : 'bg-red-500/10 text-red-400'
                      }`}
                    >
                      {invite.status}
                    </span>
                    {invite.status === 'pending' ? (
                      <Button
                        onClick={() => revoke.mutate(invite.id)}
                        loading={revoke.isPending}
                      >
                        Revoke
                      </Button>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>
    </DashboardPage>
  );
}
