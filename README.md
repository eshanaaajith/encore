# Encore

**A music player built around the parts of songs you love.** Clip the chorus, the drop or the guitar solo, then play mixes made only of those parts, crossfaded like a DJ set. Encore also does what you expect from a streaming app: library, queue, radio, recommendations, lyrics and stats.

Plain HTML, CSS and JavaScript (ES modules). No framework, no build step, no npm packages.

## Features

**Parts and mixes**
- **Parts Studio**: a waveform editor to pick a part by dragging, with keyboard nudging, fades, loop preview and a "find the best part" button.
- **Pick by lyrics**: click the first and last lyric line, and the part snaps to exactly those lines.
- **Part mixes**: playlists made of parts, with drag-to-reorder, sample-accurate crossfades scheduled on the Web Audio clock, and volume normalisation.

**Three sources in one queue**
- **Your own files**: decoded locally, with ID3 tags, cover art and album pages.
- **Audius**: an open music API with free, full tracks. Playback starts in about a second by fetching only the needed byte ranges in growing pieces.
- **YouTube links**: played through the official IFrame player, as YouTube's terms require.

**Listening**
- Queue with Play next, drag to reorder, and remembered position after closing.
- Radio from any song or artist; Autoplay of similar songs when the queue ends.
- Recommendation shelves on Home: "Because you clipped…", "Because you liked…".
- Synced lyrics (LRCLIB) with click-to-seek.
- Volume normalisation (gated loudness measurement per part), a 5-band equaliser, a limiter, a sleep timer, and keyboard shortcuts (press `?`).
- **Encore Wrapped**: listening time, top songs, artists, most-replayed parts and a 30-day chart.

**App**
- Installable PWA that works offline, with a phone layout (bottom tabs and mini player).
- Accounts by email link, library sync across devices, and share links for mixes (Supabase with row-level security).

## Run it locally

```
python serve.py
```

Then open http://localhost:5179. `serve.py` is a tiny static server that turns off caching during development.

## Backend (optional)

Without a backend, Encore runs fully on its own and stores everything in the browser (IndexedDB). To turn on accounts, sync and share links:

1. Create a free project at [supabase.com](https://supabase.com).
2. Run [`supabase/schema.sql`](supabase/schema.sql) in its SQL editor.
3. Put the project URL and the **publishable** key in [`app/js/config.js`](app/js/config.js). Never use the secret or service_role key; row-level security protects the data.
4. Under **Authentication → URL Configuration**, set the Site URL and add every address Encore runs at (for example `http://localhost:5179/**`) to the Redirect URLs.

## Deploy (Cloudflare Pages)

1. In Cloudflare, go to **Workers & Pages → Create → Pages → Connect to Git** and pick this repository.
2. Leave **Framework preset** as None and the **build command** empty. Set the **build output directory** to `app`.
3. Deploy. Every push to `main` then redeploys automatically.
4. Add the new address (for example `https://encore-xyz.pages.dev/**`) to Supabase's Redirect URLs, so sign-in links work there, including on phones.

## How it's built

| File | What it does |
|---|---|
| `app/js/engine.js` | Playback engine: buffer and YouTube voices, crossfades on the audio clock, queue editing, loudness normalisation, EQ and limiter |
| `app/js/sources.js` | Audio sources: local files, Audius (ranged MP3 slices, redirect cache, fast start, retries), YouTube |
| `app/js/main.js` | UI: routing, pages, Parts Studio, menus, radio and recommendations, stats, sync |
| `app/js/lyrics.js` | LRCLIB lookup, LRC parsing, per-song timing offset |
| `app/js/cloud.js` | Supabase Auth and REST with plain `fetch` |
| `app/js/media.js` | ID3 tags, waveform peaks, cover colours |
| `app/sw.js` | Service worker: network-first, so the app opens offline |

Audio never leaves your device. Encore doesn't download YouTube videos, and only streams Audius tracks that their artists allow.
