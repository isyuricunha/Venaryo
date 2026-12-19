'use strict';
const $ = (selector) => document.querySelector(selector);
const all = (selector) => [...document.querySelectorAll(selector)];
const library = {
  afterglow: { title: 'Afterglow', text: $('#synopsis').textContent },
  tide: {
    title: 'Tide Studies',
    text: 'Under a pale moon, teal waves rise in overlapping lines. Watch the crests slip out of step.',
  },
  meridian: {
    title: 'Meridian',
    text: 'A ringed planet crosses the indigo hills. Pinpricks of light flicker in the space it leaves behind.',
  },
};
const films = all('[data-film]');
const screenEl = $('#screen');
const source = $('source');
const error = $('#media-error');
const dialog = $('#chooser');
const makeProfile = () => ({
  key: 'afterglow',
  quality: 'original',
  saved: new Set(),
  history: new Set(),
  times: new Map(),
});
const profiles = { Alex: makeProfile(), Sam: makeProfile() };
let name = 'Alex',
  user = profiles.Alex,
  view = 'home',
  revision = 0;
const pad = (n) => String(Math.floor(n)).padStart(2, '0');
const setPressed = (el, selected) =>
  el.setAttribute('aria-pressed', String(selected));
const actualFile = () =>
  './media/' + user.key + (user.quality === 'lite' ? '-lite' : '') + '.mp4';
function remember() {
  if (
    !screenEl.readyState ||
    !Number.isFinite(screenEl.duration) ||
    source.getAttribute('src') !== actualFile()
  )
    return;
  if (screenEl.ended || screenEl.currentTime < 0.1) user.times.delete(user.key);
  else user.times.set(user.key, screenEl.currentTime);
}
function draw() {
  const term = $('#query').value.toLowerCase().trim();
  let count = 0;
  for (const [i, film] of films.entries()) {
    const key = film.dataset.film;
    const here = key === user.key;
    const position = user.times.get(key) ?? 0;
    const saved = user.saved.has(key);
    const matching = (
      library[key].title +
      ' ' +
      $('.film[data-film="' + key + '"] .genre').textContent
    )
      .toLowerCase()
      .includes(term);
    const included =
      view === 'home' || (view === 'saved' ? saved : user.history.has(key));
    film.hidden = !matching || !included;
    if (!film.hidden) count++;
    setPressed(film, here);
    film.querySelector('.selected-word').textContent = here
      ? 'Selected'
      : position >= 1
        ? 'Resume 0:' + pad(position)
        : '';
    film.querySelector('.pin').hidden = !saved;
    const bar = film.querySelector('progress');
    bar.hidden = position < 0.1;
    bar.value = position;
    if (here) $('#catalog-no').textContent = 'Short no. ' + pad(i + 1);
  }
  const saved = user.saved.has(user.key);
  setPressed($('#favorite'), saved);
  $('#favorite').title = saved ? 'Remove from my list' : 'Add to my list';
  $('#favorite').setAttribute('aria-label', $('#favorite').title);
  $('#count').textContent = count + (count === 1 ? ' short' : ' shorts');
  $('#shelf').textContent = {
    home: 'Explore the collection',
    saved: 'My list',
    history: 'Watch history',
  }[view];
  $('#empty').hidden = count !== 0;
  $('#empty').textContent = term
    ? 'No matches here. Try another title or theme.'
    : view === 'saved'
      ? 'Use the heart next to Versions to save a short.'
      : 'Play a short to see it here.';
  for (const item of all('nav button')) setPressed(item, item.id === view);
  for (const item of all('[data-profile]'))
    setPressed(item, item.dataset.profile === name);
  for (const item of all('[data-quality]'))
    setPressed(item, item.dataset.quality === user.quality);
  $('#viewer').textContent = name;
  $('#who .avatar').textContent = name[0];
  document.body.classList.toggle('sam', name === 'Sam');
}
function sync() {
  $('#transport span').textContent = screenEl.ended
    ? 'Replay short'
    : screenEl.paused
      ? 'Play short'
      : 'Pause short';
  $('#transport use').setAttribute(
    'href',
    screenEl.paused ? '#play' : '#pause'
  );
}
async function play() {
  const token = revision;
  try {
    await screenEl.play();
  } catch (e) {
    if (token === revision && e.name !== 'AbortError') error.hidden = false;
  }
}
function load(resumePlaying = false) {
  const token = ++revision;
  const film = library[user.key];
  const time = user.times.get(user.key) ?? 0;
  screenEl.pause();
  screenEl.controls = $('.hero').classList.contains('viewing');
  error.hidden = true;
  source.setAttribute('src', actualFile());
  screenEl.poster = './media/' + user.key + '.webp';
  screenEl.setAttribute('aria-label', film.title + ', silent animated short');
  $('#direct-film').href = actualFile();
  $('#feature-title').textContent = film.title;
  $('#synopsis').textContent = film.text;
  screenEl.onloadedmetadata = () => {
    if (token !== revision) return;
    if (time > 0 && time < screenEl.duration) screenEl.currentTime = time;
    if (resumePlaying) void play();
  };
  screenEl.load();
  sync();
  draw();
}
function browse(next) {
  view = next;
  $('#query').value = '';
  $('.query').hidden = true;
  draw();
}
for (const item of all('nav button'))
  item.onclick = () => {
    browse(item.id);
    if (item.id !== 'home') $('#library').scrollIntoView({ block: 'nearest' });
  };
