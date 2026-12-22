// Playback engine: plays a queue of items {songId, start, end, fadeIn, fadeOut, ...} with crossfades.
//
// A "voice" is one playing item. Two kinds share one interface (elapsed(), kill(), onended):
//   BufferVoice  - decoded audio (local files, Audius). Scheduled on the audio clock, so the next
//                  part is queued ahead of time and transitions are sample-accurate.
//   YouTubeVoice - drives a YouTube IFrame player. No raw audio, so fades are volume ramps and the
//                  next part starts when this one is `xfade` seconds from its end.

export const EQ_BANDS = [[60, 'lowshelf'], [250, 'peaking'], [1000, 'peaking'], [4000, 'peaking'], [12000, 'highshelf']];
export class Engine extends EventTarget {
  constructor({ getSong, loadAudio, youtube }) {
    super();
    this.getSong = getSong;
    this.loadAudio = loadAudio;   // (ctx, song, start, end) => Promise<{buf, base}>
    this.youtube = youtube;       // { acquire() => player|null, release(player) }
    this.voices = new Set();
    this.queue = [];
    this.pos = 0;
    this.cur = null;
    this.playing = false;
    this.loading = false;
    this.paused = null;           // {pos, offset}
    this.repeatOne = false;
    this.repeatAll = true;
    this.xfade = 1.5;
    this._vol = 0.8;
    this.gen = 0;
    this.normalize = true;        // even out loudness between parts
    this.loudness = new Map();    // 'songId|start-end' -> measured loudness (dBFS) and peak
    this.pv = null;               // studio preview
  }

