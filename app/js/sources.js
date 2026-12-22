// Sources: where audio comes from. Every song has a `provider`:
//   local   - a file on this computer (blob stored in IndexedDB)
//   audius  - a track streamed from the open Audius API (only the needed byte range is fetched)
//   youtube - a video played through the YouTube IFrame player (no raw audio, so it gets its own voice type)

const APP = 'Encore';
const API = 'https://api.audius.co/v1';
const q = s => encodeURIComponent(s);
const withApp = path => API + path + (path.includes('?') ? '&' : '?') + 'app_name=' + APP;

// Audius storage nodes sometimes stall without answering; a request that takes too long is given up
// (and retried by the caller) instead of leaving the player on "Loading…".
function timedFetch(url, init = {}, ms = 6000) {
  const t = AbortSignal.timeout(ms);
  return fetch(url, { ...init, signal: init.signal ? AbortSignal.any([init.signal, t]) : t });
}

// Bytes [from, to] of a ranged response. Some storage nodes ignore Range and send the whole file
// (200 instead of 206): then read only as far as needed and cancel the rest of the download.
async function rangeBytes(r, from, to) {
  if (r.status === 206 || !r.body) return new Uint8Array(await r.arrayBuffer());
  if (to > 24e6) { r.body.cancel(); throw new Error('this track can only be played from the start'); }
  const rd = r.body.getReader(), out = new Uint8Array(to + 1);
  let got = 0;
  while (got <= to) {
    const { done, value } = await rd.read();
    if (done) break;
    out.set(value.subarray(0, Math.min(value.length, to + 1 - got)), got);
    got += value.length;
  }
  rd.cancel().catch(() => {});
  return out.subarray(from, Math.min(got, to + 1));
}