$('#find').onclick = () => {
  browse('home');
  $('.query').hidden = false;
  $('#query').focus();
  $('#library').scrollIntoView({ block: 'nearest' });
};
$('#query').oninput = draw;
$('#clear').onclick = () => {
  browse(view);
  $('#find').focus();
};
$('#query').onkeydown = (e) => {
  if (e.key === 'Escape') $('#clear').click();
};
$('#favorite').onclick = () => {
  if (user.saved.has(user.key)) user.saved.delete(user.key);
  else user.saved.add(user.key);
  draw();
};
for (const film of films)
  film.onclick = () => {
    if (user.key !== film.dataset.film || !error.hidden) {
      remember();
      user.key = film.dataset.film;
      $('.hero').classList.remove('viewing');
      load();
    }
    window.scrollTo(0, 0);
  };
$('#transport').onclick = () =>
  screenEl.paused ? void play() : screenEl.pause();
screenEl.controls = false;
$('#back').onclick = () => {
  screenEl.pause();
  remember();
  screenEl.controls = false;
  $('.hero').classList.remove('viewing');
  draw();
  $('#transport').focus();
};
screenEl.onplay = () => {
  screenEl.controls = true;
  $('.hero').classList.add('viewing');
  sync();
};
screenEl.onplaying = () => {
  error.hidden = true;
  user.history.add(user.key);
  draw();
};
screenEl.onpause = () => {
  sync();
  draw();
};
screenEl.onended = () => {
  user.times.delete(user.key);
  sync();
  draw();
};
screenEl.ontimeupdate = () => {
  if (!screenEl.paused && !screenEl.seeking) {
    const bar = $('[data-film="' + user.key + '"] progress');
    bar.value = screenEl.currentTime;
    bar.hidden = false;
  }
};
screenEl.onseeked = () => {
  remember();
  draw();
};
screenEl.onerror = source.onerror = () => {
  error.hidden = false;
  sync();
};
function openOptions(profilesMode) {
  $('#profiles').hidden = !profilesMode;
  $('#qualities').hidden = profilesMode;
  $('#dialog-title').textContent = profilesMode ? 'Switch profile' : 'Versions';
  draw();
  dialog.showModal();
}
$('#versions').onclick = () => openOptions(false);
$('#who').onclick = () => openOptions(true);
$('#dismiss').onclick = () => dialog.close();
dialog.onclick = (e) => {
  if (e.target !== dialog) return;
  const b = dialog.getBoundingClientRect();
  if (
    e.clientX < b.left ||
    e.clientX > b.right ||
    e.clientY < b.top ||
    e.clientY > b.bottom
  )
    dialog.close();
};
for (const button of all('[data-quality]'))
  button.onclick = () => {
    dialog.close();
    if (button.dataset.quality === user.quality && error.hidden) return;
    remember();
    user.quality = button.dataset.quality;
    load(!screenEl.paused);
  };
function switchTo(next) {
  dialog.close();
  remember();
  name = next;
  user = profiles[name];
  $('.hero').classList.remove('viewing');
  browse('home');
  load();
}
for (const button of all('[data-profile]'))
  button.onclick = () => switchTo(button.dataset.profile);
$('#reset').onclick = () => {
  profiles[name] = makeProfile();
  switchTo(name);
};
for (const el of all('nav,.tools,.actions,#library')) el.hidden = false;
draw();
sync();
