import { db } from './store.js';
import { Engine, EQ_BANDS } from './engine.js';
import { analyze, bestPart, coverColor, hashColor, computePeaks } from './media.js';
import * as cloud from './cloud.js';
import { lyricsFor, setLyricsOffset, lineAt } from './lyrics.js';
import { audius, audioCache, loadAudio, parseYouTube, youtubeInfo, YouTubePlayer, warm } from './sources.js';

// ---------------------------------------------------------------- state
const S = { songs: [], parts: [], mixes: [], liked: { songs: [], parts: [] }, history: [], settings: { libSort: 'added', xfade: 1.5, volume: 0.8, shuffle: false, repeat: 'all', normalize: true, lyrics: false, autoplay: true, eq: [0, 0, 0, 0, 0] }, queueName: '',
  stats: { v: 1, days: {}, songs: {}, parts: {}, artists: {}, sources: {} } };
const remote = new Map();   // streamed songs seen in search results but not saved to the library
const songById = id => S.songs.find(s => s.id === id) || remote.get(id);
const partById = id => S.parts.find(p => p.id === id);
const mixById = id => S.mixes.find(m => m.id === id);

// YouTube adapter: two players so one YouTube part can crossfade into another.
// YouTube's terms require the video to stay visible while it plays, so they live in a small on-screen dock.
const yt = {
  players: [], busy: new Set(),
  acquire() {
    for (let i = 0; i < 2; i++) {
      this.players[i] ??= new YouTubePlayer(document.getElementById('yt' + i));
      const p = this.players[i];
      if (!this.busy.has(p)) { this.busy.add(p); updateDock(); return p; }
    }
    return null;
  },
  release(p) { this.busy.delete(p); updateDock(); },
};
// A YouTube part is only ever shown big, on Now Playing. YouTube's terms don't allow a playing
// video to be hidden, so leaving Now Playing pauses it and starting one opens Now Playing.
function updateDock() {
  const dock = document.getElementById('ytdock');
  const busy = yt.busy.size > 0, cur = typeof engine !== 'undefined' && engine.cur?.kind === 'youtube' ? engine.cur.player : null;
  const show = busy && route.name === 'now';
  dock.hidden = !show;
  dock.classList.toggle('big', show);
  document.body.classList.toggle('yt-big', show && !!cur);
  yt.players.forEach((p, i) => {
    const slot = document.getElementById('ytslot' + i);
    slot.hidden = !yt.busy.has(p);
    slot.style.zIndex = p === cur ? 2 : 1;
  });
}
const engine = new Engine({ getSong: songById, loadAudio, youtube: yt });
engine.addEventListener('error', e => toast(e.detail));
const $ = id => document.getElementById(id);
const uid = () => Math.random().toString(36).slice(2, 10);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const fmt = t => { t = Math.max(0, t || 0); return Math.floor(t / 60) + ':' + String(Math.floor(t % 60)).padStart(2, '0'); };
const fmt1 = t => { t = Math.max(0, t || 0); return Math.floor(t / 60) + ':' + (t % 60).toFixed(1).padStart(4, '0'); };
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

let saveT;
const save = () => { clearTimeout(saveT); saveT = setTimeout(() => db.set('state', { parts: S.parts, mixes: S.mixes, liked: S.liked, history: S.history, settings: S.settings, stats: S.stats }), 150); sync.changed(); };

// ---------------------------------------------------------------- icons
const I = {
  radio: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="2"/><path d="M16.2 7.8a6 6 0 0 1 0 8.4M7.8 16.2a6 6 0 0 1 0-8.4M19.1 4.9a10 10 0 0 1 0 14.2M4.9 19.1a10 10 0 0 1 0-14.2"/></svg>',
  mic: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v4"/></svg>',
  heart: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M12 20.5s-7.5-4.6-9.3-9.2C1.4 8 3.4 4.5 7 4.5c2.1 0 3.6 1.2 5 3 1.4-1.8 2.9-3 5-3 3.6 0 5.6 3.5 4.3 6.8-1.8 4.6-9.3 9.2-9.3 9.2z"/></svg>',
  heartFill: '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M12 20.5s-7.5-4.6-9.3-9.2C1.4 8 3.4 4.5 7 4.5c2.1 0 3.6 1.2 5 3 1.4-1.8 2.9-3 5-3 3.6 0 5.6 3.5 4.3 6.8-1.8 4.6-9.3 9.2-9.3 9.2z"/></svg>',
  more: '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.9"/><circle cx="12" cy="12" r="1.9"/><circle cx="19" cy="12" r="1.9"/></svg>',
  next: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 6h10M4 12h7M4 18h7"/><path d="M15 15l4 3-4 3z" fill="currentColor"/></svg>',
  addq: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 6h12M4 12h12M4 18h7M18 15v6M15 18h6"/></svg>',
  grip: '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/></svg>',
  play: '<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M7 4.5v15l12.5-7.5z"/></svg>',
  pause: '<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/></svg>',
  scissors: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M20 4 8.1 15.9M14.5 14.5 20 20M8.1 8.1 12 12"/></svg>',
  trash: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/></svg>',
  x: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  plus: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 5v14M5 12h14"/></svg>',
  music: '<svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>',
  shuffle: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5"/></svg>',
  loop: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17 2l4 4-4 4"/><path d="M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4"/><path d="M21 13v2a3 3 0 0 1-3 3H3"/></svg>',
  spark: '✦',
  left: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="m15 18-6-6 6-6"/></svg>',
  right: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="m9 18 6-6-6-6"/></svg>',
};

// ---------------------------------------------------------------- art
const coverURLs = new Map();
function coverURL(s) {
  if (!s?.cover) return null;
  if (!coverURLs.has(s.id)) coverURLs.set(s.id, URL.createObjectURL(s.cover));
  return coverURLs.get(s.id);
}
function artStyle(s) {
  if (!s) return 'background:rgba(255,255,255,.08)';
  const c = s.color || hashColor((s.title || '') + (s.artist || ''));
  const grad = `radial-gradient(circle at 30% 25%, ${c}, transparent 58%), radial-gradient(circle at 85% 90%, ${c}, transparent 50%), linear-gradient(160deg, #15171c, #050505)`;
  const u = coverURL(s) || s.artUrl;
  // the gradient sits underneath, so a cover that fails to load still looks intentional
  return u ? `background:url("${u}") center/cover, ${grad}` : `background:${grad}`;
}
function mixArt(mix) {
  const ids = [...new Set(mix.parts.map(partById).filter(Boolean).map(p => p.songId))].map(songById).filter(Boolean);
  if (ids.length >= 4) return `<div class="collage">${ids.slice(0, 4).map(s => `<div style='${artStyle(s)}'></div>`).join('')}</div>`;
  return `<div style='width:100%;height:100%;${artStyle(ids[0])}'></div>`;
}
const songTitle = s => s?.title || 'Missing song';

// ---------------------------------------------------------------- ui helpers
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove('show'), 2400);
}
function dialog({ title, text = '', value = null, ok = 'OK', danger = false }) {
  return new Promise(res => {
    const m = $('modal');
    m.innerHTML = `<form class="dialog glass"><h3>${esc(title)}</h3>${text ? `<p>${esc(text)}</p>` : ''}${value !== null ? `<input value="${esc(value)}" maxlength="200">` : ''}
      <div class="btns"><button type="button" class="pill" data-x>Cancel</button><button class="pill solid ${danger ? 'danger' : ''}">${esc(ok)}</button></div></form>`;
    m.hidden = false;
    const f = m.querySelector('form'), inp = f.querySelector('input');
    const close = v => { m.hidden = true; m.innerHTML = ''; res(v); };
    f.onsubmit = e => { e.preventDefault(); close(inp ? inp.value.trim() || null : true); };
    f.querySelector('[data-x]').onclick = () => close(null);
    m.onclick = e => { if (e.target === m) close(null); };
    f.onkeydown = e => { if (e.key === 'Escape') close(null); };
    (inp || f.querySelector('.solid')).focus();
    inp?.select();
  });
}

// ---------------------------------------------------------------- library: adding songs
async function addFiles(files) {
  if (needSignIn('your library')) return;
  const audio = [...files].filter(f => f.type.startsWith('audio/') || /\.(mp3|m4a|aac|wav|flac|ogg|opus|webm)$/i.test(f.name));
  if (!audio.length) return toast('Those files are not audio');
  let added = 0, failed = 0;
  for (const [i, f] of audio.entries()) {
    if (S.songs.some(s => s.name === f.name && s.size === f.size)) continue;
    toast(`Adding ${i + 1} of ${audio.length}: ${f.name}`);
    try {
      const { buf, tags, peaks } = await analyze(f, engine.ctx);
      const base = f.name.replace(/\.[^.]+$/, '');
      const [fa, ft] = base.includes(' - ') ? base.split(' - ', 2) : [null, base];
      const id = uid();
      let color = hashColor(base);
      if (tags.cover) try { color = await coverColor(tags.cover); } catch { tags.cover = null; }
      const s = { id, name: f.name, size: f.size, blob: f, title: tags.title || ft.trim(), artist: tags.artist || fa?.trim() || 'Unknown artist',
        album: tags.album || '', track: tags.track, duration: buf.duration, cover: tags.cover || null, peaks, color, addedAt: Date.now() };
      audioCache.setFull(id, buf);
      s.provider = 'local';
      await db.putSong(s);
      S.songs.push(s);
      added++;
    } catch (e) { console.warn(e); failed++; }
  }
  toast(failed ? `Added ${plural(added, 'song')}. ${failed} could not be read.` : `Added ${plural(added, 'song')}`);
  render();
}
$('fileIn').onchange = e => { addFiles(e.target.files); e.target.value = ''; };
$('addMusic').onclick = () => (needSignIn('your library') || $('fileIn').click());
let dragDepth = 0;
addEventListener('dragenter', e => { if (e.dataTransfer?.types.includes('Files')) { dragDepth++; document.body.classList.add('dragging'); } });
addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dragging'); } });
addEventListener('dragover', e => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); });
addEventListener('drop', e => {
  if (!e.dataTransfer?.files.length) return;
  e.preventDefault(); dragDepth = 0; document.body.classList.remove('dragging');
  addFiles(e.dataTransfer.files);
});

async function removeSong(s) {
  const used = S.parts.filter(p => p.songId === s.id).length;
  const ok = await dialog({ title: `Remove "${s.title}"?`, text: used ? `Its ${plural(used, 'part')} will be removed from your mixes too.` : 'It will be removed from your library.', ok: 'Remove', danger: true });
  if (!ok) return;
  // a streamed song can keep playing once it's out of the library; a file's audio is gone with it
  if (s.provider === 'local' && engine.queue.some(it => it.songId === s.id)) engine.stop();
  else if (s.provider !== 'local') { const { addedAt, ...rest } = s; remote.set(s.id, rest); }
  await db.delSong(s.id);
  S.songs = S.songs.filter(x => x !== s);
  const gone = new Set(S.parts.filter(p => p.songId === s.id).map(p => p.id));
  S.parts = S.parts.filter(p => !gone.has(p.id));
  S.mixes.forEach(m => m.parts = m.parts.filter(id => !gone.has(id)));
  if (s.provider === 'local') audioCache.drop(s.id);
  save(); render(); updatePlayer();
  if (s.provider !== 'local') toast(`Removed "${s.title}" from your library`);
}

// ---------------------------------------------------------------- playing things
const itemFromPart = p => ({ key: 'p' + p.id, partId: p.id, songId: p.songId, start: p.start, end: p.end, fadeIn: p.fadeIn, fadeOut: p.fadeOut, label: p.name });
const itemFromSong = s => ({ key: 's' + s.id, songId: s.id, start: 0, end: s.duration || 0, fadeIn: 0, fadeOut: 0, label: null });
function shuffled(arr, keepFirst) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.random() * (i + 1) | 0; [a[i], a[j]] = [a[j], a[i]]; }
  if (keepFirst != null) { const k = a.indexOf(keepFirst); [a[0], a[k]] = [a[k], a[0]]; }
  return a;
}
// Play next / Add to queue. Starts playing when nothing is queued yet.
function queueItems(items, next, what) {
  if (!items.length) return;
  const fresh = !engine.queue.length;
  if (fresh) S.queueName = 'Your queue';
  for (const it of items) warm(songById(it.songId));
  engine.enqueue(items, next);
  if (!fresh) toast(`${next ? 'Playing next' : 'Added to queue'}: ${what || items.length + ' items'}`);
}
const queueSongs = (songs, next) => queueItems(songs.map(itemFromSong), next, songs.length === 1 ? songs[0].title : songs.length + ' songs');
function playItems(items, startIdx, name, shuffle = S.settings.shuffle) {
  if (!items.length) return toast('Nothing to play yet');
  let list = items, pos = startIdx ?? 0;
  if (shuffle) { list = shuffled(items, startIdx != null ? items[startIdx] : null); pos = 0; }
  S.queueName = name;
  // look up the next few Audius songs' storage addresses now, so crossfades into them are instant
  for (const it of list.slice(pos, pos + 6)) warm(songById(it.songId));
  engine.setQueue(list, pos);
}
function playMix(mix, idx, shuffle) {
  const parts = mix.parts.map(partById).filter(p => p && songById(p.songId));
  playItems(parts.map(itemFromPart), idx, mix.name, shuffle);
}
function playSongs(songs, idx, name = 'Library') { playItems(songs.map(itemFromSong), idx, name); }

// ---------------------------------------------------------------- router
let route = { name: 'home' };
function parseRoute() {
  const [name = 'home', rawId] = location.hash.replace(/^#\/?/, '').split('/');
  const id = rawId && decodeURIComponent(rawId);
  return { name: ['now', 'home', 'library', 'studio', 'mix', 'search', 'artist', 'liked', 'shared', 'wrapped', 'album'].includes(name) ? name : 'home', id };
}
addEventListener('hashchange', () => {
  const was = route.name;
  route = parseRoute();
  if (was === 'now' && route.name !== 'now' && engine.playing && engine.cur?.kind === 'youtube') {
    engine.pause();
    toast('Paused the YouTube part. Press play to continue it on Now Playing.');
  }
  leaveStudio(); render(true);
});

function render(animate) {
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('on', t.dataset.r === route.name));
  document.body.dataset.route = route.name; // phones show the full player only on Now Playing
  const v = $('view');
  const views = { now: renderNow, home: renderHome, library: renderLibrary, studio: renderStudio, mix: renderMix, search: renderSearch, artist: renderArtist, liked: renderLiked, shared: renderShared, wrapped: renderWrapped, album: renderAlbum };
  if (route.name !== 'now') nowState.flow = null;
  updateDock();
  if (GATED[route.name] && cloud.cloudReady && !cloud.user()) renderSignInGate(v, GATED[route.name]);
  else views[route.name](v);
  if (animate) { v.firstElementChild?.classList.add('view-enter'); v.scrollTop = 0; }
  updatePlayer();
}
const go = h => { if (location.hash === h) render(); else location.hash = h; };

