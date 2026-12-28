import { expect, it, vi } from 'vitest';
import { buildEmbeds, type Card } from './catalog-embeds.js';
import { sendDigest } from './catalog-digest.js';

const now = Date.UTC(2026, 0, 12, 16, 45);
const hook =
  'https://discord.com/api/webhooks/123456789012345678/' + 'x'.repeat(60);
const categories = [
  'Filmes',
  'Séries',
  'Animes',
  'Episódios',
  'Episódios de anime',
] as const;
const labels: Record<Card['category'], RegExp> = {
  Filmes: /filme/i,
  Séries: /série/i,
  Animes: /anime/i,
  Episódios: /episódio/i,
  'Episódios de anime': /anime/i,
};
const id = (i: number) => String(i).padStart(3, '0');
function card(i: number): Card {
  return {
    title: 'Título ' + id(i),
    category: categories[i % categories.length],
    link:
      'https://example.org/jellyfin/web/#/item/a1' +
      i.toString(16).padStart(30, '0'),
    poster: 'https://image.tmdb.org/t/p/w185/' + i + '.jpg',
    backdrop: 'https://image.tmdb.org/t/p/w1280/' + i + '.jpg',
    released: now - i * 1000,
  };
}
const cards = (n: number) => Array.from({ length: n }, (_, i) => card(i));

type WireEmbed = {
  title?: string;
  description?: string;
  url?: string;
  image?: { url: string };
  thumbnail?: { url: string };
  author?: { name: string };
  footer?: { text: string };
  timestamp?: string;
  fields?: { name: string; value: string }[];
};
function visible(e: WireEmbed) {
  return [
    e.title,
    e.description,
    e.author?.name,
    e.footer?.text,
    ...(e.fields ?? []).flatMap((f) => [f.name, f.value]),
  ]
    .filter((s): s is string => typeof s === 'string')
    .join('\n');
}

// Discord caps text across the whole message, not separately for each embed.
// Check each field as well; an embed can violate a field limit below 6000 total.
function checkDiscordLimits(embeds: WireEmbed[]) {
  expect(embeds.length).toBeLessThanOrEqual(10);
  let length = 0;
  for (const e of embeds) {
    expect(e.fields?.length ?? 0).toBeLessThanOrEqual(25);
    const parts: [string | undefined, number][] = [
      [e.title, 256],
      [e.description, 4096],
      [e.author?.name, 256],
      [e.footer?.text, 2048],
      ...(e.fields ?? []).flatMap((f): [string, number][] => [
        [f.name, 256],
        [f.value, 1024],
      ]),
    ];
    for (const [s, max] of parts) {
      if (s === undefined) continue;
      expect(s.trim().length).toBeGreaterThan(0);
      expect(s.length).toBeLessThanOrEqual(max);
      expect(s).not.toMatch(/[\uD800-\uDFFF]/u);
      length += s.length;
    }
  }
  expect(length).toBeLessThanOrEqual(6000);
}
function checkEnvelope(embeds: WireEmbed[]) {
  checkDiscordLimits(embeds);
  expect(embeds.filter((e) => e.author !== undefined)).toHaveLength(1);
  expect(embeds.filter((e) => e.footer !== undefined)).toHaveLength(1);
  expect(embeds.filter((e) => e.timestamp !== undefined)).toHaveLength(1);
  expect(embeds[0].author?.name).toMatch(/novidades|24 horas/i);
  expect(embeds.at(-1)?.timestamp).toBe(new Date(now).toISOString());
}

it('does not produce a message for an empty digest', async () => {
  const request = vi.fn<typeof fetch>();
  expect(buildEmbeds([], false, now)).toEqual([]);
  expect(await sendDigest(hook, [], request)).toBeUndefined();
  expect(request).not.toHaveBeenCalled();
});

it.each([1, 7, 10])(
  'gives all %i items equal, individually identifiable cards',
  (count) => {
    const input = cards(count).reverse();
    const embeds = buildEmbeds(input, true, now);
    expect(embeds).toHaveLength(count);
    checkEnvelope(embeds);
    for (const [i, e] of embeds.entries()) {
      const item = card(i);
      expect(e.title).toContain(item.title);
      expect(visible(e)).toMatch(labels[item.category]);
      expect(e.url).toBe(item.link);
      expect(e.thumbnail?.url).toBe(item.poster);
      expect((e as WireEmbed).image).toBeUndefined();
    }
    expect(input.map((c) => c.title)).toEqual(
      cards(count)
        .reverse()
        .map((c) => c.title)
    );
  }
);

