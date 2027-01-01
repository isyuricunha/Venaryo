import { createHash } from 'node:crypto';
import type { PublicTitle } from './metadata.js';
import { publicTitleActions } from './app-link.js';

const escape = (value: string | number) =>
  String(value).replace(
    /[&<>"']/g,
    (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        c
      ]!
  );
const shareScript = `(() => {
  const byId = id => document.getElementById(id);
  const openApp = byId('open-app');
  // iPadOS can present a Mac UA; Android tablets can share a TV-like UA.
  // Use local input signals only to expose a control, never to navigate.
  if (openApp && openApp.dataset.guard) {
    const touch = navigator.maxTouchPoints || 0;
    const guard = openApp.dataset.guard;
    const supported = (guard === 'not-ipad' && touch < 2) ||
      (guard === 'tablet-touch' && touch > 0 && window.matchMedia('(pointer: coarse)').matches);
    if (supported) {
      openApp.hidden = false;
      byId('app-hint').hidden = false;
    }
  }
  const status = byId('share-status');
  const url = byId('share-url');
  let timer;
  byId('share').onclick = async () => {
    url.hidden = true;
    status.textContent = '';
    clearTimeout(timer);
    if (navigator.share) {
      try { await navigator.share({title: document.title, url: url.value}); return; }
      catch (e) { if (e.name === 'AbortError') return; }
    }
    try {
      await navigator.clipboard.writeText(url.value);
      status.textContent = 'Link copiado.';
      timer = setTimeout(() => status.textContent = '', 4000);
    } catch {
      url.hidden = false;
      url.focus();
      url.select();
      status.textContent = 'Copie o link selecionado.';
    }
  };
  for (const image of [...document.images]) {
    image.onerror = () => {
      image.hidden = true;
      if (image.dataset.fallback) {
        const poster = document.createElement('img');
        poster.className = 'poster';
        poster.alt = '';
        poster.onerror = () => poster.hidden = true;
        poster.src = image.dataset.fallback;
        document.querySelector('.intro').prepend(poster);
      }
    };
    if (image.complete && !image.naturalWidth) image.onerror();
  }
  const synopsis = byId('synopsis');
  if (synopsis) {
    const more = byId('more');
    synopsis.classList.add('short');
    const update = () => {
      if (synopsis.classList.contains('short')) more.hidden = synopsis.scrollHeight <= synopsis.clientHeight + 1;
    };
    update();
    window.addEventListener('resize', update);
    more.onclick = () => {
      const short = synopsis.classList.toggle('short');
      more.textContent = short ? 'Ler mais' : 'Ler menos';
      more.setAttribute('aria-expanded', String(!short));
    };
  }
  const search = byId('filter');
  if (!search) return;
  search.parentElement.hidden = false;
  const groups = [...document.querySelectorAll('details')];
  const normalize = s => s.toLowerCase().normalize('NFD').replace(/[\\u0300-\\u036f]/g, '');
  const rows = groups.map(group => [...group.querySelectorAll('li')].map(el => [el, normalize(el.dataset.code + ' ' + el.textContent)]));
  const previous = new Set();
  let filtering = false;
  search.oninput = () => {
    const q = normalize(search.value.trim());
    if (!filtering && q) {
      previous.clear();
      groups.filter(g => g.open).forEach(g => previous.add(g));
    }
    if (!filtering && !q) return;
    filtering = !!q;
    let count = 0;
    groups.forEach((group, i) => {
      let matches = 0;
      for (const [el, text] of rows[i]) {
        el.hidden = !!q && (/^[0-9]+$/.test(q) ? Number(el.firstElementChild.textContent) !== Number(q) : !text.includes(q));
        if (!el.hidden) matches++;
      }
      count += matches;
      group.hidden = matches === 0;
      group.open = filtering ? matches > 0 : previous.has(group);
      group.querySelector('small').textContent = matches + (matches === 1 ? ' episódio' : ' episódios');
    });
    byId('results').textContent = !q ? '' : count === 0 ? 'Nenhum episódio encontrado.' : count === 1 ? '1 resultado' : count + ' resultados';
  };
})();`;
export const publicTitleCsp =
  "default-src 'none'; img-src https://images.metahub.space https://image.tmdb.org https://animesfhd.net https://www.animesfhd.net https://*.anilist.co https://cdn.myanimelist.net; style-src 'unsafe-inline'; script-src 'sha256-" +
  createHash('sha256').update(shareScript).digest('base64') +
  "'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'";
const css = `
* { box-sizing:border-box }
:root { color-scheme:dark; --muted:#acacb1; --rule:#ffffff24; --base:#101011 }
body { margin:0; background:var(--base); color:#f5f5f7; font:16px/1.48 -apple-system,BlinkMacSystemFont,"Helvetica Neue",Arial,sans-serif; -webkit-font-smoothing:antialiased; overflow-wrap:anywhere }
[hidden] { display:none!important }
h1,h2,p,ol { margin:0 }
a,button { color:inherit; text-decoration:none; cursor:pointer }
button,input { font:inherit; color:inherit; border:0; padding:0; background:none }
a:focus-visible,button:focus-visible,input:focus-visible,summary:focus-visible { outline:3px solid #80bcff; outline-offset:4px }
svg { flex:none; width:20px; height:20px }
.wrap { width:min(90%,1160px); margin-inline:auto }
main { min-height:85vh }
header,.brand,.action,.facts,.facts span,.section-head,.search,summary,footer { display:flex; align-items:center }
header,.section-head,footer { justify-content:space-between; gap:18px }
header { padding:20px 3.7%; position:absolute; inset:0 0 auto; z-index:1 }
.brand { gap:7px; font-size:21px; letter-spacing:-.9px; font-weight:700; text-shadow:0 1px 8px #0004 }
.brand svg { width:27px;height:27px }
#share { display:grid; place-items:center; height:42px; width:42px; background:#3434358c; border-radius:50%; border:1px solid #ffffff36; backdrop-filter:blur(22px) saturate(160%); -webkit-backdrop-filter:blur(22px) saturate(160%) }
#share:hover { background:#58585dc9 }
#share-status:empty { display:none }
#share-status:not(:empty),#share-url { position:absolute; right:3.7%; top:74px; background:#262628; padding:12px 16px; font-size:14px; border-radius:14px; box-shadow:0 4px 24px #0005 }
#share-url { top:125px; width:min(92%,360px) }
.hero { position:relative; isolation:isolate; background:radial-gradient(ellipse at 50% 15%,#343439, var(--base) 72%) }
.art,.hero:after { position:absolute; inset:0; width:100%; height:100%; z-index:-1; object-fit:cover; object-position:50% 34% }
.hero:after { content:""; background:linear-gradient(180deg,#0505068a,transparent 22%,transparent 39%,#09090a88 60%,#0d0d0ef2 90%,var(--base)) }
.intro { display:flex; flex-direction:column; justify-content:flex-end; align-items:center; padding:108px 0 40px; text-align:center }
.hero:has(.art:not([hidden])) .intro { min-height:clamp(520px,47vw,760px); padding-top:clamp(242px,24vw,430px) }
.poster { width:clamp(132px,16vw,205px);height:auto;aspect-ratio:2/3;object-fit:cover;border-radius:12px;box-shadow:0 14px 38px #0006;margin-bottom:26px }
h1 { font-size:clamp(54px,6.3vw,98px); line-height:1.03; font-weight:750; letter-spacing:-.055em; text-wrap:balance; text-shadow:0 3px 25px #0005; color:white }
h1.long { font-size:clamp(38px,4.3vw,66px); max-width:950px }
.facts { flex-wrap:wrap; justify-content:center; font-size:15px; line-height:1.65; color:#e2e2e6; font-weight:500; margin:15px auto 25px; text-shadow:0 1px 5px #0008 }
.facts span+span:before { content:'·'; margin:0 10px; color:#c8c8cc }
.rating b { border:1px solid #ffffff80; border-radius:4px; font:bold 11px Arial; padding:1px 4px; margin-right:6px }
.action { display:inline-flex; justify-content:center; gap:8px; background:#fff; color:#121214; border-radius:99px; padding:0 26px; font-size:16px; font-weight:600; min-height:49px; letter-spacing:-.25px }
.action svg { width:17px }
.action:hover { background:#dedee1 }
.title-actions { display:flex; flex-wrap:wrap; justify-content:center; gap:10px; width:100% }
.app-action { background:#151516; border:1px solid #ffffff55; color:#f5f5f7 }
.app-action:hover { background:#272729 }
#app-hint { margin:10px 0 0; font-size:13px; color:#e2e2e6; text-shadow:0 1px 5px #0008 }
.action:active,#share:active { transform:scale(.98) }
.overview { display:grid; grid-template-columns:minmax(0,1.9fr) minmax(0,1fr); gap:7%; padding:22px 0 36px }
.overview>:only-child { grid-column:1/-1; max-width:840px }
#synopsis { font-size:18px; letter-spacing:-.2px; line-height:1.55; color:#ededf0 }
.short { display:-webkit-box; -webkit-line-clamp:4; -webkit-box-orient:vertical; overflow:hidden }
#more { color:#8ec5ff; font-weight:500; margin-top:5px }
#more:hover,footer a:hover { text-decoration:underline }
.info { font-size:15px; line-height:1.6; color:#e3e3e7 }
.info p+p { margin-top:8px }
.info strong { color:var(--muted); font-weight:400; margin-right:9px }
#episodios { border-top:1px solid var(--rule); padding:30px 0 10px }
h2 { font-size:26px; letter-spacing:-.85px; line-height:1.2 }
.search { width:min(44%,212px); position:relative }
.search svg { position:absolute; left:11px; color:var(--muted); width:17px }
.search input { border-radius:11px; width:100%; padding:9px 11px 9px 35px; background:#ffffff12; font-size:15px }
input::placeholder { color:var(--muted) }
#results:not(:empty),.note { color:var(--muted); font-size:14px; margin:16px 0 }
details { border-bottom:1px solid var(--rule) }
details:first-of-type { margin-top:14px }
summary { cursor:pointer; padding:22px 2px; font-size:18px; font-weight:600; letter-spacing:-.4px; list-style:none; gap:12px }
summary::-webkit-details-marker { display:none }
summary small { margin-left:auto; font-size:15px; color:var(--muted); font-weight:400; letter-spacing:0 }
summary svg { color:var(--muted); margin-left:5px }
summary:hover small,summary:hover svg { color:white }
details[open] summary svg { transform:rotate(180deg) }
ol { list-style:none; padding:0 0 12px }
li { display:flex; gap:18px; padding:13px 16px; border-radius:10px }
li:nth-child(odd) { background:#ffffff08 }
li span:first-child { min-width:24px; color:var(--muted); font-variant-numeric:tabular-nums }
footer { padding:38px 0; color:var(--muted); font-size:13px; flex-wrap:wrap }
footer a { color:#ddd }
.error { padding:20vh 0; max-width:620px; text-align:center }
.error .brand { justify-content:center }
.error h1 { font-size:40px; margin:32px 0 16px }
.error p { color:var(--muted); margin-bottom:26px }
@media(max-width:720px){
header { padding:15px 5% }
.brand { font-size:19px }
.intro { padding-bottom:24px }
.hero:has(.art:not([hidden])) .intro { padding-top:clamp(185px,51vw,340px); min-height:0 }
.art { height:min(100%,94vw); object-position:50% 22% }
.hero:after { background:linear-gradient(180deg,#09090c99, transparent 28vw, #10101159 49vw, var(--base) 93vw) }
h1 { font-size:clamp(42px,11vw,62px) }
h1.long { font-size:34px }
.facts { font-size:13px; margin:12px auto 20px; max-width:400px }
.facts span+span:before { margin:0 6px }
.action { min-height:48px; width:min(100%,330px) }
.title-actions { display:grid; gap:8px; width:min(100%,330px) }
.title-actions .action { width:100% }
.overview { display:block; padding:10px 0 26px }
.overview div+.info { margin-top:18px }
#synopsis { font-size:16px }
.info { font-size:14px }
.info p+p { margin-top:4px }
#episodios { padding-top:22px }
h2 { font-size:22px }
.search { width:51% }
.search input { font-size:16px }
summary { font-size:16px; padding:18px 0; gap:7px }
summary small { font-size:13px }
footer { font-size:12px }
}
@media(max-width:370px){.section-head{align-items:stretch;flex-direction:column}.search{width:100%}}
`;
const brand = `<span class="brand"><svg aria-hidden="true" viewBox="0 0 420 420"><path fill="currentColor" d="M13 59 H114 Q133 59 143 79 L289 342 Q280 361 253 361 H171 Q150 361 138 339 L2 76 Q-4 59 13 59 Z M220 198 L277 82 Q288 59 310 59 H405 Q424 59 417 76 L297 326 Z"/></svg>Venaryo</span>`;
const icon = (path: string) =>
  `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.9">${path}</svg>`;
const arrow = icon('<path d="m6 9 6 6 6-6"/>');
const play = icon('<path fill="currentColor" d="M6 4v16l14-8z"/>');
const open = icon(
  '<path d="M13 5h6v6m0-6-8 8m-2-7H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-3"/>'
);
const share = icon(
  '<path d="M8 9H6a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-9a2 2 0 0 0-2-2h-2M12 15V2m-4 4 4-4 4 4"/>'
);
const search = icon(
  '<circle cx="10.5" cy="10.5" r="7.5"/><path d="m16 16 5 5"/>'
);

function shell(title: string, head: string, body: string, indexable = false) {
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title>
<meta name="theme-color" content="#0c0d11"><meta name="robots" content="${indexable ? 'index, follow, max-image-preview:large' : 'noindex, nofollow'}">
${head}<style>${css}</style></head><body id="top">${body}</body></html>`;
}

export function renderUnavailable(message: string) {
  return shell(
    'Título indisponível | Venaryo',
    '',
    `<main class="hero"><div class="wrap error">${brand}<h1>${escape(message)}</h1><p>Confira o endereço ou peça um novo link a quem compartilhou o título.</p><a class="action primary" href="/jellyfin/web/">Abrir o Venaryo</a></div></main>`
  );
}

function metadata(t: PublicTitle, canonical: string, name: string) {
  const movie = t.key.kind === 'movie';
  const image = t.poster || t.background;
  const description = (
    t.description ||
    [
      t.title,
      t.year,
      t.genres.join(', '),
      t.cast.length ? 'Elenco: ' + t.cast.slice(0, 3).join(', ') : '',
    ]
      .filter(Boolean)
      .join(' · ')
  )
    .replace(/\s+/g, ' ')
    .trim();
  const excerpt =
    description.length > 165
      ? description.slice(0, 162).replace(/\s+\S*$/, '') + '…'
      : description;
  const schema = {
    '@context': 'https://schema.org',
    '@type': movie ? 'Movie' : 'TVSeries',
    name: t.title,
    url: canonical,
    image,
    description,
    genre: t.genres,
    actor: t.cast.map((name) => ({ '@type': 'Person', name })),
    contentRating: t.certification,
    datePublished: t.year?.match(/^\d{4}/)?.[0],
    sameAs: /^tt\d+$/.test(t.key.id)
      ? 'https://www.imdb.com/title/' + t.key.id + '/'
      : undefined,
  };
  const og = (key: string, value: string) =>
    `<meta property="og:${key}" content="${escape(value)}">`;
  const tag = (key: string, value: string) =>
    `<meta name="${key}" content="${escape(value)}">`;
  return [
    `<link rel="canonical" href="${escape(canonical)}">`,
    tag('description', excerpt),
    og('title', name),
    og('description', excerpt),
    og('url', canonical),
    og('type', movie ? 'video.movie' : 'video.tv_show'),
    og('site_name', 'Venaryo'),
    og('locale', 'pt_BR'),
    image ? og('image', image) + og('image:alt', t.title) : '',
    tag('twitter:card', t.background ? 'summary_large_image' : 'summary'),
    tag('twitter:title', name),
    tag('twitter:description', excerpt),
    image
      ? tag('twitter:image', t.background || image) +
        tag('twitter:image:alt', t.title)
      : '',
    '<script type="application/ld+json">' +
      JSON.stringify(schema).replace(/</g, '\\u003c') +
      '</script>',
  ].join('');
}

function seasonList(title: PublicTitle) {
  const groups = new Map<number, typeof title.episodes>();
  for (const ep of title.episodes) {
    if (!groups.has(ep.season)) groups.set(ep.season, []);
    groups.get(ep.season)!.push(ep);
  }
  const pad = (n: number) => String(n).padStart(2, '0');
  const rows = [...groups]
    .sort(([a], [b]) => (a || Infinity) - (b || Infinity))
    .map(
      ([season, group]) =>
        `<details><summary>${season ? 'Temporada ' + season : 'Especiais'}<small>${group.length} ${group.length === 1 ? 'episódio' : 'episódios'}</small>${arrow}</summary><ol>${group.map((ep) => `<li data-code="S${pad(season)}E${pad(ep.episode)}"><span>${pad(ep.episode)}</span> <span>${escape(ep.title || 'Episódio ' + ep.episode)}</span></li>`).join('')}</ol></details>`
    )
    .join('');
  return `<section id="episodios"><div class="section-head"><h2>Episódios</h2><label class="search" hidden>${search}<input type="search" id="filter" aria-label="Buscar episódio" placeholder="Buscar episódio"></label></div>
<p id="results" role="status"></p>${rows}${title.truncated ? '<p class="note">Lista parcial de episódios.</p>' : ''}</section>`;
}

export function renderTitle(
  t: PublicTitle,
  canonical: string,
  itemId: string,
  indexable = false,
  userAgent?: string
) {
  const { login, app } = publicTitleActions(canonical, itemId, userAgent);
  const e = escape;
  const guard = app?.guard ? ' data-guard="' + app.guard + '" hidden' : '';
  const movie = t.key.kind === 'movie';
  const name = t.title + (t.year ? ' (' + t.year + ')' : '') + ' | Venaryo';
  const episodes = t.episodes.length > 0;
  const cast = t.cast.length > 0;
  const seasons = new Set(t.episodes.map((ep) => ep.season).filter(Boolean))
    .size;
  const facts = [
    t.year,
    t.runtime,
    t.certification,
    seasons && !t.truncated
      ? seasons + (seasons === 1 ? ' temporada' : ' temporadas')
      : undefined,
  ]
    .map((v) => (v ? '<span>' + e(v) + '</span>' : ''))
    .join('');
  const body = `<main><div class="hero">
  <header>${brand}<button id="share" type="button" aria-label="Compartilhar" title="Compartilhar">${share}</button>
  <input id="share-url" aria-label="Link do título" readonly hidden value="${e(canonical)}"><p id="share-status" role="status"></p></header>
  ${t.background ? `<img class="art" ${t.poster ? 'data-fallback="' + e(t.poster) + '"' : ''} fetchpriority="high" src="${e(t.background)}" alt="" referrerpolicy="no-referrer">` : ''}
  <div class="wrap intro">
  ${t.poster && !t.background ? `<img class="poster" width="224" height="336" src="${e(t.poster)}" alt="" referrerpolicy="no-referrer">` : ''}
  <h1${t.title.length > 24 ? ' class="long"' : ''}>${e(t.title)}</h1>
  <div class="facts"><span>${movie ? 'Filme' : 'Série'}</span>${facts}${t.rating ? `<span class="rating"><b>IMDb</b>${e(t.rating)}</span>` : ''}</div>
  <div class="title-actions" role="group" aria-label="Opções para assistir">
  <a class="action" href="${e(login)}">${play}Entrar para assistir</a>
  ${app ? `<a class="action app-action" id="open-app" data-platform="${app.platform}" href="${e(app.href)}" aria-describedby="app-hint"${guard}>${open}Abrir no app</a>` : ''}
  </div>
  ${app ? `<p id="app-hint"${app.guard ? ' hidden' : ''}>Se o app não abrir, continue pelo navegador.</p>` : ''}
  </div></div>
  <div class="wrap">
  ${
    t.description || cast || t.genres.length
      ? `<div class="overview">
  ${t.description ? `<div><p id="synopsis">${e(t.description)}</p><button id="more" aria-controls="synopsis" aria-expanded="false" hidden>Ler mais</button></div>` : ''}
  ${
    cast || t.genres.length
      ? `<div class="info">
  ${cast ? `<p><strong>Elenco</strong>${e(t.cast.join(', '))}</p>` : ''}
  ${t.genres.length ? `<p><strong>Gêneros</strong>${e(t.genres.join(', '))}</p>` : ''}</div>`
      : ''
  }</div>`
      : ''
  }
  ${episodes ? seasonList(t) : ''}</div></main>
  <footer class="wrap"><span>Metadados: ${t.key.id === 'catalog' ? 'Catálogo Venaryo' : 'Cinemeta / IMDb'}</span><a href="#top">Voltar ao topo ↑</a></footer>
  <script>${shareScript}</script>`;
  return shell(name, metadata(t, canonical, name), body, indexable);
}