// ---------------------------------------------------------------- HOME
function greeting() { const h = new Date().getHours(); return h < 5 ? 'Good night' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'; }
function emptyLibrary() {
  return `<div class="empty glass"><div class="big-ico">${I.music}</div><h2>Bring your music</h2>
    <p>Drop MP3, M4A, FLAC or WAV files anywhere on this page (they stay on this computer), or search Audius and paste YouTube links in the search bar. Then clip the parts you love in Parts Studio.</p>
    <div class="acts" style="justify-content:center"><button class="pill solid" data-act="add">Add music files</button><a class="pill" href="#/search">Search Audius</a></div></div>`;
}
function renderHome(v) {
  const mixes = S.mixes;
  const hero = mixes.find(m => m.parts.length) || null;
  const recent = [...S.songs].sort((a, b) => b.addedAt - a.addedAt).slice(0, 12);
  v.innerHTML = `<div class="page"><h1>${greeting()}</h1>
    ${!S.songs.length ? emptyLibrary() : `
    ${mixes.length ? `<div class="quick">${likedTile()}${mixes.slice(0, 7).map(m => `<div class="q" data-mix="${m.id}"><div class="art">${mixArt(m)}</div><span class="n">${esc(m.name)}</span><button class="playbtn" data-play-mix="${m.id}" title="Play">${I.play}</button></div>`).join('')}</div>` : ''}
    ${hero ? heroMix(hero) : `<section class="hero glass"><div><div class="eyebrow">Only the good bits</div><h2>Make your first part mix</h2>
      <p>Pick a song, drag over the part you love, and save it to a mix. Encore plays just those parts, crossfaded like a DJ set.</p>
      <div class="acts"><a class="pill solid" href="#/studio">Open Parts Studio</a></div></div><div></div></section>`}
    <div id="recentWrap">${recentShelf()}</div>
    ${Object.keys(S.stats.days).length ? `<a class="wrap-banner glass" href="#/wrapped"><div><div class="eyebrow">Encore Wrapped</div><b>${fmtMins(Object.values(S.stats.days).reduce((x, y) => x + y, 0))} of music so far</b><span>Your top songs, artists and most-replayed parts</span></div><span class="pill solid">Open</span></a>` : ''}
    <div id="discover"></div>
    <div class="shelf-h"><h3>Your part mixes</h3></div>
    <div class="shelf">${mixes.map(m => `<div class="card" data-mix="${m.id}"><div class="cover">${mixArt(m)}<span class="tag">✂ ${plural(m.parts.length, 'PART').toUpperCase()}</span><button class="playbtn" data-play-mix="${m.id}">${I.play}</button></div><b>${esc(m.name)}</b><small>${mixLength(m)}</small></div>`).join('')}
      <div class="card new" data-act="newmix"><div class="cover">+</div><b>New mix</b><small>Start an empty one</small></div></div>
    ${libraryArtists().length ? `<div class="shelf-h"><h3>Your artists</h3></div>${artistCards(libraryArtists().slice(0, 6))}` : ''}
    <div class="shelf-h"><h3>Recently added</h3><a href="#/library">Show all</a></div>
    <div class="shelf">${recent.map((s, i) => `<div class="card" data-play-recent="${i}"><div class="cover" style='${artStyle(s)}'><button class="playbtn">${I.play}</button></div><b>${esc(s.title)}</b><small>${artistLinks(s.artist)}</small></div>`).join('')}</div>`}
  </div>`;
  v.onclick = async e => {
    const rc = e.target.closest('[data-recent]');
    if (rc) { const list = recentItems(), r = list[+rc.dataset.recent]; if (r) { if (!S.songs.some(x => x.id === r.song.id)) keep(r.song); playItems([r.item], 0, 'Recently played', false); } return; }
    if (e.target.closest('[data-act=clear-recent]')) { S.history = []; save(); return refreshRecent(); }
    const t = e.target.closest('[data-play-mix],[data-mix],[data-act],[data-play-recent],[data-hero-part]');
    if (!t) return;
    if (t.dataset.playMix) { e.stopPropagation(); playMix(mixById(t.dataset.playMix)); go('#/now'); }
    else if (t.dataset.mix) go('#/mix/' + t.dataset.mix);
    else if (t.dataset.playRecent) playSongs(recent, +t.dataset.playRecent, 'Recently added');
    else if (t.dataset.heroPart) { playMix(hero, +t.dataset.heroPart, false); go('#/now'); }
    else if (t.dataset.act === 'add') (needSignIn('your library') || $('fileIn').click());
    else if (t.dataset.act === 'newmix') { const m = await newMix(); if (m) go('#/mix/' + m.id); }
    else if (t.dataset.act === 'shuffle-hero') { playMix(hero, null, true); go('#/now'); }
  };
  if (S.songs.length) fillDiscover();
}
// ---- recommendations on Home: built from what you clip, like and play
function discoverSeeds() {
  const count = new Map();
  for (const p of S.parts) count.set(p.songId, (count.get(p.songId) || 0) + 1);
  const clipped = [...count].sort((a, b) => b[1] - a[1]).map(([id]) => songById(id)).filter(Boolean);
  const played = recentItems().map(r => r.song).filter(Boolean);
  const liked = S.liked.songs.map(songById).filter(Boolean);
  const out = [], used = new Set();
  const add = (song, title) => { if (song && !used.has(song.id) && out.length < 3) { used.add(song.id); out.push({ song, title }); } };
  add(clipped[0], x => `Because you clipped “${x}”`);
  add(liked[0], x => `Because you liked “${x}”`);
  add(played[0], x => `More like “${x}”`);
  add(clipped[1], x => `Because you clipped “${x}”`);
  add(played[1] || S.songs[0], x => `More like “${x}”`);
  return out;
}
async function fillDiscover() {
  const box = $('discover'); if (!box) return;
  const seeds = discoverSeeds(), owned = new Set(S.songs.map(x => x.id));
  const stations = [...libraryArtists().slice(0, 4).map(a => ({ artist: a.name, art: a.songs[0] })), ...seeds.map(x => ({ song: x.song, art: x.song }))].slice(0, 6);
  box.innerHTML = seeds.map((x, i) => `<div class="shelf-h"><h3>${esc(x.title(x.song.title.length > 34 ? x.song.title.slice(0, 32) + '…' : x.song.title))}</h3><button class="mini-pill" data-radio-seed="${i}">${I.radio} Start radio</button></div><div data-shelf="${i}">${skeletonCards(6)}</div>`).join('')
    + (stations.length ? `<div class="shelf-h"><h3>Radio stations for you</h3></div><div class="shelf">${stations.map((x, i) => `<div class="card station" data-station="${i}"><div class="cover ${x.artist ? 'round' : ''}" style='${artStyle(x.art)}'><span class="tag">${I.radio} RADIO</span><button class="playbtn">${I.play}</button></div><b>${esc(x.artist || x.song.title)}</b><small>${x.artist ? 'Artist radio' : esc(x.song.artist)}</small></div>`).join('')}</div>` : '');
  const lists = [];
  box.onclick = e => {
    const st = e.target.closest('[data-station]'); if (st) { const x = stations[+st.dataset.station]; return startRadio(x.artist ? { artist: x.artist } : { song: x.song }); }
    const rs = e.target.closest('[data-radio-seed]'); if (rs) return startRadio({ song: seeds[+rs.dataset.radioSeed].song });
    const c = e.target.closest('[data-r]'), sh = e.target.closest('[data-shelf]');
    if (c && sh && !e.target.closest('a')) { e.stopPropagation(); streamAction(lists[+sh.dataset.shelf]?.[+c.dataset.r], e.target.closest('[data-ra]')?.dataset.ra || 'play'); }
  };
  const pools = await Promise.all(seeds.map(x => cached('rec:' + x.song.id, () => radioPool({ song: x.song })).then(r => r.pool, () => [])));
  if (!box.isConnected) return;
  const taken = new Set(owned); // each shelf gets different songs
  seeds.forEach((x, i) => {
    const el = box.querySelector(`[data-shelf="${i}"]`);
    const pick = radioMix([], pools[i].filter(t => !taken.has(t.id)), 12);
    pick.forEach(t => taken.add(t.id));
    lists[i] = pick;
    if (pick.length) el.innerHTML = streamCards(pick);
    else { el.previousElementSibling?.remove(); el.remove(); }
  });
}
function mixLength(m) {
  const ps = m.parts.map(partById).filter(Boolean);
  const sec = ps.reduce((a, p) => a + p.end - p.start, 0);
  return `${plural(ps.length, 'part')} · ${Math.max(1, Math.round(sec / 60))} min`;
}
function heroMix(m) {
  const ps = m.parts.map(partById).filter(Boolean);
  const songs = new Set(ps.map(p => p.songId)).size;
  return `<section class="hero glass"><div><div class="eyebrow">Only the good bits</div><h2>${esc(m.name)}</h2>
    <p>${plural(ps.length, 'part')} from ${plural(songs, 'song')}. Only the parts you love, crossfaded together.</p>
    <div class="acts"><button class="playbtn" data-play-mix="${m.id}" title="Play">${I.play}</button>
      <a class="pill" href="#/studio">✂ Clip a new part</a><button class="pill" data-act="shuffle-hero">Shuffle</button></div></div>
    <div class="mini-parts">${ps.slice(0, 4).map((p, i) => { const s = songById(p.songId); return `<div class="mp" data-hero-part="${i}"><div class="art" style='${artStyle(s)}'></div><div><b>${esc(p.name)}</b><small>${esc(songTitle(s))}</small></div><time>${fmt(p.end - p.start)}</time></div>`; }).join('')}</div></section>`;
}
async function newMix() {
  if (needSignIn('mixes')) return null;
  const name = await dialog({ title: 'New part mix', value: 'My mix ' + (S.mixes.length + 1), ok: 'Create' });
  if (!name) return null;
  const m = { id: uid(), name, parts: [] };
  S.mixes.push(m); save();
  return m;
}

// ---------------------------------------------------------------- LIBRARY
let libTab = 'songs';
let libFilter = '';
const SORTS = {
  added: { label: 'Recently added', cmp: (a, b) => (b.addedAt || 0) - (a.addedAt || 0) },
  title: { label: 'Title', cmp: (a, b) => a.title.localeCompare(b.title) },
  artist: { label: 'Artist', cmp: (a, b) => a.artist.localeCompare(b.artist) || (a.album || '').localeCompare(b.album || '') || a.title.localeCompare(b.title) },
  played: { label: 'Most played', cmp: (a, b) => (S.stats.songs[b.id]?.s || 0) - (S.stats.songs[a.id]?.s || 0) },
  length: { label: 'Length', cmp: (a, b) => (b.duration || 0) - (a.duration || 0) },
};
const sortSongs = (list, by) => [...list].sort((SORTS[by] || SORTS.added).cmp);
// Albums come from the tags of your own files (Audius and YouTube don't give albums).
const albumKey = s => `${s.album} — ${splitArtists(s.artist)[0] || ''}`;
function albumList() {
  const m = new Map();
  for (const s of S.songs) if (s.album) { const k = albumKey(s); if (!m.has(k)) m.set(k, { key: k, name: s.album, artist: splitArtists(s.artist)[0] || s.artist, songs: [] }); m.get(k).songs.push(s); }
  return [...m.values()].sort((a, b) => a.name.localeCompare(b.name));
}
function renderAlbum(v) {
  const a = albumList().find(x => x.key === route.id);
  if (!a) return go('#/library');
  const songs = [...a.songs].sort((x, y) => (x.track || 0) - (y.track || 0) || (x.addedAt || 0) - (y.addedAt || 0));
  const sec = songs.reduce((t, s) => t + (s.duration || 0), 0);
  const parts = id => S.parts.filter(p => p.songId === id).length;
  v.innerHTML = `<div class="page"><div class="mixhead"><div class="cover"><div style='width:100%;height:100%;${artStyle(songs[0])}'></div></div><div>
    <div class="eyebrow">Album</div><h1>${esc(a.name)}</h1><p>${artistLinks(a.artist)} · ${plural(songs.length, 'song')} · ${Math.max(1, Math.round(sec / 60))} min</p>
    <div class="acts"><button class="playbtn" data-act="play" title="Play">${I.play}</button><button class="pill" data-act="shuffle">Shuffle</button><button class="pill" data-act="radio">${I.radio} Radio</button></div></div></div>
    <div class="rows glass">${songs.map((s, i) => `<div class="r" data-i="${i}" data-warm="${esc(s.id)}" data-song="${esc(s.id)}"><span class="idx">${i + 1}</span><div class="art" style='${artStyle(s)}'></div><div><b>${esc(s.title)}</b><small>${artistLinks(s.artist)}</small></div><span class="hide-sm"></span><span class="hide-sm">${parts(s.id) ? `<span class="chip-n">✂ ${parts(s.id)}</span>` : ''}</span><span class="num">${fmt(s.duration)}</span><span class="acts" style="display:flex"><button class="ico" data-a="play" title="Play">${I.play}</button>${likeBtn('s', s.id)}</span></div>`).join('')}</div></div>`;
  v.onclick = e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'play') return playSongs(songs, 0, a.name);
    if (act === 'shuffle') return playItems(songs.map(itemFromSong), null, a.name, true);
    if (act === 'radio') return startRadio({ song: songs[0] });
    const r = e.target.closest('.r[data-i]');
    if (r && e.target.closest('[data-a=play]')) playSongs(songs, +r.dataset.i, a.name);
  };
  v.ondblclick = e => { const r = e.target.closest('.r[data-i]'); if (r && !e.target.closest('button')) playSongs(songs, +r.dataset.i, a.name); };
}
function renderLibrary(v) {
  const q = $('q').value.trim().toLowerCase();
  const match = s => !q || [s.title, s.artist, s.album, s.genre].some(x => x?.toLowerCase().includes(q));
  const partCount = new Map(); for (const p of S.parts) partCount.set(p.songId, (partCount.get(p.songId) || 0) + 1);
  const F = { files: s => s.provider === 'local', audius: s => s.provider === 'audius', youtube: s => s.provider === 'youtube', liked: s => isLiked('s', s.id), parts: s => partCount.has(s.id) };
  const songs = sortSongs(S.songs.filter(s => match(s) && (!libFilter || F[libFilter](s))), S.settings.libSort);
  const parts = S.parts.filter(p => { const s = songById(p.songId); return !q || p.name.toLowerCase().includes(q) || (s && match(s)); });
  const nowKey = engine.now()?.it.key;
  v.innerHTML = `<div class="page">
    <div class="lib-head"><h1>${q ? `Results for “${esc($('q').value.trim())}”` : 'Library'}</h1><button class="pill" data-act="newmix">${'＋'} New mix</button><button class="pill solid" data-act="add">Add music files</button></div>
    <div class="seg-tabs"><button data-tab="songs" class="${libTab === 'songs' ? 'on' : ''}">Songs · ${songs.length}</button><button data-tab="parts" class="${libTab === 'parts' ? 'on' : ''}">Parts · ${parts.length}</button>${albumList().length ? `<button data-tab="albums" class="${libTab === 'albums' ? 'on' : ''}">Albums · ${albumList().length}</button>` : ''}<button data-tab="mixes" class="${libTab === 'mixes' ? 'on' : ''}">Mixes · ${S.mixes.length}</button></div>
    ${libTab === 'songs' ? `<div class="lib-tools"><div class="chips">${[['', 'All'], ['files', 'Files'], ['audius', 'Audius'], ['youtube', 'YouTube'], ['liked', 'Liked'], ['parts', 'Has parts']].filter(([k]) => !k || S.songs.some(F[k])).map(([k, l]) => `<button class="chip ${libFilter === k ? 'on' : ''}" data-filter="${k}">${l}</button>`).join('')}</div>
      <label class="sortby">Sort by <select id="libSort">${Object.entries(SORTS).map(([k, x]) => `<option value="${k}" ${S.settings.libSort === k ? 'selected' : ''}>${x.label}</option>`).join('')}</select></label></div>
      ${songs.length ? '' : `<div class="muted-note" style="margin:10px 4px 20px">${S.songs.length ? 'No songs match this filter.' : 'No songs yet. Add music files, or search Audius and paste YouTube links in the search bar.'}</div>`}
      <div class="rows glass" ${songs.length ? '' : 'hidden'}>
      <div class="r head"><span class="idx">#</span><span></span><span>Title</span><span class="hide-sm">Album</span><span class="hide-sm">Parts</span><span>Time</span><span></span></div>
      ${songs.map((s, i) => { const n = S.parts.filter(p => p.songId === s.id).length; return `<div class="r ${nowKey === 's' + s.id ? 'playing' : ''}" data-i="${i}" data-warm="${esc(s.id)}" data-song="${esc(s.id)}">
        <span class="idx">${i + 1}</span><div class="art" style='${artStyle(s)}'></div><div><b>${esc(s.title)}</b><small>${artistLinks(s.artist)}</small></div>
        <span class="muted hide-sm">${s.album ? `<a href="#/album/${encodeURIComponent(albumKey(s))}" class="alb">${esc(s.album)}</a>` : sourceBadge(s)}</span><span class="hide-sm">${n ? `<span class="chip-n">✂ ${n}</span>` : ''}</span><span class="num">${fmt(s.duration)}</span>
        <span class="acts" style="display:flex"><button class="ico" data-a="play" title="Play">${I.play}</button>${likeBtn('s', s.id)}<button class="ico" data-a="next" title="Play next">${I.next}</button><button class="ico" data-a="queue" title="Add to queue">${I.addq}</button><button class="ico" data-a="clip" title="Clip a part">${I.scissors}</button><button class="ico" data-a="del" title="Remove">${I.trash}</button><button class="ico" data-more title="More options">${I.more}</button></span></div>`; }).join('')}
    </div>` : libTab === 'parts' ? partRows(parts, 'lib') : libTab === 'albums' ? `<div class="shelf">${albumList().map(a => `<a class="card" href="#/album/${encodeURIComponent(a.key)}"><div class="cover" style='${artStyle(a.songs[0])}'></div><b>${esc(a.name)}</b><small>${esc(a.artist)} · ${plural(a.songs.length, 'song')}</small></a>`).join('')}</div>` : `<div class="shelf">${likedCard()}${S.mixes.map(m => `<div class="card" data-mix="${m.id}"><div class="cover">${mixArt(m)}<span class="tag">✂ ${m.parts.length}</span></div><b>${esc(m.name)}</b><small>${mixLength(m)}</small></div>`).join('')}<div class="card new" data-act="newmix"><div class="cover">+</div><b>New mix</b><small>Start an empty one</small></div></div>`}
  </div>`;
  v.onclick = async e => {
    const tab = e.target.closest('[data-tab]');
    if (tab) { libTab = tab.dataset.tab; return render(); }
    const fc = e.target.closest('[data-filter]');
    if (fc) { libFilter = fc.dataset.filter; return render(); }
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'add') return (needSignIn('your library') || $('fileIn').click());
    if (act === 'newmix') { const m = await newMix(); if (m) go('#/mix/' + m.id); return; }
    const mix = e.target.closest('[data-mix]');
    if (mix) return go('#/mix/' + mix.dataset.mix);
    const row = e.target.closest('.r[data-i]');
    if (!row) return;
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (libTab === 'songs') {
      const s = songs[+row.dataset.i];
      if (a === 'clip') go('#/studio/' + s.id);
      else if (a === 'del') removeSong(s);
      else if (a === 'play') playSongs(songs, +row.dataset.i);
      else if (a === 'next' || a === 'queue') queueSongs([s], a === 'next');
    } else partRowAction(parts, +row.dataset.i, a, null);
  };
  $('libSort') && ($('libSort').onchange = e => { S.settings.libSort = e.target.value; save(); render(); });
  v.ondblclick = e => {
    const row = e.target.closest('.r[data-i]');
    if (!row || e.target.closest('button')) return;
    if (libTab === 'songs') playSongs(songs, +row.dataset.i);
    else playItems(parts.map(itemFromPart), +row.dataset.i, 'All parts');
  };
}
function partRows(parts, ctx) {
  const nowKey = engine.now()?.it.key;
  return `<div class="rows glass">
    <div class="r head"><span class="idx">#</span><span></span><span>Part</span><span class="hide-sm">Where in the song</span><span class="hide-sm">From – to</span><span>Length</span><span></span></div>
    ${parts.map((p, i) => { const s = songById(p.songId); return `<div class="r ${nowKey === 'p' + p.id ? 'playing' : ''}" data-i="${i}" data-warm="${esc(p.songId)}" data-part="${p.id}" ${ctx === 'mix' ? 'draggable="true"' : ''}>
      <span class="idx">${i + 1}</span><div class="art" style='${artStyle(s)}'></div><div><b>${esc(p.name)}</b><small>${esc(songTitle(s))} · ${esc(s?.artist || '')}</small></div>
      <span class="hide-sm"><div class="rangebar"><i style="left:${s ? p.start / s.duration * 100 : 0}%;width:${s ? (p.end - p.start) / s.duration * 100 : 0}%"></i></div></span>
      <span class="num hide-sm">${fmt(p.start)} – ${fmt(p.end)}</span><span class="num">${fmt(p.end - p.start)}</span>
      <span class="acts" style="display:flex"><button class="ico" data-a="play" title="Play from here">${I.play}</button>${likeBtn('p', p.id)}<button class="ico" data-a="next" title="Play next">${I.next}</button><button class="ico" data-a="queue" title="Add to queue">${I.addq}</button><button class="ico" data-a="edit" title="Edit in Parts Studio">${I.scissors}</button>
      <button class="ico" data-a="del" title="${ctx === 'mix' ? 'Remove from this mix' : 'Delete part'}">${ctx === 'mix' ? I.x : I.trash}</button><button class="ico" data-more title="More options">${I.more}</button></span></div>`; }).join('') || `<div class="muted-note">${ctx === 'mix' ? 'This mix is empty. Open Parts Studio, clip a part and add it here.' : 'No parts yet. Clip one in Parts Studio.'}</div>`}
  </div>`;
}
async function partRowAction(parts, i, a, mix) {
  const p = parts[i];
  if (!p) return;
  if (a === 'play') { if (mix) playMix(mix, i, false); else playItems(parts.map(itemFromPart), i, 'All parts', false); }
  else if (a === 'next' || a === 'queue') queueItems([itemFromPart(p)], a === 'next', p.name);
  else if (a === 'edit') go(`#/studio/${p.songId}/${p.id}`);
  else if (a === 'del') {
    if (mix) { mix.parts.splice(i, 1); save(); render(); toast(`Removed from ${mix.name}`); }
    else if (await dialog({ title: `Delete "${p.name}"?`, text: 'It will be removed from every mix.', ok: 'Delete', danger: true })) {
      S.parts = S.parts.filter(x => x !== p);
      S.mixes.forEach(m => m.parts = m.parts.filter(id => id !== p.id));
      save(); render();
    }
  }
}

// ---------------------------------------------------------------- MIX page
function renderMix(v) {
  const m = mixById(route.id);
  if (!m) return go('#/home');
  const parts = m.parts.map(partById).filter(Boolean);
  v.innerHTML = `<div class="page">
    <div class="mixhead"><div class="cover">${mixArt(m)}</div><div>
      <div class="eyebrow">Part mix</div><h1 data-act="rename" title="Click to rename">${esc(m.name)}</h1><p>${mixLength(m)}</p>
      <div class="acts"><button class="playbtn" data-act="play" title="Play">${I.play}</button><button class="pill" data-act="shuffle">${I.shuffle.replace('<svg', '<svg style="display:inline;vertical-align:-3px;margin-right:6px"')}Shuffle</button>
      <a class="pill" href="#/studio">✂ Add a part</a><button class="pill" data-act="share">↗ Share</button><button class="pill" data-act="dup">Duplicate</button><button class="pill danger" data-act="delete">Delete mix</button></div></div></div>
    ${partRows(parts, 'mix')}
    ${parts.length > 1 ? '<div class="muted-note" style="margin-top:8px">Drag rows to change the order.</div>' : ''}
  </div>`;
  v.onclick = async e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'play') { playMix(m, 0, false); go('#/now'); }
    else if (act === 'shuffle') { playMix(m, null, true); go('#/now'); }
    else if (act === 'rename') renameMix(m);
    else if (act === 'share') shareMixLink(m);
    else if (act === 'dup') { const c = duplicateMix(m); go('#/mix/' + c.id); }
    else if (act === 'delete') { if (await dialog({ title: `Delete "${m.name}"?`, text: 'Your songs and parts stay in your library.', ok: 'Delete', danger: true })) { S.mixes = S.mixes.filter(x => x !== m); save(); go('#/home'); } }
    const row = e.target.closest('.r[data-i]');
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (row && a) partRowAction(parts, +row.dataset.i, a, m);
  };
  v.ondblclick = e => { const row = e.target.closest('.r[data-i]'); if (row && !e.target.closest('button')) { playMix(m, +row.dataset.i, false); } };
  let from = -1;
  v.ondragstart = e => { const r = e.target.closest('.r[data-i]'); if (r) { from = +r.dataset.i; e.dataTransfer.effectAllowed = 'move'; } };
  v.ondragover = e => { const r = e.target.closest('.r[data-i]'); if (r && from >= 0) { e.preventDefault(); v.querySelectorAll('.drag-over').forEach(x => x.classList.remove('drag-over')); r.classList.add('drag-over'); } };
  v.ondrop = e => {
    const r = e.target.closest('.r[data-i]');
    if (!r || from < 0) return;
    e.preventDefault();
    const to = +r.dataset.i, [id] = m.parts.splice(from, 1);
    m.parts.splice(to, 0, id); from = -1; save(); render();
  };
  v.ondragend = () => { from = -1; v.querySelectorAll('.drag-over').forEach(x => x.classList.remove('drag-over')); };
}