  get ctx() {
    if (!this._ctx) {
      this._ctx = new (window.AudioContext || window.webkitAudioContext)();
      this.master = this._ctx.createGain();
      this.master.gain.value = this._vol;
      // A safety limiter after the volume: catches any peak a loudness boost might push over 0 dB.
      this.limiter = this._ctx.createDynamicsCompressor();
      this.limiter.threshold.value = -1.5; this.limiter.knee.value = 0; this.limiter.ratio.value = 20;
      this.limiter.attack.value = 0.002; this.limiter.release.value = 0.12;
      // Five-band equaliser between the volume and the limiter (all flat = no change).
      this.eq = EQ_BANDS.map(([f, type]) => { const b = this._ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = 1.1; b.gain.value = this._eq?.[EQ_BANDS.findIndex(x => x[0] === f)] || 0; return b; });
      this.eq.reduce((a, b) => a.connect(b), this.master).connect(this.limiter).connect(this._ctx.destination);
    }
    return this._ctx;
  }
  get volume() { return this._vol; }
  // Equaliser gains in dB, one per band.
  setEq(gains) { this._eq = gains; if (this.eq) this.eq.forEach((b, i) => b.gain.setTargetAtTime(gains[i] || 0, this.ctx.currentTime, 0.05)); }
  set volume(v) { this._vol = v; if (this.master) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.03); }
  emit() { this.dispatchEvent(new Event('change')); }
  fail(msg) { this.dispatchEvent(new CustomEvent('error', { detail: msg })); }

  // ---- loudness normalisation
  loudKey(it) { return `${it.songId}|${it.start.toFixed(1)}-${it.end.toFixed(1)}`; }
  // Gated RMS over the part, in 400 ms blocks, ignoring near-silent blocks (like the gating in
  // broadcast loudness meters), plus the peak. Cached per part once measured on its full audio.
  measure(buf, from, dur) {
    const sr = buf.sampleRate, a = Math.max(0, Math.floor(from * sr)), b = Math.min(buf.length, Math.floor((from + dur) * sr));
    const chans = Array.from({ length: Math.min(2, buf.numberOfChannels) }, (_, i) => buf.getChannelData(i));
    const block = Math.floor(sr * 0.4), step = 4, energies = [];
    let peak = 0;
    for (let s0 = a; s0 + block <= b; s0 += block) {
      let e = 0, n = 0;
      for (let i = s0; i < s0 + block; i += step) for (const ch of chans) { const v = ch[i]; e += v * v; n++; const av = v < 0 ? -v : v; if (av > peak) peak = av; }
      energies.push(e / n);
    }
    const loud = energies.filter(e => 10 * Math.log10(e + 1e-12) > -50);
    if (!loud.length) return null;
    const mean = loud.reduce((x, y) => x + y, 0) / loud.length;
    return { db: 10 * Math.log10(mean), peak };
  }
  normGain(it, buf, base) {
    const key = this.loudKey(it), full = base <= it.start + 0.01 && base + buf.duration >= it.end - 0.5;
    let m = this.loudness.get(key);
    if (!m) {
      const from = Math.max(0, it.start - base), dur = Math.min(it.end - it.start, buf.duration - from);
      m = this.measure(buf, from, dur);
      if (!m) return 1;
      if (full) this.loudness.set(key, m);
    }
    const TARGET = -14; // dBFS RMS, close to the level streaming services aim for; leaves headroom
    let gdb = Math.max(-12, Math.min(6, TARGET - m.db));
    gdb = Math.min(gdb, -20 * Math.log10(m.peak || 1e-6) - 1); // don't push peaks past -1 dB
    return Math.pow(10, gdb / 20);
  }
  setNormalize(on) { this.normalize = on; for (const v of this.voices) v.renorm?.(); }

  isYT(it) { return this.getSong(it.songId)?.provider === 'youtube'; }
  // Everything a voice needs before it can start: decoded audio, or nothing for YouTube.
  async prepare(it, fast = false) {
    const s = this.getSong(it.songId);
    if (!s) throw new Error('Song missing');
    if (s.provider === 'youtube') return null;
    return this.loadAudio(this.ctx, s, it.start, it.end, undefined, fast);
  }

  setQueue(items, pos = 0) { this.queue = items; return this.start(pos, 0); }

  async start(pos, offset = 0) {
    this.stopPreview();
    const gen = ++this.gen;
    this.killAll(0.25);
    this.paused = null;
    this.pos = pos;
    const it = this.queue[pos];
    if (!it) return this.stop();
    this.playing = true;
    this.loading = true;
    this.emit();
    let audio;
    try { audio = await this.prepare(it, true); } // the user is waiting: fast start
    catch (e) {
      if (gen !== this.gen) return;
      this.fail(`Could not play "${it.label || this.getSong(it.songId)?.title || 'this'}": ${e.message}`);
      this.loading = false;
      if (this.queue.length > 1 && !this.skipping) { this.skipping = true; this.next(); this.skipping = false; } else this.stop();
      return;
    }
    if (gen !== this.gen) return;
    if (this.isYT(it)) this.ctx.resume(); else await this.ctx.resume();
    this.loading = false;
    const v = this.makeVoice(it, audio, this.ctx.currentTime + 0.04, offset, offset > 0 ? 0.2 : it.fadeIn, pos, gen);
    if (!v) return this.stop();
    this.promote(v, gen);
  }

  makeVoice(it, audio, when, offset, fadeIn, pos, gen) {
    const v = this.isYT(it) ? this.ytVoice(it, when, offset, fadeIn, pos, gen) : this.bufferVoice(it, audio, when, offset, fadeIn, pos, gen);
    if (v) this.voices.add(v);
    return v;
  }

  envelope(it, len, fadeIn) {
    return { fi: Math.min(fadeIn, len / 2), fo: Math.min(Math.max(it.fadeOut, this.xfade), len / 2) };
  }

  bufferVoice(it, { buf, base, rest }, when, offset, fadeIn, pos, gen) {
    const c = this.ctx;
    const from = Math.max(0, it.start + offset - base);
    // With a fast start (`rest`), `buf` holds only the first seconds; the voice is planned for the whole part.
    const len = Math.max(0.05, rest ? it.end - it.start - offset : Math.min(it.end - it.start - offset, buf.duration - from));
    let src = c.createBufferSource(), sg = c.createGain();
    const g = c.createGain(), ng = c.createGain();
    src.buffer = buf;
    src.connect(sg).connect(g).connect(ng).connect(this.master);
    // Loudness: measured on the audio this part plays. With a fast start only the first seconds are
    // here, so the gain is re-measured (and eased) once the rest arrives.
    const setNorm = (b, b0, ramp) => {
      const target = this.normalize ? this.normGain(it, b, b0) : 1;
      ng.gain.cancelScheduledValues(c.currentTime);
      if (ramp) { ng.gain.setValueAtTime(ng.gain.value, c.currentTime); ng.gain.linearRampToValueAtTime(target, c.currentTime + ramp); }
      else ng.gain.setValueAtTime(target, 0);
    };
    setNorm(buf, base, 0);
    const { fi, fo } = this.envelope(it, len, fadeIn);
    g.gain.setValueAtTime(fi > 0 ? 0 : 1, when);
    if (fi > 0) g.gain.linearRampToValueAtTime(1, when + fi);
    g.gain.setValueAtTime(1, when + len - fo);
    g.gain.linearRampToValueAtTime(0, when + len);
    const headLen = rest ? Math.max(0.05, Math.min(len, buf.duration - from)) : len;
    src.start(when, from, headLen);
    const v = {
      kind: 'buffer', when, len, offset, it, pos, gen, renorm: () => setNorm(src.buffer, curBase(), 0.5),
      elapsed: () => Math.min(len, Math.max(0, c.currentTime - when)),
      kill: f => {
        v.killed = true;
        const t = c.currentTime;
        try {
          g.gain.cancelScheduledValues(t);
          g.gain.setValueAtTime(g.gain.value, t);
          g.gain.linearRampToValueAtTime(0, t + f);
          src.stop(t + f + 0.02);
        } catch { /* already stopped */ }
      },
    };
    // Fast start: join each later, longer piece of audio as it arrives, one second before the
    // current piece runs out, with a 40 ms blend to hide the seam. If a piece is late, the voice
    // waits for it (shown as loading) and carries on from the same spot instead of ending.
    const songAt = it.start + offset;
    let curSg = sg, curEnd = base + buf.duration; // song time where the playing piece ends
    let pending = !!rest, stalled = false;
    let base2 = base; const curBase = () => base2;
    const onEnd = () => {
      if (pending && !v.killed && gen === this.gen) { stalled = true; this.loading = true; this.emit(); }
      else this.ended(v);
    };
    src.onended = onEnd;
    const join = piece => {
      pending = !!piece.rest;
      if (v.killed || gen !== this.gen) return;
      let at = Math.max(c.currentTime + 0.05, when + (curEnd - songAt) - 1);
      if (stalled) { // the timeline slipped: everything after this point moves later
        at = c.currentTime + 0.05;
        when = v.when = at - (curEnd - songAt);
        const t = c.currentTime, fo = this.envelope(it, len, 0).fo;
        g.gain.cancelScheduledValues(t);
        g.gain.setValueAtTime(1, t);
        g.gain.setValueAtTime(1, when + len - fo);
        g.gain.linearRampToValueAtTime(0, when + len);
      }
      const end = when + len, from2 = songAt + (at - when) - piece.base;
      if (at < end - 0.1 && from2 >= 0 && from2 < piece.buf.duration) {
        const s2 = c.createBufferSource(), g2 = c.createGain();
        s2.buffer = piece.buf;
        s2.connect(g2).connect(g);
        g2.gain.setValueAtTime(0, at); g2.gain.linearRampToValueAtTime(1, at + 0.04);
        if (!stalled) { curSg.gain.setValueAtTime(1, at); curSg.gain.linearRampToValueAtTime(0, at + 0.04); }
        src.onended = null;
        try { src.stop(at + 0.06); } catch { /* already stopped */ }
        s2.start(at, from2, Math.min(end - at, piece.buf.duration - from2));
        s2.onended = onEnd;
        src = s2; curSg = g2; curEnd = piece.base + piece.buf.duration; base2 = piece.base;
        if (!this.loudness.has(this.loudKey(it))) setNorm(piece.buf, piece.base, 2);
      } else if (stalled) { stalled = false; this.loading = false; return this.ended(v); }
      if (stalled) { stalled = false; this.loading = false; this.emit(); this.replan(); }
      if (piece.rest) piece.rest.then(join).catch(fail);
    };
    const fail = () => { pending = false; if (stalled) { stalled = false; this.loading = false; this.ended(v); } };
    if (rest) rest.then(join).catch(fail);
    return v;
  }

  ytVoice(it, when, offset, fadeIn, pos, gen) {
    const p = this.youtube.acquire();
    if (!p) { this.fail('YouTube player is not available'); return null; }
    const song = this.getSong(it.songId);
    // A pasted link has no length until the player loads it; treat the end as open until then.
    let end = it.end > 0 ? it.end : 1e6;
    const startT = it.start + offset;
    let len = Math.max(0.05, end - startT);
    const { fi, fo } = this.envelope(it, len, fadeIn);
    let started = false, done = false, startedAt = 0, killAt = 0, killFrom = 1, killLen = 0;
    p.setVolume(0);
    // Only cue ahead when the part starts later; cueing right before playing makes YouTube ignore the play.
    p.load(song.videoId, startT, when - this.ctx.currentTime > 1);
    const v = {
      kind: 'youtube', when, len, offset, it, pos, gen, player: p,
      elapsed: () => started ? Math.min(len, Math.max(0, p.time() - startT)) : 0,
      kill: f => {
        if (v.killed) return;
        v.killed = true;
        clearTimeout(v.timer);
        if (!started || f <= 0) return finish(false);
        killAt = performance.now(); killLen = f * 1000; killFrom = v.gain || 0;
      },
    };
    const finish = notify => {
      if (done) return;
      done = true;
      clearInterval(v.iv); clearTimeout(v.timer);
      p.pause(); p.setVolume(0);
      this.youtube.release(p);
      if (notify) this.ended(v);
      this.emit();
    };
    v.timer = setTimeout(() => {
      if (v.killed) return;
      started = true; startedAt = performance.now();
      p.play(startT);
      this.emit();
    }, Math.max(0, (when - this.ctx.currentTime) * 1000));
    v.iv = setInterval(() => {
      if (!started) return;
      if (v.killed) {
        const k = Math.min(1, (performance.now() - killAt) / Math.max(1, killLen));
        p.setVolume(killFrom * (1 - k) * this._vol);
        if (k >= 1) finish(false);
        return;
      }
      // Paused from inside the YouTube player (a click on the video): pause Encore too, so the UI matches.
      if (p.state === 2 && v === this.cur && performance.now() - startedAt > 1500 && p.playToken == null) { this.pause(); return; }
      const d = p.duration();
      if (d && end > d) {
        end = d; len = Math.max(0.05, end - startT); v.len = len;
        if (!song.duration) { song.duration = d; if (it.end > d || !it.end) it.end = d; this.emit(); }
      }
      const t = p.time(), el = t - startT;
      let g = 1;
      if (fi > 0 && el < fi) g = Math.max(0, el / fi);
      if (fo > 0 && end - t < fo) g = Math.min(g, Math.max(0, (end - t) / fo));
      v.gain = g;
      p.setVolume(g * this._vol);
      if (!v.near && v.nearLead != null && end - t <= v.nearLead && performance.now() - startedAt > 400) { v.near = true; v.onNear?.(); }
      if (t >= end - 0.05 || p.state === 0) finish(true);
    }, 50);
    return v;
  }

  ended(v) {
    this.voices.delete(v);
    if (v.killed || v.gen !== this.gen) return;
    if (v.next) this.promote(v.next, v.gen);
    else if (this.cur === v) {
      // The next part wasn't ready in time (slow download): start it as soon as it is, rather than stopping.
      const np = this.nextPos(v.pos);
      if (np != null) return this.start(np);
      this.playing = false; this.cur = null; this.emit();
    }
  }

  promote(v, gen) {
    if (gen !== this.gen || v.promoted || v.killed) return;
    v.promoted = true;
    this.cur = v;
    this.pos = v.pos;
    this.emit();
    this.prepareNext(v, gen);
  }

  nextPos(p) {
    if (this.repeatOne) return p;
    if (p + 1 < this.queue.length) return p + 1;
    return this.repeatAll && this.queue.length ? 0 : null;
  }

  async prepareNext(v, gen) {
    const np = this.nextPos(v.pos);
    if (np == null) return;
    const it = this.queue[np];
    const plan = v.plan = (v.plan || 0) + 1; // a queue edit re-plans; an older plan finishing late is ignored
    let audio;
    try { audio = await this.prepare(it); } catch (e) { console.warn('next part failed', e); return; }
    if (gen !== this.gen || v.killed || this.cur !== v || v.plan !== plan) return;
    const xf = Math.min(this.xfade, v.len / 2, (it.end - it.start) / 2);
    const fadeIn = Math.max(it.fadeIn, xf);
    if (v.kind === 'youtube') {
      // YouTube time can drift (buffering), so start the next part from the player's own clock.
      v.nearLead = xf;
      v.onNear = () => {
        if (gen !== this.gen || v.killed) return;
        const nv = this.makeVoice(it, audio, this.ctx.currentTime + 0.02, 0, fadeIn, np, gen);
        if (nv) { v.next = nv; this.promote(nv, gen); }
      };
      return;
    }
    const at = Math.max(this.ctx.currentTime + 0.02, v.when + v.len - xf);
    const nv = this.makeVoice(it, audio, at, 0, fadeIn, np, gen);
    if (!nv) return;
    v.next = nv;
    clearTimeout(this.uiTimer);
    this.uiTimer = setTimeout(() => this.promote(nv, gen), Math.max(0, (at - this.ctx.currentTime) * 1000));
  }

  // Re-plan what comes next (after repeat, shuffle or crossfade changes).
  replan() {
    const v = this.cur;
    if (!v || !this.playing) return;
    if (v.next && !v.next.promoted) { v.next.kill(0.05); this.voices.delete(v.next); }
    v.next = null; v.near = false; v.onNear = null;
    this.prepareNext(v, this.gen);
  }

  killAll(f) { clearTimeout(this.uiTimer); for (const v of [...this.voices]) { v.kill(f); this.voices.delete(v); } this.cur = null; }

  now() {
    const v = this.cur;
    if (v && this.playing) return { it: v.it, pos: v.pos, t: v.it.start + v.offset + v.elapsed() };
    if (this.paused) { const it = this.queue[this.paused.pos]; if (it) return { it, pos: this.paused.pos, t: it.start + this.paused.offset }; }
    const it = this.queue[this.pos];
    return it ? { it, pos: this.pos, t: it.start } : null;
  }

  pause() {
    const n = this.now();
    if (!this.playing || !n) return;
    this.gen++;
    this.killAll(0.15);
    this.playing = false;
    this.loading = false;
    this.paused = { pos: n.pos, offset: n.t - n.it.start };
    this.emit();
  }
  toggle() {
    if (this.playing) return this.pause();
    if (this.paused) return this.start(this.paused.pos, this.paused.offset);
    if (this.queue.length) return this.start(this.pos, 0);
  }
  seek(t) {
    const pos = this.paused?.pos ?? this.pos, it = this.queue[pos];
    if (!it) return;
    const off = Math.min(Math.max(0, t - it.start), it.end - it.start - 0.3);
    if (this.playing) this.start(pos, off);
    else { this.paused = { pos, offset: off }; this.emit(); }
  }
  // ---- editing the queue while it plays. Positions shift, so every stored position is remapped,
  // and the already-scheduled next part is re-planned.
  remap(f) {
    this.pos = f(this.pos);
    for (const v of this.voices) v.pos = f(v.pos);
    if (this.paused) this.paused.pos = f(this.paused.pos);
    this.replan();
    this.emit();
  }
  // Insert items right after the current part (next) or at the end; starts playing if nothing is queued.
  enqueue(items, next = false) {
    if (!items.length) return;
    if (!this.queue.length || (!this.playing && !this.paused && !this.cur)) { this.queue = []; return this.setQueue(items, 0); }
    const at = next ? this.pos + 1 : this.queue.length;
    this.queue = [...this.queue.slice(0, at), ...items, ...this.queue.slice(at)];
    this.remap(p => p);
  }
  removeAt(i) {
    if (i < 0 || i >= this.queue.length) return;
    if (i === this.pos) { // removing what's playing: go on to the next part
      this.queue = this.queue.filter((_, k) => k !== i);
      if (!this.queue.length) return this.stop();
      return this.start(Math.min(i, this.queue.length - 1));
    }
    this.queue = this.queue.filter((_, k) => k !== i);
    this.remap(p => (p > i ? p - 1 : p));
  }
  move(from, to) {
    if (from === to || from < 0 || to < 0 || from >= this.queue.length || to >= this.queue.length) return;
    const q = [...this.queue], [x] = q.splice(from, 1);
    q.splice(to, 0, x);
    this.queue = q;
    this.remap(p => p === from ? to : from < p && p <= to ? p - 1 : to <= p && p < from ? p + 1 : p);
  }
  // Drop everything after the current part.
  clearUpcoming() {
    if (!this.queue.length) return;
    this.queue = this.queue.slice(0, this.pos + 1);
    this.remap(p => p);
  }

  next() { if (this.queue.length) this.start((this.pos + 1) % this.queue.length); }
  prev() {
    const n = this.now();
    if (n && n.t - n.it.start > 3) return this.start(n.pos, 0);
    if (this.queue.length) this.start((this.pos - 1 + this.queue.length) % this.queue.length);
  }
  stop() { this.gen++; this.killAll(0.1); this.playing = false; this.loading = false; this.paused = null; this.emit(); }

  // ---- studio preview for decoded sources (YouTube previews use the studio's own player) ----
  async previewPlay(song, from, to, onEnd) {
    this.stopPreview();
    if (this.playing) this.pause();
    const token = this.pvToken = {};
    const { buf, base } = await this.loadAudio(this.ctx, song, from, to);
    if (this.pvToken !== token) return;
    await this.ctx.resume();
    const c = this.ctx, src = c.createBufferSource();
    src.buffer = buf;
    src.connect(this.master);
    const when = c.currentTime + 0.02;
    src.start(when, Math.max(0, from - base), Math.max(0.05, to - from));
    const p = { src, when, from };
    this.pv = p;
    src.onended = () => { if (this.pv === p) { this.pv = null; onEnd?.(); } };
  }
  stopPreview() { this.pvToken = null; if (this.pv) { const p = this.pv; this.pv = null; try { p.src.stop(); } catch {} } }
  previewTime() { return this.pv ? this.pv.from + Math.max(0, this.ctx.currentTime - this.pv.when) : null; }
}
