import React from 'react';
import { useQuery } from '@tanstack/react-query';
import { BiChevronLeft, BiChevronRight, BiRefresh } from 'react-icons/bi';
import { Button } from '@aiostreams/ui/button';
import { Card } from '@aiostreams/ui/card';
import { api } from '@/lib/api';

type Cursor = { at: number; id: string };
type Item = {
  id: string;
  kind: string;
  channel: string;
  state: string;
  at: number;
  finishedAt: number | null;
  count: number;
  httpStatus: number | null;
  attempt: number | null;
  retryAfterMs: number | null;
  nextAction: string | null;
  nextAt: number | null;
  availableAt: number | null;
  expiresAt: number | null;
};
type History = {
  items: Item[];
  next: Cursor | null;
  counts: Record<string, number>;
  pending: {
    total: number;
    due: number;
    oldest: number | null;
    nextAt: number | null;
  };
  retainedReads: { notices: number; episodes: number };
  retentionDays: number;
  retentionRows: number;
  writeFailures: number;
  observer: {
    pending: number;
    dropped: number;
    failed: number;
    capacity: number;
  };
  generatedAt: number;
};
type TextPair = readonly [string, string];
const kinds: Record<string, TextPair> = {
  catalog: ['Catalog', 'Catálogo'],
  episode: ['Episode', 'Episódio'],
  notice: ['Announcement', 'Aviso'],
};
const channels: Record<string, TextPair> = {
  webhook: ['Discord webhook', 'Webhook do Discord'],
  inbox: ['Inbox', 'Caixa de avisos'],
  device: ['Device feed', 'Feed do dispositivo'],
};
const states: Record<string, TextPair> = {
  attempted: ['Attempt; no outcome', 'Tentativa sem desfecho'],
  accepted: ['HTTP accepted; no receipt', 'HTTP aceito, sem recibo'],
  confirmed: ['Discord receipt confirmed', 'Recibo do Discord confirmado'],
  ambiguous: ['Outcome uncertain', 'Resultado incerto'],
  rate_limited: ['Rate limited', 'Limite de requisições'],
  error: ['Error', 'Erro'],
  published: ['Publication recorded', 'Publicação registrada'],
  withdrawn: ['Withdrawn', 'Retirado'],
  read: ['Inbox read recorded', 'Leitura registrada'],
  feed_written: ['Feed response written', 'Resposta do feed enviada'],
  queued: ['Queued', 'Enfileirado'],
};
const actions: Record<string, TextPair> = {
  retry_scheduled: ['Retry scheduled', 'Nova tentativa agendada'],
  next_check: ['Retry on next check', 'Nova tentativa na próxima verificação'],
  abandoned: ['No further retry', 'Sem novas tentativas'],
};
export function useHistoryLabels() {
  const pt =
    typeof navigator !== 'undefined' &&
    typeof document !== 'undefined' &&
    (document.documentElement.lang.toLowerCase().startsWith('pt') ||
      navigator.language.toLowerCase().startsWith('pt'));
  return (en: string, br: string) => (pt ? br : en);
}
export function NotificationHistory() {
  const tr = useHistoryLabels();
  const [days, setDays] = React.useState('7');
  const [kind, setKind] = React.useState('');
  const [channel, setChannel] = React.useState('');
  const [state, setState] = React.useState('');
  const [cursors, setCursors] = React.useState<(Cursor | null)[]>([null]);
  const cursor = cursors.at(-1);
  const q = new URLSearchParams({ days, limit: '25' });
  if (kind) q.set('kind', kind);
  if (channel) q.set('channel', channel);
  if (state) q.set('state', state);
  if (cursor) {
    q.set('beforeAt', String(cursor.at));
    q.set('beforeId', cursor.id);
  }
  const filter = q.toString();
  const query = useQuery({
    queryKey: ['dashboard', 'notification-history', filter],
    queryFn: ({ signal }) =>
      api<History>(`/dashboard/notification-history?${filter}`, { signal }),
    staleTime: 15_000,
    retry: false,
  });
  const data = query.data;
  const format = (at: number | null) => {
    if (at === null) return '—';
    return new Intl.DateTimeFormat(tr('en', 'pt-BR'), {
      dateStyle: 'medium',
      timeStyle: 'medium',
    }).format(at);
  };
  const label = (labels: Record<string, TextPair>, value: string) =>
    labels[value] ? tr(...labels[value]) : value;
  const options = (labels: Record<string, TextPair>) =>
    Object.entries(labels).map(([k, v]) => (
      <option key={k} value={k}>
        {tr(...v)}
      </option>
    ));
  const control = (value: string, set: (v: string) => void) => ({
    value,
    onChange: (e: React.ChangeEvent<HTMLSelectElement>) => {
      set(e.target.value);
      setCursors([null]);
    },
  });
  const selectStyle =
    'mt-1 w-full min-w-0 rounded-lg border border-[--border] bg-[--background] px-3 py-2 text-sm';
  return (
    <section
      className="space-y-4"
      aria-label={tr('Notification history', 'Histórico de notificações')}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-xl font-semibold">
            {tr('Notification history', 'Histórico de notificações')}
          </h2>
          <p className="text-sm text-[--muted]">
            {tr(
              'Operational evidence only. No message content, recipients or webhook credentials are stored.',
              'Somente evidências operacionais. Nenhum conteúdo, destinatário ou credencial de webhook é armazenado.'
            )}
          </p>
        </div>
        <Button
          intent="gray-basic"
          leftIcon={<BiRefresh aria-hidden />}
          disabled={query.isFetching}
          onClick={() => query.refetch()}
        >
          {tr('Refresh', 'Atualizar')}
        </Button>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className="text-sm">
          {tr('Period', 'Período')}
          <select
            className={selectStyle}
            aria-label={tr('Period', 'Período')}
            {...control(days, setDays)}
          >
            <option value="1">{tr('24 hours', '24 horas')}</option>
            <option value="7">{tr('7 days', '7 dias')}</option>
            <option value="30">{tr('30 days', '30 dias')}</option>
          </select>
        </label>
        <label className="text-sm">
          {tr('Type', 'Tipo')}
          <select
            className={selectStyle}
            aria-label={tr('Type', 'Tipo')}
            {...control(kind, setKind)}
          >
            <option value="">{tr('All', 'Todos')}</option>
            {options(kinds)}
          </select>
        </label>
        <label className="text-sm">
          {tr('Channel', 'Canal')}
          <select
            className={selectStyle}
            aria-label={tr('Channel', 'Canal')}
            {...control(channel, setChannel)}
          >
            <option value="">{tr('All', 'Todos')}</option>
            {options(channels)}
          </select>
        </label>
        <label className="text-sm">
          {tr('Evidence', 'Evidência')}
          <select
            className={selectStyle}
            aria-label={tr('Evidence', 'Evidência')}
            {...control(state, setState)}
          >
            <option value="">{tr('All', 'Todas')}</option>
            {options(states)}
          </select>
        </label>
      </div>
      {query.isError && (
        <p role="alert" className="rounded-lg border border-red-500/40 p-3">
          {tr(
            'Could not load notification history. Try refreshing.',
            'Não foi possível carregar o histórico. Tente atualizar.'
          )}
        </p>
      )}
      {query.isPending && !query.isError && (
        <p role="status">{tr('Loading history…', 'Carregando histórico…')}</p>
      )}
      {data && (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <Card className="space-y-1 p-4">
              <div className="text-sm text-[--muted]">
                {tr(
                  'Recorded events (filtered)',
                  'Eventos registrados (filtrados)'
                )}
              </div>
              <div className="text-2xl font-semibold">
                {Object.values(data.counts).reduce((n, c) => n + c, 0)}
              </div>
              <div className="text-xs">
                {data.counts.confirmed ?? 0}{' '}
                {tr('Discord receipts', 'recibos do Discord')} ·{' '}
                {data.counts.accepted ?? 0} {tr('HTTP only', 'somente HTTP')}
              </div>
            </Card>
            <Card className="space-y-1 p-4">
              <div className="text-sm text-[--muted]">
                {tr(
                  'Live episode webhook queue',
                  'Fila atual de webhooks de episódios'
                )}
              </div>
              <div className="text-2xl font-semibold">{data.pending.total}</div>
              <div className="text-xs">
                {data.pending.due} {tr('due now', 'prontos para tentativa')} ·{' '}
                {tr('Next', 'Próxima')}: {format(data.pending.nextAt)}
              </div>
              {data.pending.oldest !== null && (
                <div className="text-xs">
                  {tr('Oldest created', 'Mais antigo criado')}:{' '}
                  {format(data.pending.oldest)}
                </div>
              )}
            </Card>
            <Card className="space-y-1 p-4">
              <div className="text-sm text-[--muted]">
                {tr('Retained read receipts', 'Leituras retidas na base')}
              </div>
              <div className="text-2xl font-semibold">
                {data.retainedReads.notices + data.retainedReads.episodes}
              </div>
              <div className="text-xs">
                {data.retainedReads.notices}{' '}
                {tr('notices read in period', 'avisos lidos no período')} ·{' '}
                {data.retainedReads.episodes}{' '}
                {tr(
                  'episodes created in period and marked read',
                  'episódios criados no período e marcados como lidos'
                )}
              </div>
            </Card>
          </div>
          <p className="rounded-lg border border-[--border] px-3 py-2 text-xs">
            {tr(
              'Webhook receipts confirm a Discord message, not a person reading it. Device feed entries prove only that this server finished an HTTP response. Device display and push delivery are not measured. History begins when this feature is installed, retains up to 30 days with an approximate 50,000-event storage cap, and never resends entries.',
              'Recibos de webhook confirmam uma mensagem no Discord, não uma leitura. Registros do feed provam apenas que o servidor concluiu uma resposta HTTP. A exibição e entrega push no dispositivo não são medidas. O histórico começa após a instalação, mantém até 30 dias com limite aproximado de 50 mil eventos e nunca reenvia registros.'
            )}
          </p>
          {data.observer.pending > 0 && (
            <p className="text-xs text-[--muted]">
              {tr(
                'History records waiting to be written',
                'Registros de histórico aguardando gravação'
              )}
              : {data.observer.pending}
            </p>
          )}
          {(data.writeFailures > 0 ||
            data.observer.dropped > 0 ||
            data.observer.failed > 0) && (
            <p
              role="alert"
              className="rounded-lg border border-amber-500/40 p-3 text-sm"
            >
              {tr(
                'Some history writes failed since server start; delivery was not interrupted.',
                'Alguns registros de histórico falharam desde a inicialização; o envio não foi interrompido.'
              )}{' '}
              {tr('Queue drops', 'Descartes por fila cheia')}:{' '}
              {data.observer.dropped}
              {' · '}
              {tr('Failed writes', 'Falhas de gravação')}:{' '}
              {data.writeFailures + data.observer.failed}
            </p>
          )}
          {data.items.length === 0 ? (
            <Card className="p-6 text-center text-sm text-[--muted]">
              {tr(
                'No recorded notifications for these filters.',
                'Nenhuma notificação registrada para esses filtros.'
              )}
            </Card>
          ) : (
            <div
              className="grid gap-2"
              role="list"
              aria-label={tr('Notification events', 'Eventos de notificação')}
            >
              {data.items.map((item) => (
                <Card
                  key={item.id}
                  role="listitem"
                  className="grid gap-2 p-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-center"
                >
                  <div className="min-w-0 break-words">
                    <p className="font-medium">{label(states, item.state)}</p>
                    <p className="text-xs text-[--muted]">
                      {label(kinds, item.kind)} ·{' '}
                      {label(channels, item.channel)}
                    </p>
                  </div>
                  <div className="min-w-0 break-words text-xs">
                    {item.count}{' '}
                    {item.count === 1
                      ? tr('item in event', 'item no evento')
                      : tr('items in event', 'itens no evento')}
                    {item.httpStatus !== null && ' · HTTP ' + item.httpStatus}
                    {item.attempt !== null &&
                      ' · ' + tr('Attempt', 'Tentativa') + ' ' + item.attempt}
                    {item.retryAfterMs !== null && (
                      <p>
                        {tr('Retry-After', 'Tempo solicitado para retry')}:{' '}
                        {Math.ceil(item.retryAfterMs / 1000)}s
                      </p>
                    )}
                    {item.nextAction && (
                      <p>
                        {label(actions, item.nextAction)}
                        {item.nextAt !== null
                          ? ' · ' + format(item.nextAt)
                          : ''}
                      </p>
                    )}
                    {item.availableAt !== null && (
                      <p>
                        {tr('Scheduled for', 'Início programado')}:{' '}
                        {format(item.availableAt)}
                      </p>
                    )}
                    {item.expiresAt !== null && (
                      <p>
                        {item.expiresAt <= data.generatedAt
                          ? tr(
                              'Recorded expiry passed',
                              'Prazo de validade registrado já passou'
                            )
                          : tr('Expires', 'Expira')}
                        : {format(item.expiresAt)}
                      </p>
                    )}
                  </div>
                  <div className="text-xs text-[--muted] sm:text-right">
                    <time dateTime={new Date(item.at).toISOString()}>
                      {format(item.at)}
                    </time>
                    {item.finishedAt !== null &&
                      item.finishedAt !== item.at && (
                        <div>
                          {tr('Finished', 'Fim')}: {format(item.finishedAt)}
                        </div>
                      )}
                  </div>
                </Card>
              ))}
            </div>
          )}
          <nav
            className="flex flex-wrap justify-between gap-2"
            aria-label={tr('History pages', 'Páginas do histórico')}
          >
            <Button
              intent="gray-basic"
              disabled={cursors.length <= 1}
              leftIcon={<BiChevronLeft aria-hidden />}
              onClick={() => setCursors((v) => v.slice(0, -1))}
            >
              {tr('Previous', 'Anterior')}
            </Button>
            <span aria-live="polite" className="self-center text-sm">
              {tr('Page', 'Página')} {cursors.length}
            </span>
            <Button
              intent="gray-basic"
              disabled={!data.next}
              rightIcon={<BiChevronRight aria-hidden />}
              onClick={() => data.next && setCursors((v) => [...v, data.next])}
            >
              {tr('Next', 'Próxima')}
            </Button>
          </nav>
        </>
      )}
    </section>
  );
}