// ---------------------------------------------------------------- NOW PLAYING (coverflow)
const nowState = { flow: null, queue: null };
function renderNow(v) {
  if (!engine.queue.length) {
    v.innerHTML = `<div class="page"><div class="empty glass"><div class="big-ico">${I.play}</div><h2>Nothing is playing</h2>
      <p>Play a part mix or any song, and it will line up here: what you've played on the left, what's next on the right.</p>
      <a class="pill solid" href="#/home">Go to Home</a></div></div>`;
    nowState.flow = null;
    return;
  }
  document.body.classList.toggle('lyr-on', !!S.settings.lyrics);
  v.innerHTML = `<div class="stage ${S.settings.lyrics ? 'lyr' : ''}" id="stage"><div class="np-label">${esc(S.queueName)}</div><div class="flow" id="flow"></div>
    <button class="pill lyr-btn ${S.settings.lyrics ? 'on' : ''}" data-a="lyrics" title="Show synced lyrics">${I.mic} Lyrics</button>
    ${S.settings.lyrics ? `<div class="lyrics glass" id="lyrics"><div class="lyr-head"><b>Lyrics</b><span class="lyr-sync" title="Adjust if the lyrics run early or late"><button data-lo="-0.5">−0.5s</button><span id="lyrOff"></span><button data-lo="0.5">+0.5s</button></span></div><div class="lyr-body" id="lyrBody"></div></div>` : ''}
    <button class="arrow l glass" data-a="prev" title="Previous">${I.left}</button><button class="arrow r glass" data-a="next" title="Next">${I.right}</button></div>`;
  nowState.flow = $('flow');
  nowState.queue = null;
  v.onclick = e => {
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (a === 'prev') engine.prev();
    if (a === 'next') engine.next();
    if (a === 'lyrics') { S.settings.lyrics = !S.settings.lyrics; save(); lyr.songId = null; return render(); }
    const lo = e.target.closest('[data-lo]');
    if (lo) return nudgeLyrics(+lo.dataset.lo);
    const ln = e.target.closest('.lyr-body p[data-t]');
    if (ln) return seekToLine(+ln.dataset.t);
    const c = e.target.closest('.fc');
    if (c) { const i = +c.dataset.i; if (i === engine.now()?.pos) engine.toggle(); else engine.start(i); }
  };
  layoutFlow();
  if (S.settings.lyrics) showLyrics();
  slideFlow($('stage'));
}
// Slide between songs: swipe or drag the covers sideways, or scroll (trackpad sideways, or the mouse wheel).
function slideFlow(stage) {
  const flow = $('flow');
  if (!stage || !flow) return;
  const jump = steps => { const pos = engine.now()?.pos ?? 0, to = Math.max(0, Math.min(engine.queue.length - 1, pos + steps)); if (to !== pos) engine.start(to); };
  const STEP = () => Math.max(120, flow.clientWidth * 0.55); // drag distance that moves one song
  let acc = 0, quietAt = 0, resetT;
  stage.addEventListener('wheel', e => {
    if (e.target.closest('.lyrics') || e.ctrlKey) return; // the lyrics panel scrolls normally; ctrl+wheel is zoom
    const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    e.preventDefault();
    if (performance.now() < quietAt) return; // one song per gesture: wait for a trackpad's momentum to finish
    acc += d; clearTimeout(resetT); resetT = setTimeout(() => acc = 0, 220);
    if (Math.abs(acc) > 60) { jump(Math.sign(acc)); acc = 0; quietAt = performance.now() + 450; }
  }, { passive: false });
  let drag = null;
  stage.addEventListener('pointerdown', e => {
    if (e.button !== 0 || e.target.closest('button, .lyrics, a')) return;
    drag = { x: e.clientX, y: e.clientY, dx: 0, id: e.pointerId, moved: false };
  });
  stage.addEventListener('pointermove', e => {
    if (!drag || e.pointerId !== drag.id) return;
    drag.dx = e.clientX - drag.x;
    if (!drag.moved && Math.abs(drag.dx) > 8 && Math.abs(drag.dx) > Math.abs(e.clientY - drag.y)) { drag.moved = true; try { stage.setPointerCapture(e.pointerId); } catch {} flow.classList.add('dragging'); }
    if (drag.moved) flow.style.setProperty('--drag', drag.dx * 0.6 + 'px');
  });
  const end = e => {
    if (!drag || e.pointerId !== drag.id) return;
    const { dx, moved } = drag; drag = null;
    flow.classList.remove('dragging'); flow.style.setProperty('--drag', '0px');
    if (!moved) return;
    stage.addEventListener('click', ev => ev.stopPropagation(), { capture: true, once: true }); // a drag is not a click on a cover
    if (Math.abs(dx) > 50) jump(-Math.sign(dx) * Math.max(1, Math.round(Math.abs(dx) / STEP())));
  };
  stage.addEventListener('pointerup', end);
  stage.addEventListener('pointercancel', end);
}
// ---- synced lyrics on Now Playing
const lyr = { songId: null, data: null, idx: -2, itKey: null };
const lyrMsg = t => `<div class="lyr-msg">${t}</div>`;
async function showLyrics() {
  const n = engine.now(), s = n && songById(n.it.songId), body = $('lyrBody');
  if (!s || !body) return;
  if (lyr.songId === s.id && lyr.data && body.dataset.song === s.id) return;
  lyr.songId = s.id; lyr.data = null; lyr.idx = -2; lyr.itKey = null; body.dataset.song = s.id;
  body.innerHTML = lyrMsg('Looking for lyrics…');
  let d;
  try { d = await lyricsFor(s); } catch { if (lyr.songId === s.id) body.innerHTML = lyrMsg('Could not reach the lyrics service.'); return; }
  if (lyr.songId !== s.id || !$('lyrBody')) return;
  lyr.data = d;
  const b = $('lyrBody');
  if (d.none) b.innerHTML = lyrMsg(`No lyrics found for “${esc(s.title)}”.<br><small>Instrumentals and many independent tracks have none.</small>`);
  else if (d.synced) b.innerHTML = `<div class="lyr-pad"></div>${d.lines.map((l, i) => `<p data-i="${i}" data-t="${l.t}">${esc(l.text) || '♪'}</p>`).join('')}<div class="lyr-pad"></div><small class="lyr-src">Lyrics: LRCLIB</small>`;
  else b.innerHTML = `<div class="lyr-msg"><small>${d.original ? `Words from the original, “${esc(d.track)}” by ${esc(d.artist)}. This version's timing may differ.` : "These lyrics aren't time-synced."}</small></div>${d.plain.split('\n').map(t => `<p class="plain">${esc(t) || '&nbsp;'}</p>`).join('')}<small class="lyr-src">Lyrics: LRCLIB</small>`;
  $('lyrOff') && ($('lyrOff').textContent = d.offset ? (d.offset > 0 ? '+' : '') + d.offset + 's' : '');
  document.querySelector('.lyr-sync')?.classList.toggle('hidden', !d.synced);
}
function tickLyrics(n) {
  const body = $('lyrBody');
  if (!body || !n) return;
  if (n.it.songId !== lyr.songId) return showLyrics();
  const d = lyr.data;
  if (!d?.synced) return;
  const k = `${n.it.key}|${n.it.start}|${n.it.end}`; // a YouTube song's end is 0 until the video reports its length
  if (lyr.itKey !== k) { // dim the lines outside the part that's playing
    lyr.itKey = k;
    const whole = !(n.it.end > n.it.start) || n.it.whole;
    body.querySelectorAll('p[data-t]').forEach(p => { const t = +p.dataset.t + d.offset; p.classList.toggle('out', !whole && (t < n.it.start - 0.5 || t > n.it.end)); });
  }
  const i = lineAt(d.lines, n.t - d.offset);
  if (i === lyr.idx) return;
  lyr.idx = i;
  body.querySelector('p.cur')?.classList.remove('cur');
  const p = body.querySelector(`p[data-i="${i}"]`);
  if (p) { p.classList.add('cur'); body.scrollTo({ top: p.offsetTop - body.clientHeight / 2 + p.offsetHeight / 2, behavior: 'smooth' }); }
}
async function nudgeLyrics(dv) {
  const s = songById(lyr.songId); if (!s || !lyr.data) return;
  lyr.data = await setLyricsOffset(s, (lyr.data.offset || 0) + dv);
  lyr.idx = -2; lyr.itKey = null;
  $('lyrOff').textContent = lyr.data.offset ? (lyr.data.offset > 0 ? '+' : '') + lyr.data.offset + 's' : '';
}
function seekToLine(t) {
  const n = engine.now(); if (!n || !lyr.data) return;
  const at = t + (lyr.data.offset || 0);
  if (at < n.it.start - 0.5 || at > n.it.end) return toast('That line is outside this part');
  engine.seek(Math.max(n.it.start, at - 0.2));
}
function layoutFlow() {
  const flow = nowState.flow;
  if (!flow) return;
  const q = engine.queue, cur = engine.now()?.pos ?? 0;
  if (nowState.queue !== q) {
    nowState.queue = q;
    flow.innerHTML = q.map((it, i) => {
      const s = songById(it.songId), word = (s?.title || '').split(/\s+/).sort((a, b) => b.length - a.length)[0] || '';
      return `<div class="fc" data-i="${i}"><div class="bg" style='${artStyle(s)}'></div>${s?.cover || s?.artUrl ? '' : `<div class="word" style="font-size:${Math.min(86, 480 / Math.max(3, word.length))}px">${esc(word)}</div>`}<div class="shade"></div><span class="pos"></span>
        <div class="meta">${it.label ? `<span class="part">✂ ${esc(it.label)} · ${fmt(it.start)}–${fmt(it.end)}</span>` : ''}<b>${esc(songTitle(s))}</b><span>${esc(s?.artist || '')}</span></div></div>`;
    }).join('');
  }
  const w = flow.clientWidth, big = document.body.classList.contains('yt-big');
  [...flow.children].forEach((c, i) => {
    const o = i - cur, ab = Math.abs(o);
    if (ab > 5) { c.style.opacity = 0; c.style.pointerEvents = 'none'; c.style.transform = `translateX(${Math.sign(o) * w * 4}px) translateZ(-900px)`; return; }
    // with a big video in the centre, the other cards move out to its sides
    const half = big ? Math.max(w, $('ytdock').offsetWidth) / 2 : w / 2;
    const x = o ? Math.sign(o) * (half + w * 0.4 + (ab - 1) * w * 0.66) : 0, z = -ab * 170, ry = o ? -Math.sign(o) * 32 : 0, sc = o ? 0.86 : 1;
    c.style.transform = `translateX(${x}px) translateZ(${z}px) rotateY(${ry}deg) scale(${sc})`;
    c.style.zIndex = 20 - ab;
    c.style.opacity = ab > 3 || (big && !o) ? 0 : 1;
    c.style.pointerEvents = ab > 3 ? 'none' : '';
    c.style.filter = o ? `brightness(${0.75 - ab * 0.1})` : 'none';
    c.classList.toggle('current', !o);
    c.querySelector('.pos').textContent = !o ? (engine.playing ? 'NOW' : 'PAUSED') : o > 0 ? (o === 1 ? 'NEXT' : '+' + o) : 'PLAYED';
  });
}


// ---------------------------------------------------------------- streamed songs -> library
async function addToLibrary(song, quiet) {
  if (!quiet && needSignIn('your library')) return null;
  const have = S.songs.find(x => x.id === song.id);
  if (have) return have;
  const s = { ...song, addedAt: Date.now(), color: song.color || hashColor(song.title + song.artist) };
  if (s.artUrl) try { s.color = await coverColor(await (await fetch(s.artUrl)).blob()); } catch { /* art not readable cross-site */ }
  remote.delete(s.id);
  S.songs.push(s);
  await db.putSong(s);
  if (!quiet) toast(`Saved "${s.title}" to your library`);
  return s;
}
const keep = song => { if (!S.songs.some(x => x.id === song.id)) remote.set(song.id, song); return song; };

// Cards for streamed results (Audius tracks, YouTube videos). data-r indexes `list`.
// Placeholder cards with a shimmer while Audius answers (it takes about 1.5 s), so the page never jumps.
const skeletonCards = (n = 6) => `<div class="shelf">${'<div class="card skel"><div class="cover"></div><b></b><small></small></div>'.repeat(n)}</div>`;
const seen = new Map(); // streamed songs shown on screen, so hovering one can warm it up
function streamCards(list) {
  list.forEach(t => seen.set(t.id, t));
  return `<div class="shelf">${list.map((t, i) => { const saved = S.songs.some(x => x.id === t.id); return `<div class="card" data-r="${i}" data-warm="${esc(t.id)}">
    <div class="cover" style='${artStyle(t)}'><span class="tag">${t.provider === 'youtube' ? 'YOUTUBE' : 'AUDIUS'}</span><button class="playbtn" data-ra="play" title="Play">${I.play}</button></div>
    <b title="${esc(t.title)}">${esc(t.title)}</b><small>${artistLinks(t.artist)}${t.duration ? ' · ' + fmt(t.duration) : ''}${t.plays > 999 ? ' · ' + Intl.NumberFormat('en', { notation: 'compact' }).format(t.plays) + ' plays' : ''}</small>
    <div class="card-acts"><button class="mini-pill" data-ra="clip">✂ Clip</button><button class="mini-pill ic" data-ra="next" title="Play next">${I.next}</button><button class="mini-pill ic" data-ra="queue" title="Add to queue">${I.addq}</button><button class="mini-pill" data-ra="save" ${saved ? 'disabled' : ''}>${saved ? '✓ Saved' : '＋ Save'}</button></div></div>`; }).join('')}</div>`;
}
async function streamAction(t, a) {
  if (!t || !a) return;
  if (a === 'play') { keep(t); playItems([itemFromSong(t)], 0, t.provider === 'youtube' ? 'YouTube' : 'Audius', false); }
  else if (a === 'save') { await addToLibrary(t); render(); }
  else if (a === 'next' || a === 'queue') { keep(t); queueSongs([t], a === 'next'); }
  else if (a === 'clip') { const s = await addToLibrary(t, true); go('#/studio/' + encodeURIComponent(s.id)); }
}

// ---------------------------------------------------------------- SEARCH
const searchCache = new Map();
function cached(key, fn) {
  if (!searchCache.has(key)) { const p = fn(); searchCache.set(key, p); p.catch(() => searchCache.delete(key)); }
  return searchCache.get(key);
}
function libraryArtists() {
  const m = new Map();
  for (const s of S.songs) for (const n of splitArtists(s.artist)) {
    const k = n.toLowerCase();
    if (!m.has(k)) m.set(k, { name: n, songs: [], parts: 0 });
    const e = m.get(k);
    e.songs.push(s);
    e.parts += S.parts.filter(p => p.songId === s.id).length;
  }
  return [...m.values()].sort((a, b) => b.parts - a.parts || b.songs.length - a.songs.length);
}
const artistCards = list => `<div class="shelf">${list.map(a => `<a class="card" href="#/artist/${encodeURIComponent(a.name)}"><div class="cover round" style='${artStyle(a.songs[0])}'></div><b>${esc(a.name)}</b><small>${plural(a.songs.length, 'song')}${a.parts ? ' · ' + plural(a.parts, 'part') : ''}</small></a>`).join('')}</div>`;

// ---- search filters and recent searches
let searchFilter = 'all';
const recentSearches = () => { try { return JSON.parse(localStorage.getItem('encore.searches')) || []; } catch { return []; } };
function noteSearch(q) {
  q = q.trim(); if (q.length < 2) return;
  localStorage.setItem('encore.searches', JSON.stringify([q, ...recentSearches().filter(x => x.toLowerCase() !== q.toLowerCase())].slice(0, 8)));
}
function renderSearch(v) {
  const raw = $('q').value.trim(), ql = raw.toLowerCase(), ytId = parseYouTube(raw);
  const match = s => [s.title, s.artist, s.album].some(x => x?.toLowerCase().includes(ql));
  const songs = ql ? S.songs.filter(match) : [];
  const parts = ql ? S.parts.filter(p => p.name.toLowerCase().includes(ql) || match(songById(p.songId) || {})) : [];
  const artists = ql ? libraryArtists().filter(a => a.name.toLowerCase().includes(ql)) : [];
  let remoteList = [];
  const show = k => !raw || searchFilter === 'all' || searchFilter === k;
  v.innerHTML = `<div class="page">
    <h1>${ytId ? 'YouTube link' : raw ? `Results for “${esc(raw)}”` : 'Search'}</h1>
    ${raw && !ytId ? `<div class="chips sfilter">${[['all', 'All'], ['songs', 'Songs'], ['parts', 'Parts'], ['artists', 'Artists'], ['audius', 'Audius']].map(([k, l]) => `<button class="chip ${searchFilter === k ? 'on' : ''}" data-sf="${k}">${l}</button>`).join('')}</div>` : ''}
    ${!raw && recentSearches().length ? `<div class="shelf-h"><h3>Recent searches</h3><button class="link-btn" data-act="clear-searches">Clear</button></div><div class="chips recent-q" style="margin:0 0 26px">${recentSearches().map((x, i) => `<button class="chip" data-rq="${i}">${esc(x)}</button>`).join('')}</div>` : ''}
    ${!raw ? `<div class="paste glass"><b>Clip from YouTube</b><span>Paste a YouTube link in the search bar to play or clip any video.</span></div>` : ''}
    ${ytId ? '<div id="ytRes"><div class="muted-note">Looking up the video…</div></div>' : ''}
    ${artists.length && show('artists') ? `<div class="shelf-h"><h3>Artists</h3></div>${artistCards(artists.slice(0, searchFilter === 'artists' ? 60 : 6))}` : ''}
    ${songs.length && show('songs') ? `<div class="shelf-h"><h3>In your library</h3></div><div class="rows glass" style="margin-bottom:30px">${songs.slice(0, searchFilter === 'songs' ? 200 : 8).map((s, i) => `<div class="r" data-ls="${i}" data-warm="${esc(s.id)}" data-song="${esc(s.id)}"><span class="idx">${i + 1}</span><div class="art" style='${artStyle(s)}'></div><div><b>${esc(s.title)}</b><small>${artistLinks(s.artist)}</small></div><span class="hide-sm">${sourceBadge(s)}</span><span></span><span class="num">${fmt(s.duration)}</span><span class="acts" style="display:flex"><button class="ico" data-a="play" title="Play">${I.play}</button><button class="ico" data-a="next" title="Play next">${I.next}</button><button class="ico" data-a="queue" title="Add to queue">${I.addq}</button><button class="ico" data-a="clip" title="Clip a part">${I.scissors}</button></span></div>`).join('')}</div>` : ''}
    ${parts.length && show('parts') ? `<div class="shelf-h"><h3>Your parts</h3></div>${partRows(parts.slice(0, searchFilter === 'parts' ? 200 : 8), 'lib')}<div style="height:30px"></div>` : ''}
    ${raw && !ytId && searchFilter !== 'all' && searchFilter !== 'audius' && !{ songs, parts, artists }[searchFilter].length ? `<div class="muted-note" style="margin-bottom:20px">No ${searchFilter} in your library match “${esc(raw)}”.</div>` : ''}
    ${ytId || !show('audius') ? '' : `<div class="shelf-h"><h3>${raw ? 'On Audius' : 'Trending on Audius'}</h3><small>Free, full tracks from independent artists</small></div><div id="auRes">${skeletonCards()}</div>`}
  </div>`;
  const token = renderSearch.token = {};
  if (ytId) cached('yt:' + ytId, () => youtubeInfo(ytId)).then(t => {
    if (renderSearch.token !== token) return;
    remoteList = [S.songs.find(x => x.id === t.id) || t];
    $('ytRes').innerHTML = streamCards(remoteList);
  });
  else if (show('audius')) cached('au:' + ql, () => ql ? audius.search(raw) : audius.trending()).then(list => {
    if (renderSearch.token !== token || !$('auRes')) return;
    remoteList = list;
    list.slice(0, 8).forEach(warm); // look up where the top results are stored before anyone clicks
    $('auRes').innerHTML = list.length ? streamCards(list) : '<div class="muted-note">Nothing on Audius for that. Mainstream releases are rarely there; paste a YouTube link instead.</div>';
  }).catch(e => { if ($('auRes')) $('auRes').innerHTML = `<div class="muted-note">Could not reach Audius: ${esc(e.message)}</div>`; });
  v.onclick = e => {
    const sf = e.target.closest('[data-sf]'); if (sf) { searchFilter = sf.dataset.sf; return render(); }
    const rq = e.target.closest('[data-rq]'); if (rq) { $('q').value = recentSearches()[+rq.dataset.rq]; return render(); }
    if (e.target.closest('[data-act=clear-searches]')) { localStorage.removeItem('encore.searches'); return render(); }
    if (raw && !ytId && e.target.closest('button, a, .r, .card')) noteSearch(raw); // a search that led somewhere is worth remembering
    const card = e.target.closest('[data-r]');
    if (card) { const a = e.target.closest('[data-ra]')?.dataset.ra; if (a) { e.preventDefault(); streamAction(remoteList[+card.dataset.r], a); } return; }
    const lr = e.target.closest('[data-ls]');
    if (lr) { const a = e.target.closest('[data-a]')?.dataset.a, i = +lr.dataset.ls; if (a === 'play') playSongs(songs, i, 'Search'); if (a === 'next' || a === 'queue') queueSongs([songs[i]], a === 'next'); if (a === 'clip') go('#/studio/' + encodeURIComponent(songs[i].id)); return; }
    const pr = e.target.closest('.r[data-i]');
    if (pr) partRowAction(parts, +pr.dataset.i, e.target.closest('[data-a]')?.dataset.a, null);
  };
}