// ------------------------------------------------------------------ Audius
async function audiusGet(path) {
  const r = await fetch(withApp(path));
  if (!r.ok) throw new Error('Audius returned ' + r.status);
  return (await r.json()).data || [];
}
const mapTrack = t => ({
  id: 'au:' + t.id, provider: 'audius', trackId: t.id, title: t.title, artist: t.user?.name || 'Unknown artist',
  album: '', genre: t.genre || '', duration: t.duration, plays: t.play_count || 0, artUrl: t.artwork?.['480x480'] || t.artwork?.['150x150'] || null,
  link: t.permalink ? 'https://audius.co' + t.permalink : 'https://audius.co', streamable: t.is_streamable !== false && !t.is_stream_gated && !t.stream_conditions, // gated (premium / follow-to-listen) tracks return 403
});
export const audius = {
  search: async query => (await audiusGet(`/tracks/search?query=${q(query)}`)).map(mapTrack).filter(t => t.streamable),
  trending: async () => (await audiusGet('/tracks/trending?limit=24')).map(mapTrack).filter(t => t.streamable),
  streamURL: id => withApp(`/tracks/${id}/stream`),
  // Tracks Audius considers similar (same genre, listened to by the same people).
  related: async (trackId, limit = 30) => (await audiusGet(`/tracks/${trackId}/related?limit=${limit}`)).map(mapTrack).filter(t => t.streamable),
  // The Audius version of a song from elsewhere (a file or a YouTube video), if there is one;
  // otherwise the closest track by the same artist, so radio still has a starting point.
  async match(song) {
    const clean = x => (x || '').toLowerCase().replace(/\(.*?\)|\[.*?\]|official|video|audio|lyrics?/g, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
    const hits = await audius.search(`${song.artist || ''} ${song.title || ''}`.trim()).catch(() => []);
    const t = clean(song.title), a = clean(song.artist);
    return hits.find(h => t.includes(clean(h.title)) || clean(h.title).includes(t)) || hits.find(h => a && clean(h.artist).includes(a)) || hits[0] || null;
  },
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

// Where the MP3 audio starts (after the ID3 tag), how many bytes per second it uses, and the
// storage node's direct URL. api.audius.co answers every stream request with a redirect that
// costs 1-2 s, so it's followed once per track and the final URL is reused (for 20 minutes).
const layout = new Map();
const FRESH = 20 * 60e3;
function mp3Layout(song) {
  const hit = layout.get(song.id);
  if (hit && performance.now() - hit.at < FRESH) return hit.p;
  const p = (async () => {
    // One request usually covers the ID3 tag and the first audio frame; a big cover image needs a second.
    let r, head;
    for (let i = 0; ; i++) { // two tries: a retry often lands on another storage node
      try {
        r = await timedFetch(audius.streamURL(song.trackId), { headers: { Range: 'bytes=0-65535' } }, 5000);
        if (!r.ok) throw new Error('Audius stream failed: ' + r.status);
        head = await rangeBytes(r, 0, 65535);
        break;
      } catch (e) { if (i) throw e; }
    }
    const url = r.url;
    let off = 0;
    if (head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33) off = 10 + ((head[6] << 21) | (head[7] << 14) | (head[8] << 7) | head[9]);
    const fr = off + 4 <= head.length ? head.subarray(off, off + 4)
      : new Uint8Array(await (await timedFetch(url, { headers: { Range: `bytes=${off}-${off + 3}` } })).arrayBuffer());
    return { off, bps: frameBitrate(fr) * 125 || 40000, url };
  })();
  layout.set(song.id, { p, at: performance.now() });
  p.catch(() => layout.delete(song.id));
  return p;
}
// Start that lookup early (on hover, or when a song is queued) so pressing play skips it.
export function warm(song) {
  if (song?.provider === 'audius' && song.streamable !== false) mp3Layout(song).catch(() => {});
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
const done = new Set(); // cache keys whose audio has finished downloading
const remember = (k, p) => {
  cache.set(k, p);
  p.then(() => cache.get(k) === p && done.add(k), () => { cache.delete(k); done.delete(k); });
  while (cache.size > 14) cache.delete(cache.keys().next().value);
  return p;
};
export const audioCache = {
  setFull: (songId, buf) => remember(songId + '|full', Promise.resolve({ buf, base: 0 })),
  drop: songId => { for (const k of [...cache.keys()]) if (k.startsWith(songId + '|')) cache.delete(k); },
  hasFull: songId => cache.has(songId + '|full'),
};

// Audio covering song time [start, end]. Local files and full downloads decode once; Audius parts fetch a slice.
let bg = null; // AbortController for the current fast start's background downloads
export const FAST_HEAD = 5.5; // seconds of a part fetched first for a fast start
export function loadAudio(ctx, song, start = 0, end = song.duration, onProgress, fast = false) {
  const full = song.id + '|full';
  // A full file still downloading isn't worth waiting for when a fast start is possible.
  if (cache.has(full) && (done.has(full) || !fast || song.provider !== 'audius')) return cache.get(full);
  if (song.provider === 'local') return remember(full, song.blob.arrayBuffer().then(ab => ctx.decodeAudioData(ab)).then(buf => ({ buf, base: 0 })));
  if (song.provider === 'audius') {
    // Background pieces of the previous fast start are cancelled: only one song downloads at a time.
    let signal;
    if (fast) { bg?.abort(); bg = new AbortController(); signal = bg.signal; }
    const slice = async (a, b, sig) => {
      const { off, bps, url } = await mp3Layout(song);
      const s0 = Math.max(0, a), s1 = Math.min(song.duration + 1, b);
      const range = { headers: { Range: `bytes=${off + Math.floor(s0 * bps)}-${off + Math.ceil(s1 * bps)}` }, signal: sig };
      const ms = 4000 + (s1 - s0) * bps / 60; // allow ~60 KB/s plus a first-byte wait
      const b0 = off + Math.floor(s0 * bps), b1 = off + Math.ceil(s1 * bps);
      const get = async u => {
        const r = await timedFetch(u, range, ms);
        if (!r.ok) throw new Error('Audius stream failed: ' + r.status);
        const bytes = await rangeBytes(r, b0, b1);
        return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      };
      let ab;
      try { ab = await get(url); }
      catch (e) { // stalled node or expired direct URL: once more through the API
        if (sig?.aborted) throw e;
        layout.delete(song.id);
        ab = await get(audius.streamURL(song.trackId));
      }
      return { buf: await ctx.decodeAudioData(ab), base: s0 };
    };
    // Fast start: fetch just the first seconds as well, play those right away, and switch to the
    // rest when it lands. A small range comes back in ~0.5 s; a whole song (~10 MB) can take 30 s.
    // The pieces download one after another, so the first one gets all the bandwidth.
    const withHead = later => {
      if (!(fast && end - start > 9)) return later();
      const head = slice(start - 1, start + FAST_HEAD);
      const rest = head.catch(() => {}).then(later);
      return head.then(h => ({ ...h, rest }), () => rest);
    };
    const whole = start <= 1 && end >= song.duration - 1;
    if (whole && fast && !onProgress && song.duration > 90) {
      // A whole song in three steps: the first seconds, then about a minute, then the full file.
      const fullFile = () => cache.get(full) || remember(full, mp3Layout(song).then(l => fetchWithProgress(l.url, null, { signal }))
        .then(ab => ctx.decodeAudioData(ab)).then(buf => ({ buf, base: 0 })));
      // Each piece is a few times longer than the one before, so it arrives before that one runs out.
      const steps = [25, 90, 240].map(x => start + x).filter(x => x < end - 20);
      // Long mixes (over 10 minutes) keep coming in 5-minute pieces instead of one huge file.
      const piece = (i, from) => i < steps.length
        ? slice(from - 2, steps[i], signal).then(m => ({ ...m, rest: piece(i + 1, steps[i]) }))
        : song.duration > 600
          ? slice(from - 2, Math.min(end + 1.5, from + 300), signal).then(m => ({ ...m, rest: from + 300 < end ? piece(i, from + 300) : undefined }))
          : fullFile();
      return withHead(() => piece(0, start + FAST_HEAD));
    }
    if (whole || onProgress) return withHead(() => remember(full, mp3Layout(song).then(l => l.url, () => audius.streamURL(song.trackId))
      .then(url => fetchWithProgress(url, onProgress)).then(ab => ctx.decodeAudioData(ab)).then(buf => ({ buf, base: 0 }))));
    const k = `${song.id}|${start.toFixed(1)}-${end.toFixed(1)}`;
    if (cache.has(k) && (done.has(k) || !fast)) return cache.get(k);
    return withHead(() => cache.get(k) || remember(k, slice(start - 2, end + 1.5, signal)));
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
