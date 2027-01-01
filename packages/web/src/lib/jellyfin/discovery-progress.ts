/* eslint-disable lingui/no-unlocalized-strings -- protocol validation diagnostics */
export type DiscoveryProgress = {
  phase: 'fetching' | 'processing';
  completed: number;
  total: number;
};

const MAX_BYTES = 16 * 1024 * 1024;

/** A negotiated stream contains observations followed by one complete native
 * reply. No provisional source records ever reach the player/cache. */
export async function readDiscoveryResponse<T>(
  response: Response,
  observe: (progress: DiscoveryProgress) => void
): Promise<T> {
  let result: T | undefined;
  let doneResult = false;
  let last: DiscoveryProgress | undefined;
  await readFrames(response, (frame) => {
    if (doneResult || !frame || typeof frame !== 'object')
      throw new Error('Invalid discovery frame');
    if (
      frame.type === 'result' &&
      frame.data &&
      typeof frame.data === 'object' &&
      Array.isArray(frame.data.MediaSources) &&
      typeof frame.data.PlaySessionId === 'string'
    ) {
      result = frame.data as T;
      doneResult = true;
      return;
    }
    if (
      frame.type !== 'progress' ||
      !['fetching', 'processing'].includes(frame.phase) ||
      !Number.isSafeInteger(frame.completed) ||
      !Number.isSafeInteger(frame.total) ||
      frame.completed < 0 ||
      frame.total < frame.completed ||
      frame.total > 100_000
    )
      throw new Error('Invalid discovery progress');
    const progress: DiscoveryProgress = {
      phase: frame.phase,
      completed: frame.completed,
      total: frame.total,
    };
    if (
      last &&
      (last.total !== progress.total ||
        last.completed > progress.completed ||
        last.phase === 'processing')
    )
      return;
    last = progress;
    observe(progress);
  });
  if (!doneResult) throw new Error('Incomplete discovery response');
  return result!;
}

type Frame = Record<string, any>;

export async function readSearchResponse<T>(
  response: Response,
  preview: (data: T) => void
): Promise<T> {
  let result: T | undefined;
  let previous: { Id: string }[] = [];
  await readFrames(response, (frame) => {
    if (
      result ||
      !frame ||
      !['progress', 'result'].includes(frame.type) ||
      !Array.isArray(frame.data?.Items) ||
      !frame.data.Items.every(
        (item: { Id?: unknown }) => typeof item?.Id === 'string'
      )
    )
      throw new Error('Invalid search response');
    const items = frame.data.Items as { Id: string }[];
    // Provisional frames stay stable while catalogs arrive. The complete,
    // ranked reply can place a later exact match above early loose matches.
    // Older servers keep their previous stable ordering at completion.
    if (frame.type !== 'result' || frame.relevanceOrder !== true) {
      const rank = new Map(previous.map((item, i) => [item.Id, i]));
      items.sort(
        (a, b) => (rank.get(a.Id) ?? Infinity) - (rank.get(b.Id) ?? Infinity)
      );
    }
    if (frame.type === 'progress') {
      items.splice(48);
      frame.data.TotalRecordCount = items.length;
    }
    previous = items;
    if (frame.type === 'result') result = frame.data;
    else preview(frame.data);
  });
  if (!result) throw new Error('Incomplete search response');
  return result;
}

async function readFrames(response: Response, accept: (frame: Frame) => void) {
  const line = (text: string) => {
    if (text.trim()) accept(JSON.parse(text));
  };
  if (!response.body) throw new Error('Missing discovery response');
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_BYTES) throw new Error('Discovery response too large');
      buffer += decoder.decode(value, { stream: true });
      let end: number;
      while ((end = buffer.indexOf('\n')) !== -1) {
        line(buffer.slice(0, end));
        buffer = buffer.slice(end + 1);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) throw new Error('Incomplete discovery frame');
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/** A picker and the Play action that opened it share the same request-local
 * observation, without another network request or persisted query data. */
export function createDiscoveryTracker() {
  let current: DiscoveryProgress | undefined;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => current,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    observe: (next: DiscoveryProgress | undefined) => {
      current = next;
      for (const listener of listeners) listener();
    },
  };
}
export type DiscoveryTracker = ReturnType<typeof createDiscoveryTracker>;