// ---------------------------------------------------------------- ARTIST
function renderArtist(v) {
  const name = route.id || '', nl = name.toLowerCase();
  const isTheirs = s => splitArtists(s.artist).some(n => n.toLowerCase() === nl);
  const songs = S.songs.filter(isTheirs);
  const parts = S.parts.filter(p => { const s = songById(p.songId); return s && isTheirs(s); });
  let remoteList = [];
  v.innerHTML = `<div class="page">
    <div class="mixhead"><div class="cover round" style='${artStyle(songs[0])}'></div><div>
      <div class="eyebrow">Artist</div><h1>${esc(name)}</h1><p>${plural(songs.length, 'song')} in your library · ${plural(parts.length, 'part')}</p>
      <div class="acts">${parts.length ? `<button class="playbtn" data-act="parts" title="Play their parts">${I.play}</button>` : ''}
        ${songs.length ? `<button class="pill" data-act="songs">Play all songs</button>` : ''}<button class="pill" data-act="radio">${I.radio} Radio</button>
        <a class="pill" href="https://www.youtube.com/results?search_query=${encodeURIComponent(name)}" target="_blank" rel="noopener">Find on YouTube ↗</a></div></div></div>
    ${parts.length ? `<div class="shelf-h"><h3>Your favourite parts</h3></div>${partRows(parts, 'lib')}<div style="height:30px"></div>` : ''}
    ${songs.length ? `<div class="shelf-h"><h3>In your library</h3></div><div class="rows glass" style="margin-bottom:30px">${songs.map((s, i) => `<div class="r" data-ls="${i}" data-warm="${esc(s.id)}" data-song="${esc(s.id)}"><span class="idx">${i + 1}</span><div class="art" style='${artStyle(s)}'></div><div><b>${esc(s.title)}</b><small>${esc(s.album || '')}</small></div><span class="hide-sm">${sourceBadge(s)}</span><span></span><span class="num">${fmt(s.duration)}</span><span class="acts" style="display:flex"><button class="ico" data-a="play" title="Play">${I.play}</button><button class="ico" data-a="next" title="Play next">${I.next}</button><button class="ico" data-a="queue" title="Add to queue">${I.addq}</button><button class="ico" data-a="clip" title="Clip a part">${I.scissors}</button></span></div>`).join('')}</div>` : ''}
    <div class="shelf-h" id="auHead"><h3>On Audius</h3></div><div id="auRes"><div class="muted-note">Looking for ${esc(name)} on Audius…</div></div>
    <div class="paste glass"><b>Their famous songs on YouTube?</b><span>Mainstream releases are mostly on YouTube, not Audius. Open “Find on YouTube”, copy a song's link and paste it in the search bar. It will show up here once you save or clip it.</span></div>
  </div>`;
  const token = renderArtist.token = {};
  cached('artist:' + nl, async () => ({ profile: await audius.artist(name), related: await audius.search(name) })).then(({ profile, related }) => {
    if (renderArtist.token !== token || !$('auRes')) return;
    if (profile?.tracks.length) {
      remoteList = profile.tracks;
      if (!songs.length && profile.photo) v.querySelector('.mixhead .cover').style.cssText = `background:url("${profile.photo}") center/cover, rgba(255,255,255,.08)`;
      v.querySelector('#auHead').innerHTML = `<h3>Most played on Audius</h3><small>${profile.followers.toLocaleString()} followers</small>`;
      $('auRes').innerHTML = streamCards(remoteList);
      return;
    }
    remoteList = related;
    $('auRes').innerHTML = related.length ? `<div class="muted-note" style="margin-bottom:8px">${esc(name)} doesn't have an Audius profile. Related tracks:</div>` + streamCards(related)
      : `<div class="muted-note">${esc(name)} isn't on Audius.</div>`;
  }).catch(e => { if ($('auRes')) $('auRes').innerHTML = `<div class="muted-note">Could not reach Audius: ${esc(e.message)}</div>`; });
  v.onclick = e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'parts') { playItems(parts.map(itemFromPart), 0, name, false); go('#/now'); return; }
    if (act === 'songs') { playSongs(songs, 0, name); return; }
    if (act === 'radio') { startRadio({ artist: name }); return; }
    const card = e.target.closest('[data-r]');
    if (card) { const a = e.target.closest('[data-ra]')?.dataset.ra; if (a) { e.preventDefault(); streamAction(remoteList[+card.dataset.r], a); } return; }
    const lr = e.target.closest('[data-ls]');
    if (lr) { const a = e.target.closest('[data-a]')?.dataset.a, i = +lr.dataset.ls; if (a === 'play') playSongs(songs, i, name); if (a === 'next' || a === 'queue') queueSongs([songs[i]], a === 'next'); if (a === 'clip') go('#/studio/' + encodeURIComponent(songs[i].id)); return; }
    const pr = e.target.closest('.r[data-i]');
    if (pr) partRowAction(parts, +pr.dataset.i, e.target.closest('[data-a]')?.dataset.a, null);
  };
}

// ---------------------------------------------------------------- PARTS STUDIO
const st = { songId: null, a: 0, b: 30, partId: null, name: '', fadeIn: 0.8, fadeOut: 1.5, mixIds: new Set(), zoom: 1, ph: null, loop: true, sug: null, filter: '' };
function leaveStudio() { engine.stopPreview(); st.pvr?.stop(); st.pvr = null; clearInterval(st.ytIv); st.ytp = null; }
// Defaults for a new part: the suggested best part, or a 30 s window when there is no waveform (YouTube).
function defaultRange(s) {
  if (st.sug) return { a: st.sug.start, b: st.sug.end };
  const d = s.duration || 60, a = Math.min(30, d * 0.3);
  return { a, b: Math.min(d, a + 30) };
}
function loadStudio(songId, partId) {
  const s = songById(songId);
  if (!s) return;
  const p = partId ? partById(partId) : null;
  st.songId = s.id; st.partId = p?.id || null; st.sug = s.peaks ? bestPart(s.peaks, s.duration) : null;
  if (p) Object.assign(st, { a: p.start, b: p.end, name: p.name, fadeIn: p.fadeIn, fadeOut: p.fadeOut });
  else { const r = defaultRange(s); Object.assign(st, { a: r.a, b: r.b, name: '', fadeIn: 0.8, fadeOut: 1.5 }); }
  st.mixIds = new Set(p ? S.mixes.filter(m => m.parts.includes(p.id)).map(m => m.id) : (S.mixes[0] ? [S.mixes[0].id] : []));
  st.ph = st.a; st.zoom = 1;
}

const FLAT = new Float32Array(300).fill(0.35);
const sourceBadge = s => s?.provider === 'audius' ? `<span class="src au">Audius</span>`
  : s?.provider === 'youtube' ? `<span class="src yt">YouTube</span>` : '';
// "A, B & C feat. D" -> ["A", "B", "C", "D"]
const splitArtists = a => String(a || '').split(/\s*(?:,|&|\bfeat\.?|\bft\.?|\bx\b|\/)\s*/i).map(x => x.trim()).filter(Boolean);
const artistLinks = a => splitArtists(a).map(n => `<a class="artist-link" href="#/artist/${encodeURIComponent(n)}">${esc(n)}</a>`).join(', ') || esc(a);

function ytPreviewer(s) {
  st.ytp = new YouTubePlayer($('ytStudio'));
  let on = false, to = 0, onEnd = null;
  clearInterval(st.ytIv);
  st.ytIv = setInterval(() => {
    if (!on || !st.ytp) return;
    st.ytp.setVolume(engine.volume);
    if (st.ytp.time() >= to - 0.05) { on = false; st.ytp.pause(); onEnd?.(); }
  }, 50);
  return {
    play(from, end, cb) { if (engine.playing) engine.pause(); on = true; to = end; onEnd = cb; return st.ytp.play(from); },
    stop() { on = false; st.ytp?.pause(); },
    time: () => (on ? st.ytp?.time() : null) ?? null,
    active: () => on,
  };
}

// Audius tracks are downloaded once in full to draw the waveform; after that, parts only fetch their slice.
async function studioDownload(v, s) {
  v.innerHTML = `<div class="page"><div class="empty glass"><div class="big-ico" style='${artStyle(s)};background-size:cover'></div>
    <h2>${esc(s.title)}</h2><p>Downloading the track from Audius to draw its waveform (${fmt(s.duration)}${s.duration > 900 ? ', a long one, so this takes a while' : ''}).</p>
    <div class="progress"><i id="dlBar"></i></div><p class="muted-note" id="dlTxt">Starting…</p></div></div>`;
  try {
    const { buf } = await loadAudio(engine.ctx, s, 0, s.duration, (f, bytes) => {
      const bar = $('dlBar'); if (!bar) return;
      bar.style.width = (f * 100).toFixed(1) + '%';
      $('dlTxt').textContent = `${(bytes / 1048576).toFixed(1)} MB${f ? ` · ${Math.round(f * 100)}%` : ''}`;
    });
    s.peaks = computePeaks(buf, 1200);
    s.duration = buf.duration;
    if (S.songs.includes(s)) await db.putSong(s);
    if (route.name === 'studio' && st.songId === s.id) { loadStudio(s.id, st.partId); render(); }
  } catch (e) {
    if ($('dlTxt')) $('dlTxt').textContent = 'Download failed: ' + e.message;
  }
}

