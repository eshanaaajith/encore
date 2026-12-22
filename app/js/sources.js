// Sources: where audio comes from. Every song has a `provider`:
//   local   - a file on this computer (blob stored in IndexedDB)
//   audius  - a track streamed from the open Audius API (only the needed byte range is fetched)
//   youtube - a video played through the YouTube IFrame player (no raw audio, so it gets its own voice type)

const APP = 'Encore';
const API = 'https://api.audius.co/v1';
const q = s => encodeURIComponent(s);
const withApp = path => API + path + (path.includes('?') ? '&' : '?') + 'app_name=' + APP;

// ------------------------------------------------------------------ Audius
async function audiusGet(path) {
  const r = await fetch(withApp(path));
  if (!r.ok) throw new Error('Audius returned ' + r.status);
  return (await r.json()).data || [];
}
const mapTrack = t => ({
  id: 'au:' + t.id, provider: 'audius', trackId: t.id, title: t.title, artist: t.user?.name || 'Unknown artist',
  album: t.genre || '', duration: t.duration, plays: t.play_count || 0, artUrl: t.artwork?.['480x480'] || t.artwork?.['150x150'] || null,
  link: t.permalink ? 'https://audius.co' + t.permalink : 'https://audius.co', streamable: t.is_streamable !== false && !t.is_stream_gated && !t.stream_conditions, // gated (premium / follow-to-listen) tracks return 403
});
export const audius = {
  search: async query => (await audiusGet(`/tracks/search?query=${q(query)}`)).map(mapTrack).filter(t => t.streamable),
  trending: async () => (await audiusGet('/tracks/trending?limit=24')).map(mapTrack).filter(t => t.streamable),
  streamURL: id => withApp(`/tracks/${id}/stream`),
  // An artist's own profile and their most-played tracks; null if they aren't on Audius.
  async artist(name) {
    const users = await audiusGet(`/users/search?query=${q(name)}`);
    const nl = name.toLowerCase();
    const u = users.find(x => x.name?.toLowerCase() === nl || x.handle?.toLowerCase() === nl);
    if (!u) return null;
    const tracks = (await audiusGet(`/users/${u.id}/tracks?sort=plays&limit=50`)).map(mapTrack).filter(t => t.streamable);
    tracks.sort((a, b) => b.plays - a.plays);
    return { name: u.name, handle: u.handle, followers: u.follower_count, link: 'https://audius.co/' + u.handle,
      photo: u.profile_picture?.['480x480'] || u.profile_picture?.['150x150'] || null, tracks };
  },
};

// Where the MP3 audio starts (after the ID3 tag) and how many bytes per second it uses.
const layout = new Map();
async function mp3Layout(song) {
  if (layout.has(song.id)) return layout.get(song.id);
  const p = (async () => {
    const url = audius.streamURL(song.trackId);
    const head = new Uint8Array(await (await fetch(url, { headers: { Range: 'bytes=0-9' } })).arrayBuffer());
    let off = 0;
    if (head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33) off = 10 + ((head[6] << 21) | (head[7] << 14) | (head[8] << 7) | head[9]);
    const fr = new Uint8Array(await (await fetch(url, { headers: { Range: `bytes=${off}-${off + 3}` } })).arrayBuffer());
    return { off, bps: frameBitrate(fr) * 125 || 40000 };
  })();
  layout.set(song.id, p);
  p.catch(() => layout.delete(song.id));
  return p;
}
function frameBitrate(b) {
  if (b[0] !== 0xff || (b[1] & 0xe0) !== 0xe0) return 0;
  const ver = (b[1] >> 3) & 3, layer = (b[1] >> 1) & 3, idx = b[2] >> 4;
  if (layer !== 1 || idx === 0 || idx === 15) return 0; // only Layer III
  const v1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
  const v2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
  return (ver === 3 ? v1 : v2)[idx];
}

async function fetchWithProgress(url, onProgress, init) {
  const r = await fetch(url, init);
  if (!r.ok) throw new Error('Download failed: ' + r.status);
  const total = +r.headers.get('content-length') || 0;
  if (!r.body || !onProgress) return r.arrayBuffer();
  const rd = r.body.getReader(), parts = [];
  let got = 0;
  for (;;) {
    const { done, value } = await rd.read();
    if (done) break;
    parts.push(value); got += value.length;
    onProgress(total ? got / total : 0, got);
  }
  const out = new Uint8Array(got);
  let p = 0;
  for (const c of parts) { out.set(c, p); p += c.length; }
  return out.buffer;
}

// ------------------------------------------------------------------ decoded audio cache
// Each entry: Promise<{ buf: AudioBuffer, base: seconds of song time at buffer index 0 }>
const cache = new Map();
const remember = (k, p) => {
  cache.set(k, p);
  p.catch(() => cache.delete(k));
  while (cache.size > 14) cache.delete(cache.keys().next().value);
  return p;
};
export const audioCache = {
  setFull: (songId, buf) => remember(songId + '|full', Promise.resolve({ buf, base: 0 })),
  drop: songId => { for (const k of [...cache.keys()]) if (k.startsWith(songId + '|')) cache.delete(k); },
  hasFull: songId => cache.has(songId + '|full'),
};

