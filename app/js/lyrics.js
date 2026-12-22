// Lyrics from LRCLIB (https://lrclib.net), an open database of time-synced lyrics. No key needed.
// Lyrics are fetched on demand, shown in the app, and cached on this device only.
import { db } from './store.js';

const API = 'https://lrclib.net/api';
const mem = new Map();
const RETRY_MISS = 7 * 864e5; // look again for a song that had no lyrics after a week

// "Rick Astley - Never Gonna Give You Up (Official Music Video) [4K]" -> track + artist
function clean(song) {
  let title = (song.title || '').replace(/\s*[([{][^)\]}]*[)\]}]\s*/g, ' ');
  title = title.replace(/\b(official|music|lyric|lyrics|video|audio|visualizer|hd|4k|remaster(ed)?)\b/gi, ' ');
  let artist = (song.artist || '').replace(/\s*-\s*Topic$/i, '').replace(/VEVO$/i, '').split(/,|&| x | feat\.? | ft\.? /i)[0].trim();
  const dash = title.split(/\s+[-–—]\s+/);
  if (dash.length > 1) {
    const [a, ...rest] = dash;
    if (!artist || a.toLowerCase().includes(artist.toLowerCase()) || artist.toLowerCase().includes(a.toLowerCase().trim())) { artist = a.trim(); title = rest.join(' '); }
  }
  title = title.replace(/\b(feat\.?|ft\.?)\s.*$/i, '').replace(/\s+/g, ' ').trim();
  return { track: title, artist };
}

// "[01:02.50] line" (several tags on one line allowed) -> [{ t, text }]
export function parseLRC(text) {
  const out = [];
  for (const raw of (text || '').split(/\r?\n/)) {
    const tags = [...raw.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
    if (!tags.length) continue;
    const line = raw.replace(/\[[^\]]*\]/g, '').trim();
    for (const m of tags) out.push({ t: +m[1] * 60 + +m[2], text: line });
  }
  return out.sort((a, b) => a.t - b.t);
}

async function getJSON(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error('Lyrics service returned ' + r.status);
  return r.json();
}

function pick(list, duration) {
  const ok = (list || []).filter(x => !x.instrumental && (x.syncedLyrics || x.plainLyrics));
  const near = x => duration ? Math.abs((x.duration || 0) - duration) : 0;
  ok.sort((a, b) => (!!b.syncedLyrics - !!a.syncedLyrics) || near(a) - near(b));
  const best = ok[0];
  // a long video (intro, outro) can differ from the album length; only reject clearly different songs
  return best && (!duration || near(best) < Math.max(20, duration * 0.15)) ? best : null;
}

function shape(x) {
  if (!x) return { none: true, at: Date.now() };
  const lines = parseLRC(x.syncedLyrics);
  return { synced: lines.length > 0, lines, plain: x.plainLyrics || '', track: x.trackName, artist: x.artistName, offset: 0, at: Date.now() };
}

// The lyrics for a song: { synced, lines, plain, offset } or { none: true }.
export async function lyricsFor(song) {
  if (mem.has(song.id)) return mem.get(song.id);
  const p = (async () => {
    const saved = await db.get('lyrics:' + song.id).catch(() => null);
    if (saved && !(saved.none && Date.now() - saved.at > RETRY_MISS)) return saved;
    const { track, artist } = clean(song);
    if (!track) return shape(null);
    const d = song.duration > 0 && song.provider !== 'youtube' ? Math.round(song.duration) : 0;
    let hit = null;
    if (artist && d) hit = await getJSON(`${API}/get?track_name=${encodeURIComponent(track)}&artist_name=${encodeURIComponent(artist)}&duration=${d}`).catch(() => null);
    if (!hit?.syncedLyrics && artist) hit = pick(await getJSON(`${API}/search?track_name=${encodeURIComponent(track)}&artist_name=${encodeURIComponent(artist)}`), d) || hit;
    if (!hit) hit = pick(await getJSON(`${API}/search?q=${encodeURIComponent((artist + ' ' + track).trim())}`), d);
    const res = shape(hit);
    db.set('lyrics:' + song.id, res).catch(() => {});
    return res;
  })();
  mem.set(song.id, p);
  p.catch(() => mem.delete(song.id));
  return p;
}

// Nudge the timing (a video often has a longer intro than the album track).
export async function setLyricsOffset(song, offset) {
  const l = await lyricsFor(song);
  if (l.none) return l;
  l.offset = Math.round(offset * 10) / 10;
  db.set('lyrics:' + song.id, l).catch(() => {});
  return l;
}

// Index of the line being sung at song time t (-1 before the first line).
export function lineAt(lines, t) {
  let lo = 0, hi = lines.length - 1, ans = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (lines[m].t <= t) { ans = m; lo = m + 1; } else hi = m - 1; }
  return ans;
}