function renderStudio(v) {
  if (!S.songs.length) { v.innerHTML = `<div class="page">${emptyLibrary()}</div>`; bindEmpty(v); return; }
  const want = route.id && songById(route.id) ? route.id : st.songId && songById(st.songId) ? st.songId : S.songs[0].id;
  const wantPart = location.hash.split('/')[3] || null;
  if (want !== st.songId || (wantPart && wantPart !== st.partId)) loadStudio(want, wantPart);
  const s = songById(st.songId);
  if (s.provider === 'audius' && !s.peaks) return studioDownload(v, s);
  const isYT = s.provider === 'youtube';
  st.markLyr = null; // set again below once this song's lyrics load
  v.innerHTML = `<div class="studio">
    <section class="panel glass">
      <div class="s-head">${isYT ? '<div class="ytstudio"><div id="ytStudio"></div></div>' : `<div class="art" style='${artStyle(s)}'></div>`}<div><h1>${esc(s.title)}</h1><p>${artistLinks(s.artist)} · ${s.duration ? fmt(s.duration) : 'loading length…'} ${sourceBadge(s)}</p></div><div class="sp"></div>
        ${s.peaks ? '<button class="pill" id="sBest" title="Select the loudest stretch">✦ Find the best part</button>' : ''}</div>
      <div class="editor"><div class="ruler" id="ruler"></div>
        <div class="wave ${s.peaks ? '' : 'nopeaks'}" id="wave"><canvas id="cv"></canvas>${s.peaks ? '' : '<div class="wave-note">YouTube does not give access to the audio, so there is no waveform. Play the video and use I / O to mark the part.</div>'}<div class="sug" id="sug" title="Use this suggestion"></div><div class="sugl" id="sugl">✦ Likely chorus</div>
          <div class="sel" id="sel"><span class="flag a" id="fa"></span><span class="flag b" id="fb"></span><span class="hd a" data-h="a"></span><span class="hd b" data-h="b"></span></div>
          <div class="playhead" id="ph"></div></div>
        <div class="mapbar" id="map"></div></div>
      <div class="tools">
        <button class="playbtn" id="sPlay" title="Preview (Space)">${I.play}</button>
        <button class="sq ${st.loop ? 'on' : ''}" id="sLoop" title="Loop the part while previewing">${I.loop}</button>
        <span class="len"><b id="len"></b>part length</span>
        <div class="zoom">Zoom <input type="range" min="1" max="8" step="0.1" value="${st.zoom}" id="sZoom"></div>
      </div>
      <div class="form">
        <div class="field"><label for="sName">Name this part</label><input id="sName" placeholder="Chorus, the drop, guitar solo…" value="${esc(st.name)}" maxlength="60"></div>
        <div class="field"><label>Fade in</label><div class="fade"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 20 21 4v16z"/></svg><input type="range" min="0" max="5" step="0.1" value="${st.fadeIn}" id="sFi"><span id="sFiV"></span></div></div>
        <div class="field"><label>Fade out</label><div class="fade"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 4v16h18z"/></svg><input type="range" min="0" max="5" step="0.1" value="${st.fadeOut}" id="sFo"><span id="sFoV"></span></div></div>
      </div>
      <div class="chips" id="sMixes"></div>
      <div class="save">${st.partId ? `<button class="pill danger" id="sDel">Delete part</button>` : ''}<span class="sp"></span>
        ${st.partId ? `<button class="pill" id="sNew">New part</button>` : ''}<button class="pill solid" id="sSave">${st.partId ? 'Save changes' : 'Save part'}</button></div>
    </section>
    <div class="side">
      <section class="panel glass"><h3>Parts in this song</h3><div id="sParts"></div>
        <div class="kbd"><kbd>Space</kbd> preview · <kbd>I</kbd> / <kbd>O</kbd> start or end at playhead · <kbd>←</kbd><kbd>→</kbd> move start · <kbd>Shift</kbd>+<kbd>←</kbd><kbd>→</kbd> move end</div></section>
      <section class="panel glass lyrpick"><h3>Pick by lyrics</h3><div id="sLyr"><div class="muted-note">Looking for lyrics…</div></div></section>
      <section class="panel glass songs"><h3>Your songs</h3><input id="sFilter" placeholder="Find a song" value="${esc(st.filter)}"><div class="slist" id="sSongs"></div></section>
    </div></div>`;
  const wave = $('wave');
  if (!s.duration) s.duration = 600; // until YouTube reports the real length
  // Preview adapter: decoded audio through the engine, or the Studio's own YouTube player.
  const pvr = st.pvr = isYT ? ytPreviewer(s) : {
    play: (from, to, onEnd) => engine.previewPlay(s, from, to, onEnd).catch(e => toast('Could not load audio: ' + e.message)),
    stop: () => engine.stopPreview(),
    time: () => engine.previewTime(),
    active: () => !!engine.pv,
  };
  const span = () => s.duration / st.zoom;
  const view = () => { const sp = span(), mid = (st.a + st.b) / 2; const v0 = Math.max(0, Math.min(s.duration - sp, mid - sp / 2)); return [v0, v0 + sp]; };
  let V = view();
  const X = t => (t - V[0]) / (V[1] - V[0]) * 100;
  const T = px => { const r = wave.getBoundingClientRect(); return Math.max(0, Math.min(s.duration, V[0] + (px - r.left) / r.width * (V[1] - V[0]))); };

  function draw() {
    const c = $('cv');
    if (!c) return;
    const r = c.getBoundingClientRect(), dpr = devicePixelRatio || 1;
    c.width = r.width * dpr; c.height = r.height * dpr;
    const g = c.getContext('2d'), W = c.width, H = c.height, bw = 3 * dpr, gap = 2 * dpr, P = s.peaks || FLAT, N = P.length;
    const ph = pvr.time() ?? st.ph;
    for (let x = 0; x < W; x += bw + gap) {
      const t0 = V[0] + x / W * (V[1] - V[0]), t1 = V[0] + (x + bw + gap) / W * (V[1] - V[0]);
      let p = 0;
      for (let k = Math.floor(t0 / s.duration * N); k <= Math.min(N - 1, Math.floor(t1 / s.duration * N)); k++) p = Math.max(p, P[k]);
      const h = Math.max(2 * dpr, p * H * 0.88), inSel = t0 >= st.a && t0 <= st.b, played = inSel && ph != null && t0 <= ph;
      g.fillStyle = played ? '#fff' : inSel ? 'rgba(255,255,255,.6)' : 'rgba(255,255,255,.2)';
      g.beginPath(); g.roundRect ? g.roundRect(x, (H - h) / 2, bw, h, bw / 2) : g.rect(x, (H - h) / 2, bw, h); g.fill();
    }
    $('sel').style.left = X(st.a) + '%'; $('sel').style.width = (X(st.b) - X(st.a)) + '%';
    $('fa').textContent = fmt1(st.a); $('fb').textContent = fmt1(st.b); $('len').textContent = fmt(st.b - st.a);
    const phEl = $('ph');
    phEl.style.display = ph != null && ph >= V[0] && ph <= V[1] ? '' : 'none';
    if (ph != null) phEl.style.left = X(ph) + '%';
    const sg = st.sug || { start: 0, end: 0 }, show = st.sug && !(Math.abs(sg.start - st.a) < 0.5 && Math.abs(sg.end - st.b) < 0.5);
    $('sug').style.display = $('sugl').style.display = show && sg.end > V[0] && sg.start < V[1] ? '' : 'none';
    $('sug').style.left = X(sg.start) + '%'; $('sug').style.width = (X(sg.end) - X(sg.start)) + '%'; $('sugl').style.left = X((sg.start + sg.end) / 2) + '%';
    $('ruler').innerHTML = Array.from({ length: 9 }, (_, i) => `<span>${fmt(V[0] + i / 8 * (V[1] - V[0]))}</span>`).join('');
  }
  function sidebar() {
    const mine = S.parts.filter(p => p.songId === s.id).sort((x, y) => x.start - y.start);
    $('map').innerHTML = mine.map(p => `<div class="seg ${p.id === st.partId ? 'cur' : ''}" data-p="${p.id}" style="left:${p.start / s.duration * 100}%;width:${(p.end - p.start) / s.duration * 100}%" title="${esc(p.name)}">${esc(p.name)}</div>`).join('')
      + (st.partId ? '' : `<div class="seg cur" style="left:${st.a / s.duration * 100}%;width:${(st.b - st.a) / s.duration * 100}%">${esc(st.name || 'New part')}</div>`);
    $('sParts').innerHTML = mine.map(p => { const ms = S.mixes.filter(m => m.parts.includes(p.id)).map(m => m.name); return `<div class="pi ${p.id === st.partId ? 'on' : ''}" data-p="${p.id}"><b>${esc(p.name)}</b><time>${fmt(p.start)}–${fmt(p.end)}</time><div class="rangebar"><i style="left:${p.start / s.duration * 100}%;width:${(p.end - p.start) / s.duration * 100}%"></i></div><small>${ms.length ? 'in ' + esc(ms.join(', ')) : 'Not in a mix yet'}</small></div>`; }).join('')
      || '<div class="muted-note">No parts yet. Drag across the waveform to select one.</div>';
    $('sMixes').innerHTML = `<small>Add to</small>${S.mixes.map(m => `<button class="chip ${st.mixIds.has(m.id) ? 'on' : ''}" data-m="${m.id}">${esc(m.name)}</button>`).join('')}<button class="chip" data-m="new">＋ New mix</button>`;
    const f = st.filter.toLowerCase();
    $('sSongs').innerHTML = S.songs.filter(x => !f || (x.title + ' ' + x.artist).toLowerCase().includes(f)).map(x => { const n = S.parts.filter(p => p.songId === x.id).length; return `<div class="si ${x.id === s.id ? 'on' : ''}" data-s="${x.id}"><div class="art" style='${artStyle(x)}'></div><div><b>${esc(x.title)}</b><small>${esc(x.artist)}</small></div>${n ? `<span class="chip-n">✂ ${n}</span>` : ''}</div>`; }).join('');
    $('sFiV').textContent = (+st.fadeIn).toFixed(1) + 's'; $('sFoV').textContent = (+st.fadeOut).toFixed(1) + 's';
  }
  const refresh = () => { draw(); sidebar(); };
  const setPlayIcon = () => { const b = $('sPlay'); if (b) b.innerHTML = pvr.active() ? I.pause : I.play; };
  function preview(from = st.a) {
    Promise.resolve(pvr.play(from, st.b, () => { if (st.loop && route.name === 'studio' && st.songId === s.id) preview(st.a); else { st.ph = st.a; setPlayIcon(); draw(); } })).then(setPlayIcon);
    setPlayIcon();
  }
  const togglePreview = () => { if (pvr.active()) { st.ph = pvr.time(); pvr.stop(); setPlayIcon(); draw(); } else preview(st.ph != null && st.ph > st.a && st.ph < st.b - 0.3 ? st.ph : st.a); };
  st.togglePreview = togglePreview;
  const edited = () => { if (pvr.active()) { const t = pvr.time(); if (t < st.a || t > st.b) preview(st.a); } refresh(); };

  // waveform dragging
  let mode = null, from = 0, downX = 0;
  wave.onpointerdown = e => {
    if (e.target.id === 'sug' && st.sug) { st.a = st.sug.start; st.b = st.sug.end; st.ph = st.a; V = view(); return edited(); }
    wave.setPointerCapture(e.pointerId);
    mode = e.target.dataset.h || 'new'; from = T(e.clientX); downX = e.clientX;
  };
  wave.onpointermove = e => {
    if (!mode) return;
    const t = T(e.clientX);
    st.touched = true;
    if (mode === 'a') st.a = Math.min(t, st.b - 1);
    else if (mode === 'b') st.b = Math.max(t, st.a + 1);
    else if (Math.abs(e.clientX - downX) > 4) { st.a = Math.min(from, t); st.b = Math.max(from, t); if (st.b - st.a < 1) st.b = Math.min(s.duration, st.a + 1); }
    else return;
    draw();
  };
  wave.onpointerup = e => {
    if (mode === 'new' && Math.abs(e.clientX - downX) <= 4) {
      st.ph = from;
      if (from < st.a || from > st.b) { st.ph = from; pvr.stop(); Promise.resolve(pvr.play(from, Math.min(s.duration, from + 30), () => { setPlayIcon(); })).then(setPlayIcon); }
      else preview(from);
    } else if (mode) edited();
    mode = null;
  };
  $('map').onclick = e => { const p = e.target.closest('[data-p]'); if (p) go(`#/studio/${s.id}/${p.dataset.p}`); };
  $('sParts').onclick = e => { const p = e.target.closest('[data-p]'); if (p) go(`#/studio/${s.id}/${p.dataset.p}`); };
  $('sSongs').onclick = e => { const x = e.target.closest('[data-s]'); if (x) go('#/studio/' + x.dataset.s); };
  $('sFilter').oninput = e => { st.filter = e.target.value; sidebar(); };
  $('sBest') && ($('sBest').onclick = () => { st.a = st.sug.start; st.b = st.sug.end; st.ph = st.a; V = view(); edited(); preview(st.a); toast('Selected the loudest stretch. Drag the edges to fine-tune.'); });
  // Pick by lyrics: click the first line, then the last; the part snaps to those lines.
  let lyrData = null, lyrFrom = null;
  const lyrTimes = (i0, i1) => {
    const L = lyrData.lines, off = lyrData.offset || 0, lo = Math.min(i0, i1), hi = Math.max(i0, i1);
    const a = Math.max(0, L[lo].t + off - 0.35);
    const next = L.slice(hi + 1).find(l => l.t > L[hi].t);
    const b = Math.min(s.duration, next ? next.t + off - 0.1 : L[hi].t + off + 6);
    return [a, Math.max(a + 1, b)];
  };
  function markLyr() {
    const box = $('sLyr'); if (!box || !lyrData?.synced) return;
    const off = lyrData.offset || 0;
    box.querySelectorAll('[data-li]').forEach(el => {
      const i = +el.dataset.li, t = lyrData.lines[i].t + off;
      el.classList.toggle('in', t >= st.a - 0.4 && t < st.b - 0.2);
      el.classList.toggle('from', i === lyrFrom);
    });
    $('lyrHint').textContent = lyrFrom == null ? 'Click the first line of the part.' : 'Now click the last line.';
  }
  lyricsFor(s).then(d => {
    const box = $('sLyr'); if (!box || st.songId !== s.id) return;
    lyrData = d;
    if (d.none || !d.synced) { box.innerHTML = `<div class="muted-note">${d.none ? 'No synced lyrics found for this song.' : "This song's lyrics aren't time-synced."}</div>`; return; }
    box.innerHTML = `<div class="lyr-hint" id="lyrHint"></div><div class="lyr-list">${d.lines.map((l, i) => `<button data-li="${i}"><span>${fmt(l.t + (d.offset || 0))}</span>${esc(l.text) || '♪'}</button>`).join('')}</div>`;
    markLyr();
    box.onclick = e => {
      const b = e.target.closest('[data-li]'); if (!b) return;
      const i = +b.dataset.li;
      if (lyrFrom == null) { lyrFrom = i; [st.a, st.b] = lyrTimes(i, i); }
      else {
        const first = Math.min(lyrFrom, i);
        [st.a, st.b] = lyrTimes(lyrFrom, i); lyrFrom = null;
        if (!st.name && lyrData.lines[first].text) { st.name = lyrData.lines[first].text.slice(0, 40); $('sName').value = st.name; } // the opening words make a good name
      }
      st.touched = true; st.ph = st.a; V = view(); edited(); markLyr(); preview(st.a);
    };
  }).catch(() => { const box = $('sLyr'); if (box) box.innerHTML = '<div class="muted-note">Could not reach the lyrics service.</div>'; });
  st.markLyr = markLyr;
  $('sPlay').onclick = togglePreview;
  $('sLoop').onclick = e => { st.loop = !st.loop; e.currentTarget.classList.toggle('on', st.loop); };
  $('sZoom').oninput = e => { st.zoom = +e.target.value; V = view(); draw(); };
  $('sName').oninput = e => { st.name = e.target.value; if (!st.partId) sidebar(); };
  $('sFi').oninput = e => { st.fadeIn = +e.target.value; sidebar(); };
  $('sFo').oninput = e => { st.fadeOut = +e.target.value; sidebar(); };
  $('sMixes').onclick = async e => {
    const c = e.target.closest('[data-m]');
    if (!c) return;
    if (c.dataset.m === 'new') { const m = await newMix(); if (m) { st.mixIds.add(m.id); sidebar(); } return; }
    st.mixIds.has(c.dataset.m) ? st.mixIds.delete(c.dataset.m) : st.mixIds.add(c.dataset.m);
    sidebar();
  };
  $('sSave').onclick = () => {
    const data = { songId: s.id, name: st.name.trim() || 'Fav part', start: +st.a.toFixed(2), end: +st.b.toFixed(2), fadeIn: +st.fadeIn, fadeOut: +st.fadeOut };
    let p = partById(st.partId);
    if (p) Object.assign(p, data); else { p = { id: uid(), ...data }; S.parts.push(p); }
    for (const m of S.mixes) {
      const has = m.parts.includes(p.id);
      if (st.mixIds.has(m.id) && !has) m.parts.push(p.id);
      if (!st.mixIds.has(m.id) && has) m.parts = m.parts.filter(id => id !== p.id);
    }
    // keep a playing queue in step with the edit
    engine.queue.forEach(it => { if (it.partId === p.id) Object.assign(it, itemFromPart(p)); });
    save();
    const names = S.mixes.filter(m => st.mixIds.has(m.id)).map(m => m.name);
    toast(names.length ? `Saved to ${names.join(', ')}` : 'Part saved. Add it to a mix to hear it in a playlist.');
    if (st.partId) render(); else go(`#/studio/${s.id}/${p.id}`);
  };
  $('sNew') && ($('sNew').onclick = () => { st.songId = null; go('#/studio/' + s.id); render(); });
  $('sDel') && ($('sDel').onclick = async () => {
    const p = partById(st.partId);
    if (!p || !await dialog({ title: `Delete "${p.name}"?`, text: 'It will be removed from every mix.', ok: 'Delete', danger: true })) return;
    S.parts = S.parts.filter(x => x !== p);
    S.mixes.forEach(m => m.parts = m.parts.filter(id => id !== p.id));
    save(); st.songId = null; go('#/studio/' + s.id);
  });
  st.keys = e => {
    const k = e.key.toLowerCase();
    const ph = pvr.time() ?? st.ph ?? st.a;
    if (k === 'i') { st.a = Math.min(ph, st.b - 1); edited(); }
    else if (k === 'o') { st.b = Math.max(ph, st.a + 1); edited(); }
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const d = (e.key === 'ArrowLeft' ? -1 : 1) * (e.altKey ? 0.1 : 0.5);
      if (e.shiftKey) st.b = Math.min(s.duration, Math.max(st.a + 1, st.b + d)); else st.a = Math.max(0, Math.min(st.b - 1, st.a + d));
      edited();
    } else return false;
    return true;
  };
  st.draw = draw;
  if (isYT) {
    // The Studio's YouTube player doubles as the preview; it also tells us the real length and title.
    st.ytp.load(s.videoId, st.a);
    st.ytp.ready.then(() => {
      const poll = setInterval(() => {
        if (st.ytp?.videoId !== s.videoId) return clearInterval(poll);
        const d = st.ytp.duration();
        if (!d) return;
        clearInterval(poll);
        const t = st.ytp.title();
        let changed = false;
        if (Math.abs(d - (s.durationKnown ? s.duration : 0)) > 1) { s.duration = d; s.durationKnown = true; changed = true; }
        if (t && s.title === 'YouTube video') { s.title = t; changed = true; }
        if (changed) { if (S.songs.includes(s)) db.putSong(s); if (!st.partId && !st.touched) { const r = defaultRange(s); st.a = r.a; st.b = r.b; } V = view(); refresh(); $('view').querySelector('.s-head p').innerHTML = `${artistLinks(s.artist)} · ${fmt(s.duration)} ${sourceBadge(s)}`; $('view').querySelector('.s-head h1').textContent = s.title; }
      }, 300);
    });
  }
  refresh();
  setPlayIcon();
}
function bindEmpty(v) { v.onclick = e => { if (e.target.closest('[data-act=add]')) (needSignIn('your library') || $('fileIn').click()); }; }

// ---------------------------------------------------------------- SESSION: queue and position survive closing the app
let sessT = 0;
const snapshot = song => { const { blob, peaks, ...rest } = song; return rest; }; // no audio or waveform: just what's needed to show and stream it
function saveSession() {
  const q = engine.queue;
  if (!q.length) return db.set('session', null).catch(() => {});
  const n = engine.now();
  // the exact spot also goes to localStorage, which (unlike IndexedDB) finishes even while the page closes
  try { localStorage.setItem('encore.spot', JSON.stringify({ key: n?.it.key, pos: n?.pos ?? engine.pos, offset: n ? Math.max(0, n.t - n.it.start) : 0, at: Date.now() })); } catch { /* storage off */ }
  const streamed = [...new Set(q.map(it => it.songId))].filter(id => !S.songs.some(x => x.id === id)).map(id => remote.get(id)).filter(Boolean).map(snapshot);
  db.set('session', { queue: q, pos: n?.pos ?? engine.pos, offset: n ? Math.max(0, n.t - n.it.start) : 0, name: S.queueName, streamed, at: Date.now() }).catch(() => {});
}
async function restoreSession() {
  const ses = await db.get('session').catch(() => null);
  if (!ses?.queue?.length) return;
  for (const song of ses.streamed || []) if (!S.songs.some(x => x.id === song.id)) remote.set(song.id, song);
  const q = ses.queue.filter(it => songById(it.songId)); // songs removed since then drop out
  if (!q.length) return;
  let pos = Math.min(ses.pos ?? 0, q.length - 1), offset = ses.offset || 0;
  try { // a newer exact spot from the moment the page closed
    const spot = JSON.parse(localStorage.getItem('encore.spot') || 'null');
    if (spot && spot.at >= ses.at && q[spot.pos]?.key === spot.key) { pos = spot.pos; offset = spot.offset; }
  } catch { /* ignore */ }
  engine.queue = q; engine.pos = pos;
  engine.paused = { pos, offset: Math.min(offset, Math.max(0, q[pos].end - q[pos].start - 1)) };
  S.queueName = ses.name || '';
  warm(songById(q[pos].songId)); // so Play starts quickly
}

// ---------------------------------------------------------------- RECENTLY PLAYED
let lastHeard = null;
function noteHistory() {
  const it = engine.playing && engine.cur?.it;
  if (!it || it.key === lastHeard) return;
  lastHeard = it.key;
  const entry = it.partId ? { k: 'p', id: it.partId } : { k: 's', id: it.songId };
  const song = songById(it.songId);
  if (song && !S.songs.some(x => x.id === song.id)) entry.song = snapshot(song);
  entry.at = Date.now();
  S.history = [entry, ...S.history.filter(h => !(h.k === entry.k && h.id === entry.id))].slice(0, 40);
  save();
  if (route.name === 'home') refreshRecent();
}
function recentItems() {
  return S.history.map(h => {
    if (h.k === 'p') { const p = partById(h.id), s = p && songById(p.songId); return p && s && { h, part: p, song: s, item: itemFromPart(p), title: p.name, sub: '✂ ' + s.title }; }
    const s = songById(h.id); return s && { h, song: s, item: itemFromSong(s), title: s.title, sub: s.artist };
  }).filter(Boolean).slice(0, 12);
}
const ago = t => { const m = (Date.now() - t) / 60000; return m < 1 ? 'just now' : m < 60 ? Math.floor(m) + ' min ago' : m < 1440 ? Math.floor(m / 60) + ' h ago' : Math.floor(m / 1440) + ' d ago'; };
function recentShelf() {
  const list = recentItems();
  if (!list.length) return '';
  return `<div class="shelf-h"><h3>Recently played</h3>${S.history.length ? '<button class="link-btn" data-act="clear-recent">Clear</button>' : ''}</div>
    <div class="shelf" id="recentShelf">${list.map((r, i) => `<div class="card" data-recent="${i}" ${r.part ? `data-part="${r.part.id}"` : `data-song="${esc(r.song.id)}"`} data-warm="${esc(r.song.id)}">
      <div class="cover" style='${artStyle(r.song)}'>${r.part ? '<span class="tag">✂ PART</span>' : ''}<button class="playbtn" title="Play">${I.play}</button></div>
      <b title="${esc(r.title)}">${esc(r.title)}</b><small>${esc(r.sub)} · ${ago(r.h.at)}</small></div>`).join('')}</div>`;
}
function refreshRecent() {
  const el = $('recentWrap'); if (el) el.innerHTML = recentShelf();
}

// ---------------------------------------------------------------- LIKED
const likedSet = k => k === 'p' ? S.liked.parts : S.liked.songs;
const isLiked = (k, id) => likedSet(k).includes(id);
const likeBtn = (k, id) => `<button class="ico like ${isLiked(k, id) ? 'on' : ''}" data-like="${k}:${esc(id)}" title="${isLiked(k, id) ? 'Remove from Liked' : 'Add to Liked'}">${isLiked(k, id) ? I.heartFill : I.heart}</button>`;
const likedCount = () => S.liked.songs.filter(songById).length + S.liked.parts.filter(partById).length;
const likedArt = '<div class="liked-art">' + I.heartFill.replace('width="18" height="18"', 'width="40%" height="40%"') + '</div>';
const likedTile = () => `<div class="q" data-go="#/liked"><div class="art">${likedArt}</div><span class="n">Liked</span><button class="playbtn" data-play-liked title="Play">${I.play}</button></div>`;
const likedCard = () => `<div class="card" data-go="#/liked"><div class="cover">${likedArt}<span class="tag">♥ ${likedCount()}</span></div><b>Liked</b><small>Songs and parts you love</small></div>`;
async function toggleLike(k, id) {
  if (needSignIn('Liked songs')) return;
  const set = likedSet(k), on = !set.includes(id);
  if (on && k === 's' && !S.songs.some(x => x.id === id)) { const t = songById(id) || seen.get(id); if (t) await addToLibrary(t, true); }
  if (on) set.unshift(id); else set.splice(set.indexOf(id), 1);
  save();
  toast(on ? 'Added to Liked' : 'Removed from Liked');
  refreshLikes();
}
// update every heart on screen without re-rendering (keeps scroll and hover)
function refreshLikes() {
  document.querySelectorAll('[data-like]').forEach(b => {
    const [k, id] = b.dataset.like.split(/:(.*)/s);
    const on = isLiked(k, id);
    b.classList.toggle('on', on); b.innerHTML = on ? I.heartFill : I.heart; b.title = on ? 'Remove from Liked' : 'Add to Liked';
  });
  if (route.name === 'liked') render();
  updatePlayer();
}
function likedItems() {
  const parts = S.liked.parts.map(partById).filter(Boolean), songs = S.liked.songs.map(songById).filter(Boolean);
  return { parts, songs, items: [...parts.map(itemFromPart), ...songs.map(itemFromSong)] };
}
function renderLiked(v) {
  const { parts, songs, items } = likedItems();
  v.innerHTML = `<div class="page">
    <div class="mixhead"><div class="cover">${likedArt}</div><div>
      <div class="eyebrow">Collection</div><h1>Liked</h1><p>${plural(parts.length, 'part')} · ${plural(songs.length, 'song')}</p>
      <div class="acts"><button class="playbtn" data-act="play" title="Play" ${items.length ? '' : 'disabled'}>${I.play}</button><button class="pill" data-act="shuffle" ${items.length ? '' : 'disabled'}>${I.shuffle.replace('<svg', '<svg style="display:inline;vertical-align:-3px;margin-right:6px"')}Shuffle</button></div></div></div>
    ${!items.length ? `<div class="empty glass"><div class="big-ico">${I.heart}</div><h2>Nothing liked yet</h2><p>Tap the ♥ on any song or part, or on the player bar while it plays.</p></div>` : ''}
    ${parts.length ? `<div class="shelf-h"><h3>Liked parts</h3></div>${partRows(parts, 'liked')}<div style="height:30px"></div>` : ''}
    ${songs.length ? `<div class="shelf-h"><h3>Liked songs</h3></div><div class="rows glass">${songs.map((s, i) => `<div class="r" data-ls="${i}" data-warm="${esc(s.id)}" data-song="${esc(s.id)}"><span class="idx">${i + 1}</span><div class="art" style='${artStyle(s)}'></div><div><b>${esc(s.title)}</b><small>${artistLinks(s.artist)}</small></div><span class="muted hide-sm">${sourceBadge(s) || esc(s.album)}</span><span class="hide-sm"></span><span class="num">${fmt(s.duration)}</span>
      <span class="acts" style="display:flex"><button class="ico" data-a="play" title="Play">${I.play}</button>${likeBtn('s', s.id)}<button class="ico" data-a="next" title="Play next">${I.next}</button><button class="ico" data-a="queue" title="Add to queue">${I.addq}</button><button class="ico" data-more title="More options">${I.more}</button></span></div>`).join('')}</div>` : ''}
  </div>`;
  v.onclick = e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'play') { playItems(items, 0, 'Liked', false); return go('#/now'); }
    if (act === 'shuffle') { playItems(items, null, 'Liked', true); return go('#/now'); }
    const lr = e.target.closest('[data-ls]');
    if (lr) { const a = e.target.closest('[data-a]')?.dataset.a, i = +lr.dataset.ls; if (a === 'play') playItems(items, parts.length + i, 'Liked', false); if (a === 'next' || a === 'queue') queueSongs([songs[i]], a === 'next'); return; }
    const pr = e.target.closest('.r[data-i]');
    if (pr) { const a = e.target.closest('[data-a]')?.dataset.a, i = +pr.dataset.i; if (a === 'play') playItems(items, i, 'Liked', false); else partRowAction(parts, i, a, null); }
  };
}

