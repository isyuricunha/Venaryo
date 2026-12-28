export type Card = {
  category: 'Filmes' | 'Séries' | 'Animes' | 'Episódios' | 'Episódios de anime';
  title: string;
  link?: string;
  poster?: unknown;
  backdrop?: unknown;
  subtitle?: string;
  released?: number;
};

const styles = {
  Filmes: { label: 'Filme', color: 0xffb852 },
  Séries: { label: 'Série', color: 0x56bafc },
  Animes: { label: 'Anime', color: 0xff759d },
  Episódios: { label: 'Episódio de série', color: 0x9c89ff },
  'Episódios de anime': { label: 'Episódio de anime', color: 0xe88bba },
} satisfies Record<Card['category'], { label: string; color: number }>;

const MAX_EMBEDS = 10;
const MAX_TEXT = 6000;
const MAX_DESCRIPTION = 4096;
const FALLBACK_TITLE = 'Título sem nome';

type Embed = {
  color: number;
  title: string;
  description: string;
  url?: string;
  author?: { name: string };
  thumbnail?: { url: string };
  footer?: { text: string };
  timestamp?: string;
};

function artwork(value: unknown) {
  if (typeof value !== 'string' || value.length > 500) return;
  try {
    const u = new URL(value);
    if (
      u.protocol !== 'https:' ||
      u.username ||
      u.password ||
      u.port ||
      u.search ||
      u.hash
    )
      return;
    if (
      ![
        'image.tmdb.org',
        'artworks.thetvdb.com',
        'images.metahub.space',
        'cdn.myanimelist.net',
      ].includes(u.hostname)
    )
      return;
    if (!/^[A-Za-z0-9_./-]+\.(jpg|jpeg|png|webp)$/i.test(u.pathname)) return;
    return { url: u.href };
  } catch {
    return;
  }
}

function clip(text: string, max: number) {
  if (text.length <= max) return text;
  // Keep Discord's UTF-16 budget without splitting a supplementary character.
  return (
    text
      .slice(0, max - 1)
      .replace(/[\uD800-\uDBFF]$/, '')
      .trimEnd() + '…'
  );
}