it('labels a real episode name without repeating a generic numbered subtitle', () => {
  const show = {
    ...card(1),
    title: 'Exemplo · S22E151',
    category: 'Episódios' as const,
  };
  for (const subtitle of ['Episódio 151', 'Episode 151', 'S22E151']) {
    const e = buildEmbeds([{ ...show, subtitle }], false, now)[0];
    // The UI can expand S22E151 into a readable slot, but an upstream
    // subtitle like "Episode 151" must not append the same number again.
    expect(visible(e).match(/151/g)).toHaveLength(1);
    expect(visible(e)).toMatch(/Episódio/i);
    expect(visible(e)).toMatch(/151/);
  }
  const e = buildEmbeds(
    [{ ...show, subtitle: 'O último bonde' }],
    false,
    now
  )[0];
  expect(visible(e)).toContain('O último bonde');
});

it('preserves source order at equal release times', () => {
  const items = [card(6), card(2), card(4)].map((c) => ({
    ...c,
    released: now,
  }));
  expect(buildEmbeds(items, false, now).map((e) => e.url)).toEqual(
    items.map((c) => c.link)
  );
});

it('keeps both episodes visible when the catalog only provides their shared series link', () => {
  const items = [card(3), card(4)].map((c, i) => ({
    ...c,
    title: 'Exemplo · S1E' + (i + 1),
    category: 'Episódios' as const,
    link: card(0).link!,
  }));
  const embeds = buildEmbeds(items, false, now);
  expect(embeds).toHaveLength(2);
  // Discord only displays the first embed carrying a given URL.
  const urls = embeds.map((e) => e.url).filter(Boolean);
  expect(new Set(urls).size).toBe(urls.length);
  for (const [i, e] of embeds.entries()) {
    expect(visible(e)).toMatch(
      new RegExp('(?:S1E|Episódio )' + (i + 1) + '(?![0-9])', 'i')
    );
    expect([e.url, e.description].join(' ')).toContain(items[i].link);
  }
});

it('groups overflow by category and counts only items actually absent from the message', () => {
  for (const size of [11, 300]) {
    const input = cards(size);
    const embeds = buildEmbeds(input, true, now);
    checkEnvelope(embeds);
    const seen = new Set<string>();
    for (const e of embeds) {
      const matches = [...visible(e).matchAll(/Título (\d{3})/g)].map(
        (m) => m[1]
      );
      expect(matches.length).toBeGreaterThan(0);
      const present = matches.map((s) => input[Number(s)]);
      expect(new Set(present.map((x) => x.category)).size).toBe(1);
      expect(visible(e)).toMatch(labels[present[0].category]);
      const values = matches.map(Number);
      expect(values).toEqual([...values].sort((a, b) => a - b));
      for (const s of matches) {
        expect(seen.has(s)).toBe(false);
        seen.add(s);
      }
    }
    expect(new Set([...seen].map((s) => input[Number(s)].category))).toEqual(
      new Set(categories)
    );
    const footer = embeds.at(-1)?.footer?.text ?? '';
    const more = Number(footer.match(/mais\s+(\d+)/i)?.[1] ?? 0);
    expect(seen.size + more).toBe(size);
    if (size === 11) expect(more).toBe(0);
    else expect(more).toBeGreaterThan(0);
  }
});

it('keeps missing or rejected artwork out and makes sanitized titles renderable', () => {
  const input = [
    { ...card(0), title: '[]{}', poster: undefined },
    {
      ...card(1),
      title: '@everyone [nome](https://untrusted.invalid/x)',
      poster: 'https://cdn.invalid/public.jpg',
    },
    {
      ...card(2),
      subtitle: '@here https://untrusted.invalid/x',
      poster: 'https://image.tmdb.org/file.jpg?token=fixture',
    },
    {
      ...card(3),
      poster: 'https://image.tmdb.org@untrusted.invalid/private.png',
    },
    { ...card(4), poster: 'http://image.tmdb.org/file.webp' },
  ].map((c) => ({ ...c, link: 'https://untrusted.invalid/p/opaque' }));
  const embeds = buildEmbeds(input, false, now);
  checkEnvelope(embeds);
  expect(embeds).toHaveLength(input.length);
  for (const e of embeds) {
    expect(e.title?.trim()).toBeTruthy();
    expect(e.thumbnail).toBeUndefined();
    expect((e as WireEmbed).image).toBeUndefined();
    expect(e.url).toBeUndefined();
  }
  expect(JSON.stringify(embeds)).not.toMatch(
    /@everyone|@here|untrusted\.invalid|token=|private\.png/i
  );
});

it.each([10, 11, 300])(
  'counts full outbound embed text for %i long multilingual items',
  (count) => {
    const input = cards(count).map((c, i) => ({
      ...c,
      title: 'Título ' + id(i) + ' ' + '𐐀ã'.repeat(300),
      subtitle: 'Legítimo ' + '𐐀𐐀a'.repeat(200),
      link: card(i % 2).link,
    }));
    const embeds = buildEmbeds(input, true, now);
    checkEnvelope(embeds);
    expect(embeds.length).toBeGreaterThan(0);
  }
);