// ---------------------------------------------------------------- MIXES: rename, duplicate, add to
async function renameMix(m) { const n = await dialog({ title: 'Rename mix', value: m.name, ok: 'Save' }); if (n) { m.name = n.trim() || m.name; save(); render(); } }
function duplicateMix(m) { const c = { id: uid(), name: m.name + ' (copy)', parts: [...m.parts] }; S.mixes.push(c); save(); toast(`Made "${c.name}"`); return c; }
async function deleteMix(m) {
  if (!await dialog({ title: `Delete "${m.name}"?`, text: 'Your songs and parts stay in your library.', ok: 'Delete', danger: true })) return;
  S.mixes = S.mixes.filter(x => x !== m); save();
  if (route.name === 'mix' && route.id === m.id) go('#/home'); else render();
}
// A part goes in as itself; a whole song goes in as a full-length part.
async function addToMix(m, { part, song }) {
  if (song) {
    if (!S.songs.some(x => x.id === song.id)) song = await addToLibrary(song, true);
    part = S.parts.find(p => p.songId === song.id && p.start <= 0.5 && p.end >= song.duration - 0.5 && p.whole)
      || (() => { const p = { id: uid(), songId: song.id, name: song.title, start: 0, end: song.duration || 0, fadeIn: 0.5, fadeOut: 1, whole: true, createdAt: Date.now() }; S.parts.push(p); return p; })();
  }
  if (m.parts.includes(part.id)) return toast(`Already in ${m.name}`);
  m.parts.push(part.id); save();
  toast(`Added to ${m.name}`);
  if (route.name === 'mix' || route.name === 'home' || route.name === 'library') render();
}
function mixPicker(x, y, target) {
  if (needSignIn('mixes')) return;
  openMenu(x, y, [
    { label: 'New mix…', icon: '+', run: async () => { const m = await newMix(); if (m) addToMix(m, target); } },
    S.mixes.length ? '-' : null,
    ...S.mixes.map(m => ({ label: m.name, sub: plural(m.parts.length, 'part'), run: () => addToMix(m, target) })),
  ], 'Add to mix');
}

// ---------------------------------------------------------------- right-click / ⋯ menu
function openMenu(x, y, items, title) {
  closeMenu();
  const el = document.createElement('div');
  el.className = 'ctxmenu glass'; el.id = 'ctxmenu'; el.setAttribute('role', 'menu');
  const list = items.filter(Boolean).filter((it, i, a) => it !== '-' || (i > 0 && i < a.length - 1 && a[i - 1] !== '-'));
  el.innerHTML = (title ? `<div class="ctx-title">${esc(title)}</div>` : '') + list.map((it, i) => it === '-' ? '<hr>'
    : `<button role="menuitem" data-mi="${i}" class="${it.danger ? 'danger' : ''}"><span class="mi-ico">${it.icon || ''}</span><span>${esc(it.label)}${it.sub ? `<small>${esc(it.sub)}</small>` : ''}</span>${it.more ? '<span class="mi-more">›</span>' : ''}</button>`).join('');
  document.body.appendChild(el);
  const r = el.getBoundingClientRect();
  el.style.left = Math.max(8, Math.min(x, innerWidth - r.width - 8)) + 'px';
  el.style.top = Math.max(8, Math.min(y, innerHeight - r.height - 8)) + 'px';
  el.onclick = e => {
    const b = e.target.closest('[data-mi]'); if (!b) return;
    const it = list[+b.dataset.mi], br = b.getBoundingClientRect();
    closeMenu();
    it.run(br.right - 8, br.top);
  };
  el.querySelector('button')?.focus({ preventScroll: true });
}
function closeMenu() { document.getElementById('ctxmenu')?.remove(); }
addEventListener('pointerdown', e => { if (!e.target.closest('#ctxmenu')) closeMenu(); }, true);
addEventListener('keydown', e => { if (e.key === 'Escape') closeMenu(); });
addEventListener('scroll', e => { if (!e.target.closest?.('#ctxmenu')) closeMenu(); }, true);
addEventListener('resize', closeMenu);

function songMenu(song) {
  const inLib = S.songs.some(x => x.id === song.id);
  return [
    { label: 'Play', icon: I.play, run: () => { keep(song); playSongs([song], 0, song.title); } },
    { label: 'Play next', icon: I.next, run: () => { keep(song); queueSongs([song], true); } },
    { label: 'Add to queue', icon: I.addq, run: () => { keep(song); queueSongs([song], false); } },
    { label: 'Start radio', icon: I.radio, run: () => startRadio({ song }) },
    '-',
    { label: isLiked('s', song.id) ? 'Remove from Liked' : 'Add to Liked', icon: isLiked('s', song.id) ? I.heartFill : I.heart, run: () => toggleLike('s', song.id) },
    { label: 'Add to mix', icon: '+', more: true, run: (x, y) => mixPicker(x, y, { song }) },
    { label: 'Clip a part', icon: I.scissors, run: async () => { const t = await addToLibrary(song, true); go('#/studio/' + encodeURIComponent(t.id)); } },
    !inLib && song.provider !== 'local' ? { label: 'Save to library', icon: '＋', run: async () => { await addToLibrary(song); render(); } } : null,
    '-',
    ...splitArtists(song.artist).slice(0, 2).map(a => ({ label: `Go to ${a}`, icon: '◎', run: () => go('#/artist/' + encodeURIComponent(a)) })),
    inLib ? { label: 'Remove from library', icon: I.trash, danger: true, run: () => removeSong(song) } : null,
  ];
}
function partMenu(p) {
  const song = songById(p.songId), mix = route.name === 'mix' ? mixById(route.id) : null;
  return [
    { label: 'Play', icon: I.play, run: () => playItems([itemFromPart(p)], 0, p.name, false) },
    { label: 'Play next', icon: I.next, run: () => queueItems([itemFromPart(p)], true, p.name) },
    { label: 'Add to queue', icon: I.addq, run: () => queueItems([itemFromPart(p)], false, p.name) },
    '-',
    { label: isLiked('p', p.id) ? 'Remove from Liked' : 'Add to Liked', icon: isLiked('p', p.id) ? I.heartFill : I.heart, run: () => toggleLike('p', p.id) },
    { label: 'Add to mix', icon: '+', more: true, run: (x, y) => mixPicker(x, y, { part: p }) },
    { label: 'Edit in Parts Studio', icon: I.scissors, run: () => go(`#/studio/${encodeURIComponent(p.songId)}/${p.id}`) },
    '-',
    ...(song ? splitArtists(song.artist).slice(0, 2).map(a => ({ label: `Go to ${a}`, icon: '◎', run: () => go('#/artist/' + encodeURIComponent(a)) })) : []),
    mix ? { label: `Remove from ${mix.name}`, icon: I.x, danger: true, run: () => { const i = mix.parts.indexOf(p.id); if (i >= 0) { mix.parts.splice(i, 1); save(); render(); toast(`Removed from ${mix.name}`); } } } : null,
  ];
}
function mixMenu(m) {
  const items = () => m.parts.map(partById).filter(Boolean).map(itemFromPart);
  return [
    { label: 'Play', icon: I.play, run: () => { playMix(m, 0, false); go('#/now'); } },
    { label: 'Shuffle', icon: I.shuffle, run: () => { playMix(m, null, true); go('#/now'); } },
    { label: 'Play next', icon: I.next, run: () => queueItems(items(), true, m.name) },
    { label: 'Add to queue', icon: I.addq, run: () => queueItems(items(), false, m.name) },
    '-',
    { label: 'Share link…', icon: '↗', run: () => shareMixLink(m) },
    { label: 'Rename…', icon: '✎', run: () => renameMix(m) },
    { label: 'Duplicate', icon: '⧉', run: () => duplicateMix(m) && render() },
    { label: 'Delete mix…', icon: I.trash, danger: true, run: () => deleteMix(m) },
  ];
}
// what the pointer is on: a part row, a song (row or card), or a mix card
function menuFor(target) {
  const pr = target.closest('[data-part]');
  if (pr) { const p = partById(pr.dataset.part); return p && partMenu(p); }
  const sr = target.closest('[data-song],[data-warm]');
  if (sr) { const id = sr.dataset.song || sr.dataset.warm, song = songById(id) || seen.get(id); return song && songMenu(song); }
  const mx = target.closest('[data-mix],[data-play-mix]');
  if (mx) { const m = mixById(mx.dataset.mix || mx.dataset.playMix); return m && mixMenu(m); }
  return null;
}
$('view').addEventListener('contextmenu', e => {
  const items = menuFor(e.target);
  if (!items) return;
  e.preventDefault();
  openMenu(e.clientX, e.clientY, items);
});
// ⋯ buttons, hearts and plain links between pages; handled before each page's own click handler
$('view').addEventListener('click', e => {
  const more = e.target.closest('[data-more]');
  if (more) { e.stopPropagation(); const r = more.getBoundingClientRect(), items = menuFor(more); if (items) openMenu(r.left, r.bottom + 4, items); return; }
  const like = e.target.closest('[data-like]');
  if (like) { e.stopPropagation(); const [k, id] = like.dataset.like.split(/:(.*)/s); toggleLike(k, id); return; }
  if (e.target.closest('[data-play-liked]')) { e.stopPropagation(); const { items } = likedItems(); if (items.length) { playItems(items, 0, 'Liked', false); go('#/now'); } else go('#/liked'); return; }
  const g = e.target.closest('[data-go]');
  if (g) { e.stopPropagation(); go(g.dataset.go); }
}, true);

// ---------------------------------------------------------------- player bar + queue panel
const P = { track: $('track') };
function updatePlayer() {
  if (engine.playing && engine.cur?.kind === 'youtube' && route.name !== 'now') return go('#/now');
  if (route.name === 'now' && !nowState.flow && engine.queue.length) return render();
  const n = engine.now(), it = n?.it, s = it && songById(it.songId);
  $('ppIcon').innerHTML = engine.playing ? '<path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/>' : '<path d="M7 4.5v15l12.5-7.5z"/>';
  $('pPlay').title = engine.playing ? 'Pause (Space)' : 'Play (Space)';
  $('npT').textContent = s ? s.title : 'Nothing playing';
  $('npS').textContent = engine.loading ? 'Loading…' : s ? s.artist + (S.queueName ? ' · ' + S.queueName : '') : (S.songs.length ? 'Pick a mix or a song to play' : 'Add music, then press play');
  $('npArt').style.cssText = artStyle(s);
  $('npP').hidden = !it?.label;
  if (it?.label) $('npP').textContent = '✂ ' + it.label;
  $('pEdit').hidden = !it?.partId;
  { const k = it?.partId ? 'p' : 's', id = it?.partId || it?.songId, b = $('pLike'), on = !!id && isLiked(k, id);
    b.hidden = !id; b.dataset.like = id ? k + ':' + id : ''; b.classList.toggle('on', on); b.innerHTML = on ? I.heartFill : I.heart; b.title = on ? 'Remove from Liked' : 'Add to Liked'; }
  { const b = $('pSave'), inLib = !!s && S.songs.some(x => x.id === s.id);
    b.hidden = !s || s.provider === 'local'; b.classList.toggle('in', inLib);
    b.innerHTML = inLib ? '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><circle cx="12" cy="12" r="9.5"/><path d="m7.5 12.3 3 3 6-6.3"/></svg>' : '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9.5"/><path d="M12 7.5v9M7.5 12h9"/></svg>';
    b.title = inLib ? 'In your library. Click to remove it' : 'Add to library'; }
  updateDock();
  $('band').style.display = s && it.label ? '' : 'none';
  if (s) { $('band').style.left = it.start / s.duration * 100 + '%'; $('band').style.width = (it.end - it.start) / s.duration * 100 + '%'; $('tEnd').textContent = fmt(s.duration); }
  $('pShuffle').classList.toggle('on', S.settings.shuffle);
  const rep = $('pRepeat');
  rep.classList.toggle('on', S.settings.repeat !== 'off');
  rep.classList.toggle('one', S.settings.repeat === 'one');
  rep.title = { all: 'Repeat all (click for repeat one)', one: 'Repeat this one (click to turn off)', off: 'Repeat off' }[S.settings.repeat];
  document.body.classList.toggle('paused', !engine.playing);
  // ambient
  $('ambient').style.background = s ? `radial-gradient(circle at 50% 40%, ${s.color}, transparent 55%), radial-gradient(circle at 15% 85%, color-mix(in srgb, ${s.color} 40%, transparent), transparent 60%), #0a0b0d` : '';
  // queue
  if (!$('queue').hidden) {
    const q = engine.queue, pos = n?.pos ?? 0;
    const row = (i, cur) => { const x = q[i], so = songById(x.songId); return `<div class="qi ${cur ? 'cur' : ''}" data-i="${i}" ${cur ? '' : 'draggable="true"'}>
      ${cur ? '' : `<span class="grip" title="Drag to reorder">${I.grip}</span>`}<div class="art" style='${artStyle(so)}'></div>
      <div><b>${esc(x.label || songTitle(so))}</b><small>${x.label ? esc(songTitle(so)) + ' · ' : esc(so?.artist || '') + ' · '}${fmt(x.end - x.start)}</small></div>
      ${cur ? '<span class="eq"><i></i><i></i><i></i></span>' : `<button class="ico qx" data-qx="${i}" title="Remove from queue">${I.x}</button>`}</div>`; };
    const after = q.map((_, i) => i).filter(i => i > pos), before = q.map((_, i) => i).filter(i => i < pos);
    $('qlist').innerHTML = !q.length ? '<div class="muted-note">Nothing queued. Use Play next or Add to queue on any song or part.</div>'
      : `<div class="qsec">Now playing</div>${row(pos, true)}
        <div class="qsec">Next up${S.queueName ? ' · ' + esc(S.queueName) : ''}</div>${after.map(i => row(i)).join('') || '<div class="muted-note">Nothing after this one.</div>'}
        ${before.length && S.settings.repeat === 'all' ? `<div class="qsec">Then, from the start</div>${before.map(i => row(i)).join('')}` : ''}`;
    $('qClear').disabled = !after.length;
  }
  layoutFlow();
  mediaSession(s, it);
}
function tick() {
  const n = engine.now();
  if (n) {
    const s = songById(n.it.songId);
    if (s) {
      const pct = n.t / s.duration * 100;
      $('fill').style.width = pct + '%'; $('knob').style.left = pct + '%';
      $('tNow').textContent = fmt(n.t);
    }
  } else { $('fill').style.width = '0%'; $('tNow').textContent = '0:00'; $('tEnd').textContent = '0:00'; }
  if (route.name === 'studio' && st.pvr?.active() && st.draw) st.draw();
  if (route.name === 'now' && S.settings.lyrics) tickLyrics(n);
  requestAnimationFrame(tick);
}
engine.addEventListener('change', updatePlayer);
engine.addEventListener('change', () => { noteHistory(); clearTimeout(sessT); sessT = setTimeout(saveSession, 400); });
setInterval(() => { if (engine.playing) saveSession(); }, 2000);
addEventListener('pagehide', saveSession);
document.addEventListener('visibilitychange', () => { if (document.hidden) saveSession(); });
$('pPlay').onclick = () => { if (!engine.queue.length) { const m = S.mixes.find(x => x.parts.length); if (m) playMix(m); else if (S.songs.length) playSongs(S.songs, 0); return; } engine.toggle(); };
$('pNext').onclick = () => engine.next();
$('pPrev').onclick = () => engine.prev();
$('pShuffle').onclick = () => {
  S.settings.shuffle = !S.settings.shuffle; save();
  if (engine.queue.length > 1) {
    const n = engine.now();
    const rest = engine.queue.filter((_, i) => i !== n.pos);
    if (S.settings.shuffle) { engine.queue = [n.it, ...shuffled(rest)]; engine.pos = 0; if (engine.cur) engine.cur.pos = 0; if (engine.paused) engine.paused.pos = 0; engine.replan(); }
  }
  toast(S.settings.shuffle ? 'Shuffle on' : 'Shuffle off');
  updatePlayer();
};
$('pRepeat').onclick = () => {
  S.settings.repeat = { all: 'one', one: 'off', off: 'all' }[S.settings.repeat];
  applyRepeat(); save(); engine.replan(); updatePlayer();
  toast({ all: 'Repeat all', one: 'Repeat this part', off: 'Repeat off' }[S.settings.repeat]);
};
function applyRepeat() { engine.repeatOne = S.settings.repeat === 'one'; engine.repeatAll = S.settings.repeat === 'all'; }
$('pEdit').onclick = () => { const it = engine.now()?.it; if (it?.partId) go(`#/studio/${it.songId}/${it.partId}`); };
$('pQueue').onclick = () => { $('queue').hidden = !$('queue').hidden; $('pQueue').classList.toggle('on', !$('queue').hidden); updatePlayer(); };
$('np').onclick = () => go('#/now');
$('pSave').onclick = async () => { const s = songById(engine.now()?.it.songId); if (!s) return;
  if (S.songs.includes(s)) return removeSong(s);
  await addToLibrary(s); updatePlayer(); if (['library', 'home'].includes(route.name)) render(); };
