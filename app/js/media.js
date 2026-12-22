// Reading songs: ID3 tags + cover art, waveform peaks, cover colour, best-part guess.

export async function analyze(file, ctx) {
  const ab = await file.arrayBuffer();
  let tags = {};
  try { tags = readID3(ab); } catch { /* no or broken tags */ }
  const buf = await ctx.decodeAudioData(ab); // detaches ab, so tags are read first
  return { buf, tags, peaks: computePeaks(buf, 1200) };
}

export function computePeaks(buf, n) {
  const chans = [];
  for (let c = 0; c < Math.min(2, buf.numberOfChannels); c++) chans.push(buf.getChannelData(c));
  const len = chans[0].length, step = len / n, out = new Float32Array(n);
  let max = 0;
  for (let i = 0; i < n; i++) {
    const s0 = Math.floor(i * step), s1 = Math.min(len, Math.floor((i + 1) * step));
    const stride = Math.max(1, Math.floor((s1 - s0) / 400));
    let sum = 0, cnt = 0;
    for (const d of chans) for (let j = s0; j < s1; j += stride) { sum += d[j] * d[j]; cnt++; }
    out[i] = Math.sqrt(sum / Math.max(1, cnt));
    if (out[i] > max) max = out[i];
  }
  if (max > 0) for (let i = 0; i < n; i++) out[i] /= max;
  return out;
}

// Loudest stretch of about `len` seconds, skipping the very start: a decent guess at the chorus or drop.
export function bestPart(peaks, duration, len = Math.min(30, Math.max(8, duration / 5))) {
  const n = peaks.length, w = Math.max(1, Math.round(len / duration * n));
  if (w >= n) return { start: 0, end: duration };
  let sum = 0, best = -1, at = 0;
  for (let i = 0; i < n; i++) {
    sum += peaks[i] ** 2;
    if (i >= w) sum -= peaks[i - w] ** 2;
    const s = i - w + 1;
    if (s >= 0 && s / n > 0.12 && sum > best) { best = sum; at = s; }
  }
  const start = at / n * duration;
  return { start: +start.toFixed(1), end: +Math.min(duration, start + len).toFixed(1) };
}

export async function coverColor(blob) {
  const bmp = await createImageBitmap(blob);
  const c = new OffscreenCanvas(24, 24), g = c.getContext('2d');
  g.drawImage(bmp, 0, 0, 24, 24);
  const d = g.getImageData(0, 0, 24, 24).data, px = [];
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i], gg = d[i + 1], b = d[i + 2], mx = Math.max(r, gg, b), mn = Math.min(r, gg, b);
    px.push({ r, g: gg, b, sat: mx ? (mx - mn) / mx : 0, lum: mx });
  }
  px.sort((a, b) => (b.sat * (b.lum > 40)) - (a.sat * (a.lum > 40)));
  const top = px.slice(0, Math.max(8, px.length / 5));
  const avg = k => Math.round(top.reduce((s, p) => s + p[k], 0) / top.length);
  return `rgb(${avg('r')},${avg('g')},${avg('b')})`;
}

export function hashColor(str) {
  let h = 0;
  for (const ch of str) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return `hsl(${h % 360} 65% 55%)`;
}

// ---- minimal ID3v2.3 / v2.4 reader (title, artist, album, cover) ----
function readID3(ab) {
  const b = new Uint8Array(ab), dv = new DataView(ab);
  if (b[0] !== 0x49 || b[1] !== 0x44 || b[2] !== 0x33) return {};
  const ver = b[3];
  if (ver < 3) return {};
  const ss = o => (b[o] << 21) | (b[o + 1] << 14) | (b[o + 2] << 7) | b[o + 3];
  const end = 10 + ss(6), out = {};
  let p = 10;
  if (b[5] & 0x40) p += ver === 4 ? ss(10) : dv.getUint32(10) + 4;
  while (p + 10 < end) {
    const id = String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3]);
    if (!/^[A-Z0-9]{4}$/.test(id)) break;
    const size = ver === 4 ? ss(p + 4) : dv.getUint32(p + 4);
    const d = b.subarray(p + 10, p + 10 + size);
    p += 10 + size;
    if (id === 'TIT2') out.title = text(d);
    else if (id === 'TPE1') out.artist = text(d);
    else if (id === 'TALB') out.album = text(d);
    else if (id === 'TRCK') out.track = parseInt(text(d)) || undefined; // "3/12" -> 3
    else if (id === 'APIC' && !out.cover) {
      const enc = d[0];
      let i = 1;
      while (d[i]) i++;
      let mime = new TextDecoder('latin1').decode(d.subarray(1, i)) || 'image/jpeg';
      if (!mime.includes('/')) mime = 'image/' + mime.toLowerCase();
      i += 2; // null + picture type
      if (enc === 1 || enc === 2) { while (i < d.length - 1 && !(d[i] === 0 && d[i + 1] === 0)) i += 2; i += 2; }
      else { while (i < d.length && d[i]) i++; i++; }
      out.cover = new Blob([d.slice(i)], { type: mime });
    }
  }
  return out;
}
function text(d) {
  const enc = d[0], body = d.subarray(1);
  let s;
  if (enc === 0) s = new TextDecoder('latin1').decode(body);
  else if (enc === 1) s = new TextDecoder(body[0] === 0xfe ? 'utf-16be' : 'utf-16le').decode(body);
  else if (enc === 2) s = new TextDecoder('utf-16be').decode(body);
  else s = new TextDecoder('utf-8').decode(body);
  return s.replace(/^\ufeff/, '').replace(/\0.*$/s, '').trim() || undefined;
}
