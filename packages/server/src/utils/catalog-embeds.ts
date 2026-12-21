export type Card = {
  category: 'Filmes' | 'Séries' | 'Animes' | 'Episódios' | 'Episódios de anime';
  title: string;
  link?: string;
  poster?: unknown;
  backdrop?: unknown;
  subtitle?: string;
  released?: number;
};

const colors = {
  Filmes: 0xffb852,
  Séries: 0x56bafc,
  Animes: 0xff759d,
  Episódios: 0x9c89ff,
  'Episódios de anime': 0xff759d,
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
const safe = (text: string, max: number) =>
  text
    .replace(/(?:https?:\/\/|www\.)\S+/gi, '')
    .replace(/[^\p{L}\p{N} 🌸📺🎬▶️·.,:!?()’'–-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
function link(card: Card) {
  return card.link &&
    /^https:\/\/[a-z0-9.-]+(?::\d+)?\/jellyfin\/web\/#\/item\/(?:a1|b2)[a-f0-9]{30}$/i.test(
      card.link
    )
    ? card.link
    : undefined;
}
function row(c: Card) {
  const label = safe(c.title, 85);
  const href = link(c);
  return href ? '[' + label + '](' + href + ')' : label;
}
type Embed = {
  color: number;
  title: string;
  url?: string;
  description?: string;
  author?: { name: string };
  thumbnail?: { url: string };
  image?: { url: string };
  footer?: { text: string };
  timestamp?: string;
};

export function buildEmbeds(cards: Card[], recap: boolean, now = Date.now()) {
  const list = [...cards].sort((a, b) => (b.released ?? 0) - (a.released ?? 0));
  if (!list.length) return [];
  const embeds: Embed[] = [];
  const banner = recap ? 'ÚLTIMAS 24 HORAS' : 'NOVIDADES';
  const hero = list[0];
  const title = safe(hero.title, 110);
  const url = link(hero);
  const subtitle = safe(hero.subtitle ?? '', 130);
  const action =
    hero.category === 'Episódios' ||
    hero.category === 'Episódios de anime' ||
    /S\d+E\d+/.test(title)
      ? 'Abrir episódio'
      : 'Ver no Venaryo';
  embeds.push({
    color: colors[hero.category],
    author: {
      name:
        'VENARYO   /   ' +
        banner +
        '   •   ' +
        list.length +
        (list.length === 1 ? ' lançamento' : ' lançamentos'),
    },
    title,
    url,
    description:
      [
        hero.category === 'Episódios de anime'
          ? '**Episódios de anime**'
          : undefined,
        subtitle,
        url ? '[▶  ' + action + '](' + url + ')' : '',
      ]
        .filter(Boolean)
        .join('\n\n') || undefined,
    thumbnail: artwork(hero.poster),
    image: artwork(hero.backdrop),
  });
  let left = 5000 - (url?.length ?? 0),
    shown = 1;
  for (const category of Object.keys(colors) as Card['category'][]) {
    const group = list.slice(1).filter((c) => c.category === category);
    if (!group.length) continue;
    const size = list.length <= 5 ? 1 : 7;
    for (let i = 0; i < group.length; i += size) {
      if (embeds.length >= 10) break;
      const slice = group.slice(i, i + size);
      const thumbnail = artwork(slice[0].poster);
      const lines: string[] = [];
      for (const item of slice) {
        const line = row(item);
        if (line.length + 2 > left) break;
        lines.push(line);
        shown++;
        left -= line.length + 2;
      }
      if (!lines.length) break;
      embeds.push({
        color: colors[category],
        title: category + (i ? '  ·  ' + (1 + i / size) : ''),
        description: lines.join('\n'),
        thumbnail,
      });
    }
  }
  const extra = cards.length - shown;
  const last = embeds[embeds.length - 1];
  last.footer = {
    text:
      (extra ? 'Mais ' + extra + ' no catálogo    •    ' : '') +
      'Venaryo    /    ' +
      (recap ? 'Datas informadas pelos catálogos' : 'Novidades do catálogo'),
  };
  last.timestamp = new Date(now).toISOString();
  return embeds;
}
