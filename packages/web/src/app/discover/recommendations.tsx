import { t } from '@lingui/core/macro';
import { Button } from '@aiostreams/ui/button';
import { Select } from '@aiostreams/ui/select';
import { PageBody, PageHeader } from '@/components/shell/page';
import { DiscoverRows } from '@/features/discovery/rows';
import { useSearchParam } from '@/hooks/use-search-param';
import { needsGenre, useViews } from '@/lib/jellyfin/queries';
import { useFeature } from '@/lib/jellyfin/server-info';
import { navigate, to } from '@/lib/paths';
import { recommendationMinuteLimits } from '@/lib/route-search';
import { FollowingLink } from './following';

const LIMITS = [0, ...recommendationMinuteLimits] as const;

/** A separate view: the limit applies to recommendations, not catalog pages. */
export function RecommendationsLink({
  centered = false,
}: {
  centered?: boolean;
}) {
  return useFeature('discovery') ? (
    <Button
      size="sm"
      intent="gray-subtle"
      className={centered ? 'mx-auto mt-4 flex rounded-full' : 'rounded-full'}
      onClick={() => navigate(to.recommendations)}
    >
      {t`Picked for you`}
    </Button>
  ) : null;
}

export function RecommendationsPage({ minutes }: { minutes: number }) {
  const supported = useFeature('discovery');
  const genreRequired = useFeature('genreRequired');
  const views = useViews();
  const [, setParam] = useSearchParam('minutes');
  const available = views.data?.Items ?? [];
  return (
    <PageBody>
      <PageHeader
        title={t`Picked for you`}
        actions={
          <>
            <FollowingLink />
            <Button
              size="sm"
              intent="gray-subtle"
              className="rounded-full"
              onClick={() => navigate(to.discover())}
            >
              {t`Catalog`}
            </Button>
          </>
        }
      />
      {!supported ? (
        <p className="text-[--muted]">{t`Not available`}</p>
      ) : (
        <>
          <div className="w-full max-w-xs">
            <Select
              label={t`Runtime`}
              aria-label={t`Runtime`}
              value={String(minutes)}
              className="rounded-full"
              options={LIMITS.map((limit) => ({
                value: String(limit),
                label: limit ? t`Up to ${limit} min` : t`Any length`,
              }))}
              onValueChange={(value) =>
                setParam(value === '0' ? undefined : value)
              }
            />
          </div>
          {views.isLoading ? (
            <p role="status" className="text-[--muted]">{t`Loading…`}</p>
          ) : (
            <DiscoverRows
              views={
                genreRequired
                  ? available.filter((v) => !needsGenre(v))
                  : available
              }
              minutes={minutes}
              viewsFailed={views.isError}
            />
          )}
        </>
      )}
    </PageBody>
  );
}