it('posts one mention-safe, receipt-confirmed message for a seven-item discovery', async () => {
  const input = cards(7);
  const send = vi.fn<typeof fetch>(async () =>
    Response.json({ id: 'confirmed', embeds: input.map(() => ({})) })
  );
  const entries = input.map((c) => ({
    id: c.title,
    line: c.title,
    card: () => c,
  }));
  await expect(sendDigest(hook, entries, send, true)).resolves.toEqual({
    confirmed: true,
    embeds: 7,
  });
  expect(send).toHaveBeenCalledTimes(1);
  const [endpoint, options] = send.mock.calls[0];
  expect(endpoint).toBe(hook + '?wait=true');
  expect(options).toMatchObject({ method: 'POST', redirect: 'error' });
  const payload = JSON.parse(String(options?.body));
  expect(payload.allowed_mentions).toEqual({ parse: [] });
  expect(payload.content).toBeUndefined();
  expect(payload.embeds).toHaveLength(7);
  checkDiscordLimits(payload.embeds);
});

it('retains rate-limit and global cooldown evidence without retrying or leaking the destination', async () => {
  const send = vi.fn<typeof fetch>(async () =>
    Response.json(
      { retry_after: 1.5, global: true },
      { status: 429, headers: { 'retry-after': '3' } }
    )
  );
  const result = sendDigest(hook, ['test'], send);
  await expect(result).rejects.toMatchObject({
    status: 429,
    retryAfterMs: 3000,
    global: true,
    message: 'Discord HTTP 429',
  });
  expect(send).toHaveBeenCalledTimes(1);
});

it('sorts finite release times before missing or invalid catalog dates without inventing premieres', () => {
  const input = [
    { ...card(1), released: undefined },
    { ...card(2), released: now - 3000 },
    { ...card(3), released: Number.NaN },
    { ...card(4), released: now - 1000 },
    { ...card(5), released: now - 1000 },
  ];
  const embeds = buildEmbeds(input, false, now);
  expect(embeds.map((e) => e.url)).toEqual(
    [4, 5, 2, 1, 3].map((i) => card(i).link)
  );
  expect(embeds.map(visible).join(' ')).not.toMatch(
    /estreou|estreia confirmada|disponível para reproduzir/i
  );
});

it('identifies an absolute anime episode without inventing season one', () => {
  const [e] = buildEmbeds(
    [
      {
        ...card(6),
        title: 'Exemplo · EP 42',
        category: 'Episódios de anime',
        subtitle: 'Visita ao porto',
      },
    ],
    false,
    now
  );
  const text = visible(e);
  expect(text).toContain('Exemplo');
  expect(text).toMatch(/anime/i);
  expect(text).toMatch(/(?:episódio|ep\.?)\s*42/i);
  expect(text).not.toMatch(/temporada|S1E/i);
  expect(text).toContain('Visita ao porto');
});

it('retains a personal episode notification body and its specific player link', async () => {
  // The episode-delivery worker supplies no artwork or released date.
  const link = 'https://example.org/jellyfin/web/#/item/b2' + '0'.repeat(30);
  const title = 'Exemplo · S1E2';
  const body = 'S2E12 · 1080p · Brazilian Portuguese';
  const request = vi.fn<typeof fetch>(async () =>
    Response.json({ id: 'confirmed', embeds: [{}] })
  );
  await expect(
    sendDigest(
      hook,
      [
        {
          id: 'episode',
          line: title,
          card: () => ({
            category: 'Episódios',
            title,
            subtitle: body,
            link,
          }),
        },
      ],
      request,
      false,
      'followed-episode'
    )
  ).resolves.toEqual({ confirmed: true, embeds: 1 });
  const wire = JSON.parse(String(request.mock.calls[0][1]?.body));
  expect(wire.embeds).toHaveLength(1);
  expect(wire.embeds[0].title).toBe(title);
  expect(wire.embeds[0].url).toBe(link);
  expect(visible(wire.embeds[0])).toContain(body);
  expect(wire.embeds[0].description).not.toMatch(
    /temporada 1|episódio de série/i
  );
  expect(wire.embeds[0].author?.name).toMatch(/alerta de episódio/i);
  expect(wire.embeds[0].thumbnail).toBeUndefined();
  expect(wire.allowed_mentions).toEqual({ parse: [] });
});

it('retains accents from decomposed Portuguese metadata in titles and subtitles', () => {
  const title = 'Ação e emoção';
  const subtitle = 'O início de São João';
  const [embed] = buildEmbeds(
    [
      {
        ...card(0),
        title: title.normalize('NFD'),
        subtitle: subtitle.normalize('NFD'),
      },
    ],
    false,
    now
  );
  expect(embed.title).toBe(title);
  expect(visible(embed)).toContain(subtitle);
});