$('pLike').onclick = () => { const [k, id] = $('pLike').dataset.like.split(/:(.*)/s); if (id) toggleLike(k, id); };
// Hovering a song starts its lookup, so by the time you click play most of the wait is over.
$('view').addEventListener('pointerover', e => {
  const el = e.target.closest('[data-warm]');
  if (el && !el.warmed) { el.warmed = true; warm(seen.get(el.dataset.warm) || songById(el.dataset.warm)); }
});
$('qlist').onclick = e => {
  const x = e.target.closest('[data-qx]');
  if (x) return engine.removeAt(+x.dataset.qx);
  const r = e.target.closest('.qi:not(.cur)');
  if (r) engine.start(+r.dataset.i);
};
$('qClear').onclick = () => { engine.clearUpcoming(); toast('Cleared the queue'); };
// drag to reorder
let qDrag = null;
$('qlist').addEventListener('dragstart', e => { const r = e.target.closest('.qi[draggable]'); if (!r) return; qDrag = +r.dataset.i; r.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; });
$('qlist').addEventListener('dragover', e => {
  const r = e.target.closest('.qi'); if (qDrag == null || !r) return;
  e.preventDefault();
  $('qlist').querySelectorAll('.drop').forEach(x => x.classList.remove('drop'));
  if (!r.classList.contains('cur')) r.classList.add('drop');
});
$('qlist').addEventListener('drop', e => {
  e.preventDefault();
  const r = e.target.closest('.qi:not(.cur)');
  if (qDrag != null && r) engine.move(qDrag, +r.dataset.i);
});
$('qlist').addEventListener('dragend', () => { qDrag = null; $('qlist').querySelectorAll('.drop,.dragging').forEach(x => x.classList.remove('drop', 'dragging')); });
$('vol').oninput = e => { setVolume(+e.target.value); };
$('xfade').oninput = e => { engine.xfade = S.settings.xfade = +e.target.value; $('xfadeV').textContent = engine.xfade.toFixed(1) + 's'; save(); };
$('xfade').onchange = () => engine.replan();
$('autoplay').onchange = e => { S.settings.autoplay = e.target.checked; save(); if (e.target.checked) topUp(); };
$('normalize').onchange = e => { S.settings.normalize = e.target.checked; engine.setNormalize(e.target.checked); save(); toast(e.target.checked ? 'Evening out volume between parts' : 'Playing parts at their original volume'); };
P.track.onpointerdown = e => {
  const n = engine.now();
  if (!n) return;
  const s = songById(n.it.songId), r = P.track.getBoundingClientRect();
  const t = (e.clientX - r.left) / r.width * s.duration;
  if (n.it.label && (t < n.it.start || t > n.it.end)) toast('That is outside this part. Edit the part to change its range.');
  engine.seek(t);
};
let searchT;
$('q').oninput = () => { clearTimeout(searchT); searchT = setTimeout(() => { if (route.name !== 'search') go('#/search'); else render(); }, 140); };
$('q').addEventListener('keydown', e => { if (e.key === 'Enter' && !parseYouTube($('q').value)) noteSearch($('q').value); });
$('q').onfocus = () => { if (route.name !== 'search' && $('q').value.trim()) go('#/search'); };
$('q').onkeydown = e => { if (e.key === 'Escape') { e.target.value = ''; render(); e.target.blur(); } };

function mediaSession(s, it) {
  if (!('mediaSession' in navigator)) return;
  const key = s ? s.id + (it.label || '') : '';
  if (mediaSession.key !== key) {
    mediaSession.key = key;
    navigator.mediaSession.metadata = s ? new MediaMetadata({ title: it.label ? `${s.title} (${it.label})` : s.title, artist: s.artist, album: S.queueName, artwork: (coverURL(s) || s.artUrl) ? [{ src: coverURL(s) || s.artUrl, sizes: '512x512' }] : [] }) : null;
  }
  navigator.mediaSession.playbackState = engine.playing ? 'playing' : 'paused';
}
if ('mediaSession' in navigator) {
  navigator.mediaSession.setActionHandler('play', () => engine.toggle());
  navigator.mediaSession.setActionHandler('pause', () => engine.pause());
  navigator.mediaSession.setActionHandler('nexttrack', () => engine.next());
  navigator.mediaSession.setActionHandler('previoustrack', () => engine.prev());
}

addEventListener('keydown', e => {
  if (!$('modal').hidden || /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName) && document.activeElement.type !== 'range') return;
  if (route.name === 'studio' && st.keys) {
    if (e.code === 'Space') { e.preventDefault(); return st.togglePreview(); }
    if (st.keys(e)) return e.preventDefault();
  }
  if (e.code === 'Space') { e.preventDefault(); $('pPlay').click(); }
  else if (e.key === '?' || (e.shiftKey && e.code === 'Slash')) { e.preventDefault(); showShortcuts(); }
  else if (e.shiftKey && e.key === 'ArrowRight') seekBy(10);
  else if (e.shiftKey && e.key === 'ArrowLeft') seekBy(-10);
  else if (e.shiftKey && e.key === 'ArrowUp') { e.preventDefault(); setVolume(S.settings.volume + 0.05); }
  else if (e.shiftKey && e.key === 'ArrowDown') { e.preventDefault(); setVolume(S.settings.volume - 0.05); }
  else if (route.name === 'now' && e.key === 'ArrowRight') engine.next();
  else if (route.name === 'now' && e.key === 'ArrowLeft') engine.prev();
  else if (e.ctrlKey || e.metaKey || e.altKey) return;
  else if (e.key === 'm' || e.key === 'M') toggleMute();
  else if (e.key === 'n' || e.key === 'N') engine.next();
  else if (e.key === 'p' || e.key === 'P') engine.prev();
  else if (e.key === 's' || e.key === 'S') $('pShuffle').click();
  else if (e.key === 'r' || e.key === 'R') $('pRepeat').click();
  else if (e.key === 'l' || e.key === 'L') $('pLike').click();
  else if (e.key === 'q' || e.key === 'Q') $('pQueue').click();

  else if (e.key === '/') { e.preventDefault(); $('q').focus(); }
});
addEventListener('resize', () => { if (route.name === 'studio') st.draw?.(); layoutFlow(); });

// ---------------------------------------------------------------- boot
(async () => {
  try {
    S.songs = await db.allSongs() || [];
    S.songs.forEach(x => { x.provider ??= 'local'; if (x.provider === 'audius' && x.genre === undefined) { x.genre = x.album || ''; x.album = ''; db.putSong(x); } }); // Audius genres used to be stored as the album
    const saved = await db.get('state');
    if (saved) { S.parts = saved.parts || []; S.mixes = saved.mixes || []; Object.assign(S.liked, saved.liked || {}); S.history = saved.history || []; Object.assign(S.settings, saved.settings || {}); S.stats = saved.stats || S.stats; }
  } catch (e) { console.error(e); toast('Could not open saved library: this browser may block storage here.'); }
  if (!S.mixes.length) { S.mixes.push({ id: uid(), name: 'My Fav Parts', parts: [] }); save(); }
  engine.xfade = S.settings.xfade; engine.volume = S.settings.volume; engine.normalize = S.settings.normalize !== false; applyRepeat();
  $('normalize').checked = engine.normalize; $('autoplay').checked = S.settings.autoplay !== false;
  $('pMute').innerHTML = S.settings.volume ? VOL_ON : VOL_OFF;
  engine.setEq(S.settings.eq || [0, 0, 0, 0, 0]); showEqName();
  $('vol').value = S.settings.volume; $('xfade').value = S.settings.xfade; $('xfadeV').textContent = (+S.settings.xfade).toFixed(1) + 's';
  // streamed songs that were played but never saved still need their details
  for (const h of S.history) if (h.song && !S.songs.some(x => x.id === h.song.id)) remote.set(h.song.id, h.song);
  await restoreSession();
  const signIn = await cloud.finishSignIn();
  if (signIn === 'signed-in') toast('Signed in as ' + cloud.user().email);
  else if (signIn) toast('Sign-in failed: ' + signIn);
  acctButton(); sync.start(signIn === 'signed-in');
  route = parseRoute();
  render(true);
  requestAnimationFrame(tick);
})();

// for testing in the console
cached('au:', () => audius.trending()).catch(() => {}); // Search opens with trending already loaded
// Installable app: the service worker keeps Encore's own files for offline start.
let installEvt = null;
addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; $('installApp').hidden = false; });
addEventListener('appinstalled', () => { installEvt = null; $('installApp').hidden = true; toast('Encore is installed'); });
$('installApp').onclick = async () => { if (!installEvt) return; installEvt.prompt(); await installEvt.userChoice; installEvt = null; $('installApp').hidden = true; };
// Phones: a tap on a song or part row plays it (desktop uses double-click and the hover buttons).
const narrow = matchMedia('(max-width: 700px)');
$('view').addEventListener('click', e => {
  if (!narrow.matches || e.target.closest('button, a, input')) return;
  const row = e.target.closest('.r[data-i], .r[data-ls]');
  row?.querySelector('[data-a=play]')?.click();
});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(e => console.warn('Service worker not registered', e));
window.encore = { S, engine, addFiles, playMix };

// ---------------------------------------------------------------- account, sync and share links (Supabase)
// What goes to the cloud: everything but audio. Files added from this device stay here; their parts
// and mixes still sync and play on any device that also has the file.
function libraryDoc() {
  const songs = S.songs.filter(x => x.provider !== 'local').map(({ peaks, ...x }) => x);
  return { v: 1, songs, parts: S.parts, mixes: S.mixes, liked: S.liked, settings: { ...S.settings, volume: undefined }, stats: S.stats };
}
const byId = (a, b) => { const seen = new Set(a.map(x => x.id)); return [...a, ...b.filter(x => !seen.has(x.id))]; };
async function applyDoc(d, merge) {
  for (const x of d.songs || []) if (!S.songs.some(y => y.id === x.id)) { S.songs.push(x); await db.putSong(x).catch(() => {}); }
  if (merge) { // keep everything from both sides
    S.parts = byId(S.parts, d.parts || []);
    S.mixes = byId(S.mixes, d.mixes || []).filter((m, i, all) => !(m.name === 'My Fav Parts' && !m.parts.length && all.some(o => o !== m && o.name === m.name)));
    S.liked.songs = [...new Set([...S.liked.songs, ...(d.liked?.songs || [])])];
    S.liked.parts = [...new Set([...S.liked.parts, ...(d.liked?.parts || [])])];
    if (d.stats) S.stats = mergeStats(S.stats, d.stats);
  } else {
    S.parts = d.parts || []; S.mixes = d.mixes?.length ? d.mixes : S.mixes;
    Object.assign(S.liked, d.liked || {});
    if (d.stats) S.stats = d.stats;
    const { volume, ...rest } = d.settings || {}; Object.assign(S.settings, rest);
  }
  db.set('state', { parts: S.parts, mixes: S.mixes, liked: S.liked, history: S.history, settings: S.settings, stats: S.stats });
}
const sync = {
  t: null, busy: false,
  get at() { return localStorage.getItem('encore.syncedAt') || ''; },
  set at(v) { localStorage.setItem('encore.syncedAt', v); },
  get dirty() { return localStorage.getItem('encore.dirty') === '1'; },
  set dirty(v) { v ? localStorage.setItem('encore.dirty', '1') : localStorage.removeItem('encore.dirty'); },
  changed() { if (!cloud.user()) return; this.dirty = true; clearTimeout(this.t); this.t = setTimeout(() => this.push(), 2500); },
  async push() {
    if (!cloud.user() || this.busy) return;
    this.busy = true; acctButton('syncing');
    try { this.at = await cloud.pushLibrary(libraryDoc()); this.dirty = false; acctButton(); }
    catch (e) { console.warn('sync', e); acctButton('error'); }
    finally { this.busy = false; }
  },
  // On start (and right after signing in): bring this device and the cloud together.
  async start(firstTime) {
    if (!cloud.user()) return;
    acctButton('syncing');
    try {
      const row = await cloud.pullLibrary();
      if (!row) { await this.push(); return; }                                  // first device: upload
      const newer = row.updated_at > this.at;
      if (firstTime || (newer && this.dirty)) { await applyDoc(row.data, true); await this.push(); }  // both changed: merge
      else if (newer) { await applyDoc(row.data, false); this.at = row.updated_at; }         // another device changed it
      else if (this.dirty) await this.push();
      acctButton(); render();
    } catch (e) { console.warn('sync', e); acctButton('error'); }
  },
};
addEventListener('online', () => sync.dirty && sync.push());
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && cloud.user()) sync.start(false); });

function acctButton(state) {
  const b = $('acct');
  if (!cloud.cloudReady) return;
  b.hidden = false;
  const u = cloud.user();
  b.className = 'acct' + (u ? ' in' : '') + (state ? ' ' + state : '');
  b.textContent = u ? u.email[0].toUpperCase() : 'Sign in';
  b.title = u ? `${u.email}${state === 'syncing' ? ' · syncing…' : state === 'error' ? ' · sync failed, will retry' : ' · synced'}` : 'Sign in to sync your library and share mixes';
}
cloud.onAuth(() => { acctButton(); render(); updatePlayer(); });
$('acct').onclick = e => {
  const u = cloud.user();
  if (!u) return signInDialog();
  const r = e.currentTarget.getBoundingClientRect();
  openMenu(r.right - 220, r.bottom + 6, [
    { label: 'Sync now', icon: '⟳', run: () => sync.start(false) },
    { label: 'Sign out', icon: '⎋', run: async () => { await cloud.signOut(); localStorage.removeItem('encore.syncedAt'); sync.dirty = false; toast('Signed out. Sign in again to see your library.'); } },
  ], u.email);
};
// Library, Liked and mixes are for signed-in listeners. Returns true (and asks them to sign in) when signed out.
const GATED = { library: 'your library', liked: 'your Liked songs', mix: 'your mixes', album: 'your library' };
function needSignIn(what) {
  if (!cloud.cloudReady || cloud.user()) return false;
  toast(`Sign in to use ${what}`);
  signInDialog();
  return true;
}
function renderSignInGate(v, what) {
  v.innerHTML = `<div class="page"><div class="empty glass"><div class="big-ico">${I.music}</div><h2>Sign in to see ${what}</h2>
    <p>Your library, Liked songs and mixes are saved to your account, so they follow you to every device.</p>
    <div class="acts" style="justify-content:center"><button class="pill solid" data-act="signin">Sign in</button><a class="pill" href="#/home">Go to Home</a></div></div></div>`;
  v.onclick = e => { if (e.target.closest('[data-act=signin]')) signInDialog(); };
  v.ondblclick = null;
}
async function signInDialog() {
  const email = await dialog({ title: 'Sign in to Encore', text: "We'll email you a sign-in link. No password needed. Your library then syncs to every device you sign in on.", value: '', ok: 'Email me a link' });
  if (!email) return;
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) return toast('That email address does not look right');
  try { await cloud.sendSignInLink(email.trim()); toast('Check your email for the sign-in link'); }
  catch (e) { toast('Could not send the link: ' + e.message); }
}

async function shareMixLink(m) {
  if (!cloud.cloudReady) return toast('Share links need the Encore backend, which is not set up yet');
  if (!cloud.user()) { toast('Sign in to share mixes'); return signInDialog(); }
  const parts = m.parts.map(partById).filter(Boolean);
  const songs = [...new Set(parts.map(p => p.songId))].map(songById).filter(Boolean);
  const local = songs.filter(x => x.provider === 'local');
  const ok = parts.filter(p => songById(p.songId)?.provider !== 'local');
  if (!ok.length) return toast('Only Audius and YouTube parts can be shared; files on your device stay private');
  try {
    const id = await cloud.shareMix(m.name, { parts: ok.map(({ id, songId, name, start, end, fadeIn, fadeOut }) => ({ id, songId, name, start, end, fadeIn, fadeOut })), songs: songs.filter(x => x.provider !== 'local').map(({ peaks, ...x }) => x) });
    const url = cloud.shareUrl(id);
    await navigator.clipboard?.writeText(url).catch(() => {});
    await dialog({ title: 'Share link ready', text: `Anyone with this link can play "${m.name}". It's a snapshot: later changes to the mix don't update it.${local.length ? ` ${plural(local.length, 'song')} from files on your device were left out.` : ''}`, value: url, ok: 'Done' });
  } catch (e) { toast('Could not make a share link: ' + e.message); }
}

const sharedCache = new Map();
async function renderShared(v) {
  const id = route.id;
  v.innerHTML = `<div class="page"><div class="empty glass"><h2>Opening shared mix…</h2></div></div>`;
  if (!cloud.cloudReady) { v.innerHTML = `<div class="page"><div class="empty glass"><h2>Shared mixes aren't available</h2><p>This copy of Encore isn't connected to a backend.</p><a class="pill solid" href="#/home">Go to Home</a></div></div>`; return; }
  let mix = sharedCache.get(id);
  if (!mix) {
    try { mix = await cloud.getShared(id); } catch (e) { mix = { error: e.message }; }
    if (mix) sharedCache.set(id, mix);
  }
  if (route.name !== 'shared' || route.id !== id) return;
  if (!mix || mix.error) { v.innerHTML = `<div class="page"><div class="empty glass"><h2>${mix ? 'Could not open this mix' : 'This link no longer works'}</h2><p>${esc(mix?.error || 'The mix may have been unshared.')}</p><a class="pill solid" href="#/home">Go to Home</a></div></div>`; return; }
  for (const x of mix.data.songs || []) if (!songById(x.id)) remote.set(x.id, x);
  const parts = (mix.data.parts || []).filter(p => songById(p.songId));
  const items = parts.map(itemFromPart).map(it => ({ ...it, key: 'sh' + id + it.key }));
  const sec = parts.reduce((a, p) => a + p.end - p.start, 0);
  const cover = songById(parts[0]?.songId);
  v.innerHTML = `<div class="page">
    <div class="mixhead"><div class="cover"><div style='width:100%;height:100%;${artStyle(cover)}'></div></div><div>
      <div class="eyebrow">Shared part mix</div><h1>${esc(mix.name)}</h1><p>${plural(parts.length, 'part')} · ${Math.max(1, Math.round(sec / 60))} min</p>
      <div class="acts"><button class="playbtn" data-act="play" title="Play">${I.play}</button><button class="pill solid" data-act="keep">＋ Save to my library</button></div></div></div>
    <div class="rows glass">${parts.map((p, i) => { const sg = songById(p.songId); return `<div class="r" data-i="${i}"><span class="idx">${i + 1}</span><div class="art" style='${artStyle(sg)}'></div><div class="tt"><b>${esc(p.name)}</b><small>${esc(sg.title)} · ${esc(sg.artist)}</small></div><span class="hide-sm"></span><span class="hide-sm">${fmt(p.start)} – ${fmt(p.end)}</span><span>${fmt(p.end - p.start)}</span><span><button class="ico" data-a="play" title="Play">${I.play}</button></span></div>`; }).join('')}</div>
  </div>`;
  v.onclick = e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'play') { playItems(items, 0, mix.name, false); go('#/now'); }
    if (act === 'keep') {
      for (const x of mix.data.songs || []) if (!S.songs.some(y => y.id === x.id)) { S.songs.push(x); remote.delete(x.id); db.putSong(x); }
      const ids = parts.map(p => { const c = { ...p, id: uid(), createdAt: Date.now() }; S.parts.push(c); return c.id; });
      const m = { id: uid(), name: mix.name, parts: ids }; S.mixes.push(m); save();
      toast(`Saved "${m.name}" to your library`); go('#/mix/' + m.id);
    }
    const r = e.target.closest('[data-a=play]')?.closest('.r');
    if (r) { playItems(items, +r.dataset.i, mix.name, false); go('#/now'); }
  };
}

// ---------------------------------------------------------------- radio
// A station of similar songs from Audius, started from a song or an artist. Songs you skip early are
// remembered for the session and kept out of later radio picks.
const radioSkips = new Set();
function radioMix(seedSongs, pool, max = 30) {
  const seen = new Set(seedSongs.map(x => x.id)), perArtist = new Map(), out = [];
  for (const t of pool) {
    if (seen.has(t.id) || radioSkips.has(t.id) || !(t.duration > 60 && t.duration < 720)) continue; // songs, not snippets or hour-long DJ mixes
    const a = t.artist.toLowerCase(), n = perArtist.get(a) || 0;
    if (n >= 2) continue;                      // variety: at most two songs per artist
    perArtist.set(a, n + 1); seen.add(t.id); out.push(t);
    if (out.length >= max) break;
  }
  return out;
}
async function radioPool({ song, artist }) {
  if (artist) {
    const a = await audius.artist(artist).catch(() => null);
    const top = (a?.tracks || []).filter(t => t.duration > 60 && t.duration < 720).slice(0, 3);
    const rel = (await Promise.all(top.map(t => audius.related(t.trackId, 25).catch(() => [])))).flat();
    if (!top.length) { const hits = await audius.search(artist).catch(() => []); if (hits[0]) return { seeds: [], pool: [...hits, ...await audius.related(hits[0].trackId).catch(() => [])] }; }
    return { seeds: top.slice(0, 2), pool: interleave(rel, top.slice(2)) };
  }
  const base = song.provider === 'audius' ? song : await audius.match(song);
  if (!base) return { seeds: [song], pool: [] };
  const rel = await audius.related(base.trackId, 40).catch(() => []);
  return { seeds: base.id === song.id ? [song] : [song], pool: base.id === song.id ? rel : [base, ...rel] };
}
const interleave = (a, b) => { const out = []; for (let i = 0; i < Math.max(a.length, b.length); i++) { if (a[i]) out.push(a[i]); if (b[i]) out.push(b[i]); } return out; };
async function startRadio(seed) {
  const name = seed.song ? seed.song.title : seed.artist;
  toast(`Starting ${name} radio…`);
  try {
    const { seeds, pool } = await radioPool(seed);
    const list = [...seeds, ...radioMix(seeds, shuffled(pool))];
    if (list.length < 2) return toast(`Couldn't find songs like ${name} on Audius`);
    list.forEach(keep);
    S.radio = { name, seed: seed.song ? { songId: seed.song.id } : { artist: seed.artist } };
    playSongs(list, 0, `${name} radio`);
    go('#/now');
    list.slice(1, 4).forEach(x => warm?.(x));
  } catch (e) { toast('Radio could not start: ' + e.message); }
}