const safe = (text: string, max: number) =>
  clip(
    text
      .normalize('NFC')
      .replace(/(?:https?:\/\/|www\.)\S+/gi, '')
      .replace(/[^\p{L}\p{N} 🌸📺🎬▶️·.,:!?()’'–-]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
    max
  );

function link(card: Card) {
  const href = card.link;
  // This is the catalog's canonical player route, never a provider's stream URL.
  if (
    !href ||
    href.length > 350 ||
    href.trim() !== href ||
    !/^https:\/\/[a-z0-9.-]+(?::\d+)?\/jellyfin\/web\/#\/item\/(?:a1|b2)[a-f0-9]{30}$/i.test(
      href
    ) ||
    !URL.canParse(href)
  )
    return;
  return href;
}

function details(card: Card, personal: boolean) {
  // Followed-episode delivery puts the complete show name in title and the
  // episode marker in subtitle. These are not synthesized catalog titles.
  if (personal)
    return {
      title: safe(card.title, 128) || FALLBACK_TITLE,
      detail: 'Episódio',
      short: '',
    };

  // The catalog appends this marker after the show name. Parse it before
  // clipping the name, so long titles cannot displace the episode identity.
  const split = card.title.lastIndexOf('·');
  const code =
    split >= 0 &&
    (card.category === 'Episódios' || card.category === 'Episódios de anime')
      ? /^(?:S(\d{1,16})E(\d{1,16})|EP\s+(\d{1,16}))$/i.exec(
          card.title.slice(split + 1).trim()
        )
      : null;
  const title =
    safe(code ? card.title.slice(0, split) : card.title, 128) || FALLBACK_TITLE;
  if (!code) return { title, detail: styles[card.category].label, short: '' };

  const season = code[1]?.replace(/^0+(?=\d)/, '');
  const episode = (code[2] ?? code[3]).replace(/^0+(?=\d)/, '');
  const kind = card.category === 'Episódios de anime' ? 'Anime' : 'Série';
  return {
    title,
    detail: [kind, season && 'Temporada ' + season, 'Episódio ' + episode]
      .filter(Boolean)
      .join(' · '),
    short: (season ? 'T' + season + ' · ' : '') + 'Ep. ' + episode,
    season,
    episode,
  };
}

function subtitle(
  card: Card,
  item: ReturnType<typeof details>,
  personal: boolean
) {
  const value = safe(card.subtitle ?? '', 140);
  if (!value) return;
  if (personal) return value;
  const fold = (s: string) =>
    s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const normalized = fold(value);
  if (
    normalized === fold(item.title) ||
    normalized === fold(safe(card.title, 140))
  )
    return;
  if (item.episode) {
    const generic =
      /^(?:(?:season|temporada|[st])\s*(\d+)\s*[,.:–-]?\s*)?(?:episode|episodio|ep\.?|e)\s*[:.-]?\s*(\d+)\.?$/.exec(
        normalized
      );
    const digits = (s: string) => s.replace(/^0+(?=\d)/, '');
    if (
      generic &&
      (!generic[1] || digits(generic[1]) === item.season) &&
      digits(generic[2]) === item.episode
    )
      return;
  }
  return value;
}

const linked = (text: string, href?: string) =>
  href ? '[' + text + '](' + href + ')' : text;

function individual(cards: Card[], budget: number, personal: boolean) {
  const used = new Set<string>();
  const notes: (string | undefined)[] = [];
  const embeds: Embed[] = cards.map((card) => {
    const item = details(card, personal);
    const href = link(card);
    // Discord hides all but the first embed with the same URL. Some catalog
    // entries legitimately link to the same show instead of individual episodes.
    const duplicate = href && used.has(href);
    if (href) used.add(href);
    const embed = {
      color: styles[card.category].color,
      title: item.title,
      url: duplicate ? undefined : href,
      description: linked(item.detail, duplicate ? href : undefined),
      thumbnail: artwork(card.poster),
    };
    budget -= embed.title.length + embed.description.length;
    notes.push(subtitle(card, item, personal));
    return embed;
  });
  for (const [i, note] of notes.entries()) {
    if (!note || note.length + 1 > budget) continue;
    embeds[i].description += '\n' + note;
    budget -= note.length + 1;
  }
  return { embeds, shown: embeds.length };
}

function grouped(cards: Card[], budget: number, personal: boolean) {
  const groups = (Object.keys(styles) as Card['category'][]).map(
    (category) => ({
      category,
      cards: cards.filter((card) => card.category === category),
      pages: [] as Embed[],
    })
  );
  let count = 0,
    shown = 0;
  // Give every category a turn before a busy shelf consumes the whole message.
  const longest = Math.max(...groups.map((group) => group.cards.length));
  for (let i = 0; i < longest && budget > 2; i++) {
    for (const group of groups) {
      const card = group.cards[i];
      if (!card) continue;
      const item = details(card, personal);
      const name = [item.title, item.short].filter(Boolean).join(' · ');
      const note = personal ? subtitle(card, item, personal) : undefined;
      const line = '• ' + linked(name, link(card)) + (note ? ' · ' + note : '');
      let page = group.pages.at(-1);
      const addPage =
        !page || page.description.length + 1 + line.length > MAX_DESCRIPTION;
      const title =
        group.category + (group.pages.length ? ' (continuação)' : '');
      const cost = line.length + (addPage ? title.length : 1);
      if (cost > budget || (addPage && count === MAX_EMBEDS)) continue;
      if (!page || addPage) {
        page = {
          color: styles[group.category].color,
          title,
          description: line,
        };
        group.pages.push(page);
        count++;
      } else {
        page.description += '\n' + line;
      }
      budget -= cost;
      shown++;
    }
  }
  return { embeds: groups.flatMap((group) => group.pages), shown };
}

export type DigestAudience = 'catalog' | 'followed-episode';

export function buildEmbeds(
  cards: Card[],
  recap: boolean,
  now = Date.now(),
  audience: DigestAudience = 'catalog'
) {
  if (!cards.length) return [];
  const releaseOrder = (card: Card) =>
    typeof card.released === 'number' && Number.isFinite(card.released)
      ? card.released
      : -Number.MAX_VALUE;
  const list = [...cards].sort((a, b) => releaseOrder(b) - releaseOrder(a));
  const personal = audience === 'followed-episode';
  const mode = personal
    ? 'ALERTA DE EPISÓDIO'
    : recap
      ? 'ÚLTIMAS 24 HORAS'
      : 'NOVIDADES DO CATÁLOGO';
  const banner =
    mode + ' · ' + list.length + (list.length === 1 ? ' item' : ' itens');
  const footer = personal
    ? 'Série acompanhada'
    : recap
      ? 'Datas informadas pelos catálogos'
      : 'Atualização do catálogo';
  const omitted = (n: number) =>
    'Mais ' + n + (personal ? ' alertas · ' : ' no catálogo · ');
  const budget = MAX_TEXT - banner.length - footer.length;
  const { embeds, shown } =
    list.length <= MAX_EMBEDS
      ? individual(list, budget, personal)
      : grouped(list, budget - omitted(list.length).length, personal);

  embeds[0].author = { name: banner };
  const last = embeds[embeds.length - 1];
  last.footer = {
    text: (shown < list.length ? omitted(list.length - shown) : '') + footer,
  };
  last.timestamp = new Date(now).toISOString();
  return embeds;
}