// Audio covering song time [start, end]. Local files and full downloads decode once; Audius parts fetch a slice.
export function loadAudio(ctx, song, start = 0, end = song.duration, onProgress) {
  const full = song.id + '|full';
  if (cache.has(full)) return cache.get(full);
  if (song.provider === 'local') return remember(full, song.blob.arrayBuffer().then(ab => ctx.decodeAudioData(ab)).then(buf => ({ buf, base: 0 })));
  if (song.provider === 'audius') {
    const whole = start <= 1 && end >= song.duration - 1;
    if (whole || onProgress) return remember(full, fetchWithProgress(audius.streamURL(song.trackId), onProgress).then(ab => ctx.decodeAudioData(ab)).then(buf => ({ buf, base: 0 })));
    const k = `${song.id}|${start.toFixed(1)}-${end.toFixed(1)}`;
    if (cache.has(k)) return cache.get(k);
    return remember(k, (async () => {
      const { off, bps } = await mp3Layout(song);
      const s0 = Math.max(0, start - 2), s1 = Math.min(song.duration + 1, end + 1.5);
      const r = await fetch(audius.streamURL(song.trackId), { headers: { Range: `bytes=${off + Math.floor(s0 * bps)}-${off + Math.ceil(s1 * bps)}` } });
      if (!r.ok) throw new Error('Audius stream failed: ' + r.status);
      return { buf: await ctx.decodeAudioData(await r.arrayBuffer()), base: s0 };
    })());
  }
  return Promise.reject(new Error('No raw audio for ' + song.provider));
}

// ------------------------------------------------------------------ YouTube
export function parseYouTube(text) {
  const s = (text || '').trim();
  const m = s.match(/(?:youtu\.be\/|[?&]v=|\/shorts\/|\/embed\/|\/live\/)([\w-]{11})/) || s.match(/^([\w-]{11})$/);
  return m ? m[1] : null;
}
export async function youtubeInfo(id) {
  const base = { id: 'yt:' + id, provider: 'youtube', videoId: id, title: 'YouTube video', artist: 'YouTube', album: '', duration: 0,
    artUrl: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`, link: 'https://www.youtube.com/watch?v=' + id };
  try {
    const r = await fetch(`https://www.youtube.com/oembed?format=json&url=${q('https://www.youtube.com/watch?v=' + id)}`);
    if (r.ok) { const j = await r.json(); base.title = j.title || base.title; base.artist = j.author_name || base.artist; }
  } catch { /* oEmbed blocked: the player fills in the title later */ }
  return base;
}

let apiP;
export function youtubeAPI() {
  return apiP ??= new Promise((res, rej) => {
    if (window.YT?.Player) return res(window.YT);
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => { prev?.(); res(window.YT); };
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    s.onerror = () => { apiP = null; rej(new Error('Could not load YouTube')); };
    document.head.append(s);
  });
}

// One YouTube player in a given element: the YouTube adapter's minimal interface.
export class YouTubePlayer {
  constructor(el) {
    this.el = el;
    this.state = -1;
    this.ready = youtubeAPI().then(YT => new Promise(res => {
      this.p = new YT.Player(el, {
        width: '100%', height: '100%',
        playerVars: { playsinline: 1, controls: 0, disablekb: 1, rel: 0, modestbranding: 1, iv_load_policy: 3, origin: location.origin },
        events: { onReady: () => res(this), onStateChange: e => { this.state = e.data; this.onState?.(e.data); } },
      });
    }));
  }
  // Preload a video (used only when a part is scheduled to start later, e.g. the next part in a crossfade).
  async load(videoId, start, cue = true) { this.videoId = videoId; await this.ready; if (cue && this.videoId === videoId) this.p.cueVideoById({ videoId, startSeconds: start }); }
  async play(start) {
    await this.ready;
    const token = this.playToken = {};
    // playVideo() right after a cue is often ignored, so a video that hasn't started yet is (re)loaded at the start time.
    if (![1, 2, 3].includes(this.state) && this.videoId) this.p.loadVideoById({ videoId: this.videoId, startSeconds: start ?? 0 });
    else { if (start != null) this.p.seekTo(start, true); this.p.playVideo(); }
    // A fresh player can still drop the first command: nudge it until it is playing or buffering.
    for (const wait of [1200, 2500, 4000]) {
      await new Promise(r => setTimeout(r, wait));
      if (this.playToken !== token) return;
      if ([1, 3].includes(this.state)) { this.playToken = null; return; } // started: done retrying
      if (wait === 2500) this.p.loadVideoById({ videoId: this.videoId, startSeconds: start ?? 0 });
      else this.p.playVideo();
    }
    if (this.playToken === token) this.playToken = null;
  }
  pause() { this.playToken = null; this.p?.pauseVideo?.(); }
  seek(t) { this.p?.seekTo?.(t, true); }
  setVolume(v) { this.p?.setVolume?.(Math.round(Math.max(0, Math.min(1, v)) * 100)); }
  time() { return this.p?.getCurrentTime?.() || 0; }
  duration() { return this.p?.getDuration?.() || 0; }
  title() { return this.p?.getVideoData?.()?.title || ''; }
}