// ---------------------------------------------------------------- autoplay
// When the queue is about to run out, add similar songs so the music doesn't stop: for a radio
// station always, otherwise when Autoplay is on and Repeat is off.
const auto = { busy: false, tried: '' };
const isRadioQueue = () => !!S.radio && S.queueName === `${S.radio.name} radio`;
async function topUp() {
  const n = engine.now(), q = engine.queue;
  if (auto.busy || !n || !q.length) return;
  if (q.length - 1 - n.pos > 2) return;                          // plenty left
  const radio = isRadioQueue();
  if (!radio && (S.settings.autoplay === false || engine.repeatAll || engine.repeatOne)) return;
  const sig = q.length + '|' + q[q.length - 1].key;
  if (auto.tried === sig) return;                                // one try per queue state
  auto.busy = true; auto.tried = sig;
  try {
    const inQueue = new Set(q.map(it => it.songId));
    const recent = [...new Set(q.slice(-4).map(it => it.songId))].map(songById).filter(Boolean);
    const seed = recent[Math.floor(Math.random() * recent.length)];
    if (!seed) return;
    const { pool } = await radioPool({ song: seed });
    const more = radioMix([], shuffled(pool).filter(t => !inQueue.has(t.id)), 10);
    if (!more.length || engine.queue !== q && engine.queue.length !== q.length) return;
    more.forEach(keep);
    engine.enqueue(more.map(t => ({ ...itemFromSong(t), key: 'a' + t.id, auto: true })));
    more.slice(0, 2).forEach(t => warm(t));
    if (!radio) toast(`Autoplay: added ${plural(more.length, 'similar song')}`);
  } catch (e) { console.warn('autoplay', e); }
  finally { auto.busy = false; }
}
engine.addEventListener('change', () => { topUp(); });

// ---------------------------------------------------------------- listening log (for Encore Wrapped)
// Seconds listened, per day, song, part, artist and source, plus play counts. Small: one number per key.
const dayKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
function mergeStats(a, b) {
  const out = { v: 1, days: {}, songs: {}, parts: {}, artists: {}, sources: {} };
  for (const k of ['days', 'artists', 'sources']) for (const src of [a?.[k] || {}, b?.[k] || {}]) for (const [x, n] of Object.entries(src)) out[k][x] = Math.max(out[k][x] || 0, n);
  for (const k of ['songs', 'parts']) for (const src of [a?.[k] || {}, b?.[k] || {}]) for (const [x, e] of Object.entries(src)) {
    const o = out[k][x] ||= { ...e, s: 0, n: 0 };
    o.s = Math.max(o.s, e.s || 0); o.n = Math.max(o.n, e.n || 0);
  }
  return out;
}
let statKey = null, statT = 0;
setInterval(() => {
  const it = engine.playing && !engine.loading && engine.cur?.it;
  if (!it || document.hidden && engine.cur?.kind === 'youtube') return;
  const song = songById(it.songId); if (!song) return;
  const st = S.stats, d = dayKey();
  st.days[d] = (st.days[d] || 0) + 1;
  const e = st.songs[song.id] ||= { t: song.title, a: song.artist, p: song.provider, s: 0, n: 0 };
  e.s++;
  if (it.partId) { const p = st.parts[it.partId] ||= { t: it.label || '', song: song.id, s: 0, n: 0 }; p.s++; }
  for (const a of splitArtists(song.artist)) st.artists[a] = (st.artists[a] || 0) + 1;
  st.sources[song.provider || 'local'] = (st.sources[song.provider || 'local'] || 0) + 1;
  if (statKey !== it.key) { statKey = it.key; e.n++; if (it.partId) st.parts[it.partId].n++; }
  if (++statT % 20 === 0) save(); // keep the log without writing every second
}, 1000);

// ---------------------------------------------------------------- Encore Wrapped
const fmtMins = sec => { const m = Math.round(sec / 60); return sec < 60 ? (sec ? sec + ' sec' : '0 minutes') : m < 60 ? plural(m, 'minute') : (m / 60).toFixed(m < 600 ? 1 : 0).replace(/\.0$/, '') + ' hours'; };
const SRC_NAME = { audius: 'Audius', youtube: 'YouTube', local: 'Your files' };
function rankRows(list, label, sub, value, art) {
  const max = Math.max(...list.map(value), 1);
  return `<div class="rank glass">${list.map((x, i) => `<div class="rk" title="${esc(label(x))}: ${fmtMins(value(x))}">
    <span class="idx">${i + 1}</span>${art ? `<div class="art" style='${art(x)}'></div>` : ''}<div class="tt"><b>${esc(label(x))}</b>${sub ? `<small>${esc(sub(x))}</small>` : ''}</div>
    <div class="bar"><i style="width:${(value(x) / max * 100).toFixed(1)}%"></i></div><span class="v">${fmtMins(value(x))}</span></div>`).join('')}</div>`;
}
function renderWrapped(v) {
  const st = S.stats, total = Object.values(st.days).reduce((a, b) => a + b, 0);
  const year = new Date().getFullYear(), yearSec = Object.entries(st.days).filter(([d]) => d.startsWith(year + '-')).reduce((a, [, n]) => a + n, 0);
  if (!total) { v.innerHTML = `<div class="page"><div class="empty glass"><h2>Nothing to wrap yet</h2><p>Play some songs and parts. Encore keeps track of what you listen to (on this device and your account only) and builds your stats here.</p><a class="pill solid" href="#/home">Go to Home</a></div></div>`; return; }
  const songs = Object.entries(st.songs).map(([id, e]) => ({ id, ...e })).sort((a, b) => b.s - a.s).slice(0, 5);
  const artists = Object.entries(st.artists).map(([name, s]) => ({ name, s })).sort((a, b) => b.s - a.s).slice(0, 5);
  const parts = Object.entries(st.parts).map(([id, e]) => ({ id, ...e, p: partById(id) })).filter(x => x.p).sort((a, b) => b.n - a.n || b.s - a.s).slice(0, 5);
  const clipCount = new Map(); for (const p of S.parts) clipCount.set(p.songId, (clipCount.get(p.songId) || 0) + 1);
  const clipped = [...clipCount].map(([id, n]) => ({ song: songById(id), n })).filter(x => x.song).sort((a, b) => b.n - a.n).slice(0, 5);
  const sources = Object.entries(st.sources).map(([k, s]) => ({ k, s })).sort((a, b) => b.s - a.s);
  const days = [...Array(30)].map((_, i) => { const d = new Date(); d.setDate(d.getDate() - 29 + i); const k = dayKey(d); return { k, d, s: st.days[k] || 0 }; });
  const peak = Math.max(...days.map(d => d.s), 60);
  const activeDays = Object.values(st.days).filter(n => n >= 60).length;
  let streak = 0; for (let i = days.length - 1; i >= 0 && days[i].s >= 60; i--) streak++;
  const top = songs[0], topArtist = artists[0];
  const songArt = x => artStyle(songById(x.id) || { title: x.t });
  v.innerHTML = `<div class="page wrapped">
    <div class="wrap-hero glass"><div class="eyebrow">Encore Wrapped</div><h1>Your music, so far</h1>
      <p>${top ? `Your most-played song is <b>${esc(top.t)}</b>` : ''}${topArtist ? ` and your top artist is <b>${esc(topArtist.name)}</b>` : ''}.</p></div>
    <div class="tiles">
      <div class="tile glass"><small>Listened in total</small><b>${fmtMins(total)}</b></div>
      <div class="tile glass"><small>In ${year}</small><b>${fmtMins(yearSec)}</b></div>
      <div class="tile glass"><small>Parts you made</small><b>${S.parts.filter(p => !p.whole).length}</b></div>
      <div class="tile glass"><small>Days you listened</small><b>${activeDays}</b>${streak > 1 ? `<span>${streak}-day streak</span>` : ''}</div>
    </div>
    <div class="shelf-h"><h3>Last 30 days</h3><span class="muted-note">Minutes listened per day</span></div>
    <div class="daychart glass" role="img" aria-label="Minutes listened per day over the last 30 days">
      <div class="plot">${days.map(d => `<div class="col" tabindex="0" data-tip="${d.d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}: ${fmtMins(d.s)}"><i style="height:${d.s ? Math.max(3, d.s / peak * 100) : 0}%"></i></div>`).join('')}</div>
      <div class="axis"><span>${days[0].d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}</span><span>Today</span></div>
      <div class="tip" id="dayTip" hidden></div>
      <details class="tableview"><summary>Show as table</summary><table>${days.filter(d => d.s).map(d => `<tr><td>${d.d.toLocaleDateString()}</td><td>${fmtMins(d.s)}</td></tr>`).join('') || '<tr><td>No listening in the last 30 days</td></tr>'}</table></details>
    </div>
    <div class="wrap-grid">
      <section><div class="shelf-h"><h3>Top songs</h3></div>${rankRows(songs, x => x.t, x => x.a, x => x.s, songArt)}</section>
      <section><div class="shelf-h"><h3>Top artists</h3></div>${rankRows(artists, x => x.name, null, x => x.s)}</section>
      ${parts.length ? `<section><div class="shelf-h"><h3>Most-replayed parts</h3></div>${rankRows(parts, x => x.p.name, x => `${plural(x.n, 'play')} · ${songById(x.p.songId)?.title || ''}`, x => x.s, x => artStyle(songById(x.p.songId)))}</section>` : ''}
      ${clipped.length ? `<section><div class="shelf-h"><h3>Songs you clipped most</h3></div><div class="rank glass">${clipped.map((x, i) => `<div class="rk"><span class="idx">${i + 1}</span><div class="art" style='${artStyle(x.song)}'></div><div class="tt"><b>${esc(x.song.title)}</b><small>${esc(x.song.artist)}</small></div><span></span><span class="v">${plural(x.n, 'part')}</span></div>`).join('')}</div></section>` : ''}
      <section><div class="shelf-h"><h3>Where your music comes from</h3></div>${rankRows(sources, x => SRC_NAME[x.k] || x.k, null, x => x.s)}</section>
    </div>
  </div>`;
  const tip = $('dayTip'), plot = v.querySelector('.plot');
  const show = c => { tip.textContent = c.dataset.tip; tip.hidden = false; const r = c.getBoundingClientRect(), pr = plot.parentElement.getBoundingClientRect(); tip.style.left = Math.min(pr.width - 150, Math.max(0, r.left - pr.left + r.width / 2 - 75)) + 'px'; c.classList.add('on'); };
  const hide = c => { tip.hidden = true; c?.classList.remove('on'); };
  plot.onpointerover = e => { const c = e.target.closest('.col'); if (c) show(c); };
  plot.onpointerout = e => hide(e.target.closest('.col'));
  plot.onfocusin = e => show(e.target); plot.onfocusout = e => hide(e.target);
}

// ---------------------------------------------------------------- volume, mute, sleep timer, shortcuts
const VOL_ON = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 5 6 9H2v6h4l5 4zM15.5 8.5a5 5 0 0 1 0 7"/></svg>';
const VOL_OFF = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 5 6 9H2v6h4l5 4zM22 9l-6 6M16 9l6 6"/></svg>';
let unmuteTo = 0.8;
function setVolume(v) {
  v = Math.max(0, Math.min(1, Math.round(v * 100) / 100));
  engine.volume = S.settings.volume = v; $('vol').value = v; save();
  $('pMute').innerHTML = v ? VOL_ON : VOL_OFF; $('pMute').title = v ? 'Mute (M)' : 'Unmute (M)';
}
function toggleMute() {
  if (S.settings.volume > 0) { unmuteTo = S.settings.volume; setVolume(0); } else setVolume(unmuteTo || 0.8);
}
$('pMute').onclick = toggleMute;
$('pMute').innerHTML = VOL_ON;
function seekBy(d) { const n = engine.now(); if (n) engine.seek(Math.max(n.it.start, Math.min(n.it.end - 0.5, n.t + d))); }

// Sleep timer: fades out over 10 seconds, then pauses and puts the volume back.
const sleep = { at: 0, t: null, endKey: null };
function setSleep(val) {
  clearInterval(sleep.t); sleep.at = 0; sleep.endKey = null; $('sleepLeft').textContent = '';
  if (!val) return;
  if (val === 'end') { sleep.endKey = engine.now()?.it.key || null; sleep.endCur = engine.cur; if (!sleep.endKey) { $('sleep').value = ''; return toast('Nothing is playing'); } toast('Encore will stop after this song'); }
  else { sleep.at = Date.now() + val * 60e3; toast(`Encore will stop in ${val < 60 ? val + ' minutes' : val / 60 + (val === 60 ? ' hour' : ' hours')}`); }
  sleep.t = setInterval(sleepTick, 250); sleepTick();
}
function sleepTick() {
  if (sleep.endKey) {
    // Stop when playback moves on from this song (also with Repeat One, where the "next" is the same
    // song again), fading out over the last seconds or the crossfade, whichever is longer.
    const n = engine.now();
    if (!n || engine.cur !== sleep.endCur) return goToSleep(true);
    const left = n.it.end - n.t;
    $('sleepLeft').textContent = fmt(left);
    if (left <= Math.max(2, engine.xfade + 0.5) && !sleep.fading) { sleep.fading = true; engine.master?.gain.setTargetAtTime(0, engine.ctx.currentTime, Math.max(0.3, left / 4)); }
    if (left < 0.4) goToSleep();
    return;
  }
  const left = (sleep.at - Date.now()) / 1000;
  $('sleepLeft').textContent = fmt(left);
  if (left <= 10 && !sleep.fading) { sleep.fading = true; engine.master?.gain.setTargetAtTime(0, engine.ctx.currentTime, 2.5); }
  if (left <= 0) goToSleep();
}
function goToSleep(now) {
  clearInterval(sleep.t); sleep.fading = false;
  if (engine.playing) engine.pause();
  setTimeout(() => { engine.volume = S.settings.volume; }, now ? 0 : 300); // fade done: restore the level for next time
  sleep.at = 0; sleep.endKey = null; $('sleep').value = ''; $('sleepLeft').textContent = '';
  toast('Sleep timer: paused. Good night');
}
$('sleep').onchange = e => setSleep(e.target.value === 'end' ? 'end' : +e.target.value || 0);

function showShortcuts() {
  const rows = [['Space', 'Play / pause'], ['N / P', 'Next / previous'], ['Shift + → / ←', 'Forward / back 10 seconds'], ['Shift + ↑ / ↓', 'Volume up / down'], ['M', 'Mute'], ['S', 'Shuffle'], ['R', 'Repeat (all → one → off)'], ['L', 'Like what is playing'], ['Q', 'Queue'], ['/', 'Search'], ['→ / ←', 'Next / previous on Now Playing'], ['?', 'This list']];
  const studio = [['Space', 'Preview the part'], ['I / O', 'Start / end at the playhead'], ['← / →', 'Move start'], ['Shift + ← / →', 'Move end']];
  const m = $('modal');
  m.innerHTML = `<div class="dialog glass keys"><h3>Keyboard shortcuts</h3><div class="kgrid">${rows.map(([k, d]) => `<kbd>${k}</kbd><span>${d}</span>`).join('')}</div>
    <h4>In Parts Studio</h4><div class="kgrid">${studio.map(([k, d]) => `<kbd>${k}</kbd><span>${d}</span>`).join('')}</div><div class="btns"><button class="pill solid" data-x>Done</button></div></div>`;
  m.hidden = false;
  const close = () => { m.hidden = true; m.innerHTML = ''; removeEventListener('keydown', esc2, true); };
  const esc2 = e => { if (e.key === 'Escape' || e.key === '?') { e.stopPropagation(); e.preventDefault(); close(); } };
  addEventListener('keydown', esc2, true);
  m.onclick = e => { if (e.target === m || e.target.closest('[data-x]')) close(); };
  m.querySelector('[data-x]').focus();
}
$('keysHelp').onclick = showShortcuts;

// ---------------------------------------------------------------- equaliser
const EQ_PRESETS = { Flat: [0, 0, 0, 0, 0], 'Bass boost': [6, 3, 0, 0, 0], 'Treble boost': [0, 0, 0, 3, 6], Vocal: [-2, -1, 3, 4, 1], Loudness: [5, 1, -1, 1, 4], Acoustic: [3, 1, 1, 2, 2], 'Bass cut': [-6, -2, 0, 0, 0] };
const eqPreset = g => Object.keys(EQ_PRESETS).find(k => EQ_PRESETS[k].every((x, i) => x === g[i])) || 'Custom';
function showEqName() { const n = eqPreset(S.settings.eq || [0, 0, 0, 0, 0]); $('eqName').textContent = n === 'Flat' ? '' : '· ' + n; }
function setEq(g) { S.settings.eq = g.map(x => Math.max(-12, Math.min(12, Math.round(x)))); engine.setEq(S.settings.eq); showEqName(); save(); }
function showEq() {
  const m = $('modal'), label = f => f >= 1000 ? f / 1000 + ' kHz' : f + ' Hz';
  const draw = () => {
    const g = S.settings.eq, cur = eqPreset(g);
    m.innerHTML = `<div class="dialog glass eqd" role="dialog" aria-label="Equaliser"><h3>Equaliser</h3>
      <div class="chips">${Object.keys(EQ_PRESETS).map(k => `<button class="chip ${cur === k ? 'on' : ''}" data-pre="${k}">${k}</button>`).join('')}${cur === 'Custom' ? '<span class="chip on">Custom</span>' : ''}</div>
      <div class="bands">${EQ_BANDS.map(([f], i) => `<label class="band"><span class="db">${g[i] > 0 ? '+' : ''}${g[i]} dB</span><input type="range" min="-12" max="12" step="1" value="${g[i]}" data-band="${i}" aria-label="${label(f)}" orient="vertical"><span>${label(f)}</span></label>`).join('')}</div>
      <p class="muted-note">Applies to Audius songs and your own files. YouTube's audio can't be changed by other apps.</p>
      <div class="btns"><button class="pill solid" data-x>Done</button></div></div>`;
    m.querySelector('[data-x]').focus();
  };
  draw(); m.hidden = false;
  const close = () => { m.hidden = true; m.innerHTML = ''; removeEventListener('keydown', onKey, true); };
  const onKey = e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  addEventListener('keydown', onKey, true);
  m.onclick = e => { if (e.target === m || e.target.closest('[data-x]')) return close(); const p = e.target.closest('[data-pre]'); if (p) { setEq(EQ_PRESETS[p.dataset.pre]); draw(); } };
  m.oninput = e => { const b = e.target.closest('[data-band]'); if (!b) return; const g = [...S.settings.eq]; g[+b.dataset.band] = +b.value; setEq(g); b.parentElement.querySelector('.db').textContent = `${g[+b.dataset.band] > 0 ? '+' : ''}${g[+b.dataset.band]} dB`; };
  m.onchange = e => { if (e.target.closest('[data-band]')) draw(); };
}
$('eqBtn').onclick = showEq;
