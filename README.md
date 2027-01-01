# Readwith

**A reading coach that never sighs.**

A patient voice reading coach for adults who never learned to read. Read a sentence aloud; it hears you, helps gently, and never grades you.

Built for the **Build the future with the Gemini API: New Year Virtual Hackathon** (Google DeepMind × Cerebral Valley, January 2027).

**Live:** https://readwith.198km.workers.dev (Cloudflare Worker, free plan) · **v0.4.0** · **187 unit tests** · **MIT**

> **Why.** About 750 million adults (UNESCO) lack basic literacy. Adults cannot go back to school, and most apps feel like a place where you are *tested* — so people stay away. Readwith is a quiet, three-minute daily practice that fits in one hand, hides in one tap, and never makes anyone feel small.

---

## Demo video

**▶ Watch on YouTube (unlisted): https://youtu.be/-bUAr7BKD6M**

A **103-second English walkthrough** (1920 × 1080, spoken narration with burned-in English captions) is linked on the hackathon submission form and hosted on YouTube as an unlisted video (the link above is the only way in — it does not appear in search, on the channel, or in recommendations). It reaches the live app at **0:11** and covers, in order: the reading loop (listen → read aloud → Gemini coach), **Hide**, **Snap a sign / label**, privacy, and the architecture behind the free-tier fallback chain. An `.srt` caption file is included in the submission package.

## For judges — a 60-second tour

1. Open <https://readwith.198km.workers.dev> in a normal or incognito window — no login, no paywall, nothing to install.
2. On Home, tap **Start reading** (or **Level & topic** to choose Level 1–5 and a topic). The paragraph is read aloud by your browser — **Listen** or **Slower** any time.
3. Press the microphone (allow it once) and read the sentence aloud — up to 40 s, auto-stop. No microphone? Tap **Type the words** and type what you read.
4. The coach card comes back from Gemini in a second or two: what it heard, how many words you read (re-counted on the server), one word to practise, one gentle tip.
5. Tap **Hide** (top right) — the screen becomes a plain Notes page at once, and the microphone, any in-flight request and the speech stop. Tap again to come back.
6. From Home tap **Snap a sign / label**, pick any photo of a sign, label or letter (JPEG / PNG / WebP) — one plain sentence and up to six words come back. Tap a word to hear it at 0.6×; **Save to My words** adds it in one tap.
7. Free-tier limits are real and deliberate: 30 requests/hour per IP, 380 Gemini calls/day in total. When the budget is spent the app says so honestly (“The coach needs a short rest and will be back soon”) instead of inventing an answer.

---

## What is shipped (v0.4.0)

| Area | What it is | State |
| --- | --- | --- |
| **Reading loop** (D1 · D2) | Vite + TypeScript SPA shell, Worker API (`POST /api/coach`) on the official `@google/genai` SDK, fallback chain, rate limit, budget, deterministic word recount, real microphone loop (MediaRecorder + Web Audio → 16 kHz mono WAV), live waveform + timer, three gentle failure screens (silence · too short · noisy) in EN · ES · KO, Hide/Esc ends the microphone at once | **Done · live** |
| **Session UX, 100-paragraph bank, My words** (D3 · D4) | Level & topic selection with live counts, previous/next with position, gentle *three minutes done* card with a verified streak, My words with language filter, slow 0.6× TTS per word, practise-done and remove — all local; **100 adult paragraphs** (EN 50 · KO 30 · ES 20 across 5 everyday topics and 5 levels), strict content validator, accessibility pass at 390 px / 1280 px | **Done · live** |
| **Multimodal: *Snap a sign / label*** (D6) | One photo → one plain summary + up to 6 everyday words (`word · meaning_simple · example_short`) through `POST /api/snap` on Gemini vision; browser canvas resize to ≤ 1024 px / JPEG 0.78 before sending; tap a word for 0.6× TTS, one-tap **Save to My words**; Hide/Esc aborts the request and discards the preview at once; photo never cached, stored or logged; EN · ES · KO | **Done · live** |
| **Reliability & privacy** | Schema-forced JSON + one repair call, four-model fallback chain, 30 sessions/hour/IP, shared 380 calls/day budget, 24 h answer cache (typed only — audio and photos are never cached), honest 429/503/offline screens, CSP + `Permissions-Policy`, secret scan in CI, privacy page, one-button “delete everything on this device” | **Done · live** |
| **Checks** | `npm run check`: `tsc --noEmit` · `validate:content` (100 paragraphs) · **187 unit tests** · `scan:secrets` (0 findings) · `vite build`; Playwright E2E on the live Worker; GitHub Actions CI on every commit | **Green** |

### What works right now

- **Home**: one big button, language chips (English · Español · 한국어), a **Level & topic** button showing the current choice, My words, Privacy.
- **Hide**: one press (or `Esc`) swaps the whole screen for a neutral *Notes* page and stops speech immediately. Press again to come back.
- **Level pick**: three lines, no test, no wrong answer.
- **Level & topic (D3)**: pick Level 1–5 and one of five everyday topics (*Work · Home · Money · Neighbors · Everyday*, or *All topics*). Each topic chip shows how many paragraphs it has at the chosen level for the current language; topics with none are disabled, and the pool falls back to the whole level rather than showing nothing. The choice is saved locally.
- **Session (D3)**: the day's sentence is read aloud by browser text-to-speech (normal / slower), then the learner reads it back — aloud with the microphone, or by typing the words. The header shows a **Level · topic tag** (tap it to change level or topic), and **Previous / Next** move through the current pool with a position label (`3 of 10`).
- **Three minutes done (D3)**: finishing a session shows a gentle celebration card — streak, days read, My words count, the words newly added today (tap to hear again) — plus *Read one more*. Streak is counted across month/year/leap-day boundaries and keeps yesterday’s streak alive while today is not done yet; duplicates, junk and future dates are ignored (`tests/storage.test.ts`).
- **My words (D4)**: language filter chips with counts (*All · English · Español · 한국어*), tap a word to hear it slowly (browser TTS, rate 0.6), **Practise done** to toggle a word as practised (counted, kept on the word), and **Remove** to delete one word. Everything stays in `localStorage` — the My words screen makes **zero network requests**.
- **Content bank (D4)**: **100 adult paragraphs** — English 50 (10 per level), Korean 30 (6 per level), Spanish 20 (4 per level) — each level × topic covering real adult life: work shifts, rent and bills, receipts, the pharmacy, bus timetables, landlord letters, neighbours and parcels. No childlike tone, no shaming language, no medical/legal/financial advice.
- **Read aloud (D2)**: a large microphone button records with `MediaRecorder` while a Web Audio `AnalyserNode` drives a live waveform and timer (`0:00 / 0:40`). On stop, the clip is decoded (Web Audio), mixed to mono, resampled to 16 kHz, trimmed to the lower of 40 seconds and 1.5 MB, checked locally, and encoded as **16-bit PCM WAV** → `audio: { mimeType: "audio/wav", dataBase64 }` → `POST /api/coach` → coach card. Slow recordings are **auto-stopped at 40 s**.
- **Gentle retries instead of errors**: a finished clip that is clearly unusable is never sent — it gets a warm, shame-free card with **Try again** and **Type instead**: *silent* (no voice reached the mic), *too short* (under 1 second or server `audio_too_short`), *noisy / unclear* (steady loud background, heavy clipping, or the model heard no words). Permission denied, missing microphone, unsupported browser and decode problems also have their own kind messages. All copy passes the shaming-language filter in EN · ES · KO.
- **Hide / Esc ends the microphone at once**: a live recording, a pending permission prompt, or a clip being decoded is cancelled — `stream.getTracks().forEach(t => t.stop())` runs and nothing is sent after hiding. Leaving the page (`pagehide` / `beforeunload`) does the same.
- **Snap a sign / label (D6)**: from home, one tap opens the camera (or a photo picker). The browser redraws the photo on a canvas at most 1024 px on its longest edge and encodes it as JPEG 0.78, sends it to `POST /api/snap`, and the worker asks Gemini vision for a schema-forced JSON answer: **one plain sentence** about what the sign/label/letter says, **up to 6 everyday words** copied from the photo (each with a simple meaning and a short example), and a safety line (*not medical, legal or money advice*). Each word is a chip: tap it to hear it slowly (TTS rate **0.6**), and **Save to My words** adds it to the word list in one tap. If the photo has no readable text, a gentle *No words found* card invites a closer photo. **Hide/Esc cancels the request mid-flight, revokes the preview image and clears the screen**; the photo is never cached in KV, never written to `localStorage` and never logged — only counts and timings are logged.
- **Coach**: `POST /api/coach` sends the sentence + the recording (or the typed reading) to Gemini (`gemini-3.5-flash-lite` through the official SDK), and returns a schema-forced JSON answer: warm praise, one tip, the words to practise. The **word count and the words to practise are recomputed on the server** — the model is never trusted to score.
- **My words** and **progress** live in `localStorage` only. No account, no name, no email.

> Typing and Listen remain first-class fallbacks: a learner without a microphone, or who would rather not use one, can still finish a full session.

---

## Architecture

```
Browser · Cloudflare Worker static assets (Vite + TypeScript, no framework)
  ├─ src/app.ts        screens: home · level · setup (level & topic) · session · coach · done · words · privacy · snap · hidden
  ├─ src/snap.ts       canvas resize (≤1024 px, JPEG 0.78) + base64 for one photo; nothing kept after the answer
  ├─ src/audio/        recorder.ts (MediaRecorder + AnalyserNode) · wav.ts (mono, 16 kHz, 16-bit WAV, limits) · analysis.ts (silent / too short / noisy)
  ├─ src/tts.ts        speechSynthesis (reads the sentence aloud; nothing leaves the device)
  ├─ src/storage.ts    localStorage only: language, level, topic, words (practised, removed), days read, streak
  ├─ src/api.ts        POST /api/coach · POST /api/snap
  └─ src/i18n.ts       EN · ES · KO copy
          │
          ▼  POST /api/coach  { targetId | targetText, transcript? | audio?, lang, level?, recentWords? }
          ▼  POST /api/snap   { image: { mimeType, dataBase64 }, lang }
Cloudflare Worker (worker/)
  ├─ worker/coach.ts     validation → per-IP rate limit → cache → model chain → deterministic post-processing
  ├─ worker/snap.ts      photo validation (mime + magic bytes + size) → shared rate limit → shared budget → model chain → word/disclaimer clean-up
  ├─ worker/gemini.ts    official @google/genai SDK (responseSchema forced JSON)
  ├─ worker/evaluate.ts  prompt, JSON validation, one repair call, recount + shaming filter
  ├─ worker/models.ts    fallback chain (see below)
  ├─ worker/limits.ts    KV counters: 30 sessions/hour/IP · 380 model calls/day · 24 h answer cache
  └─ worker/catalog.ts   content bank lookup
          │
          ▼
Gemini API (free tier) · Cloudflare KV · static assets in the same Worker
```

**Stack:** Vite 8 · TypeScript 5.9 · Vitest 5 · Cloudflare Workers + KV + static assets · `@google/genai` 3.x. Free plan only — no card, no paid tier.

---

## Quick start

Requirements: Node.js ≥ 22.19 (for Wrangler 4), npm.

```bash
npm install

# 1) local secret for `wrangler dev` (never committed)
cp .dev.vars.example .dev.vars      # then put your free AI Studio key in GEMINI_API_KEY

# 2) terminal A — the API worker on http://127.0.0.1:8787
npm run dev:worker

# 3) terminal B — the app on http://localhost:5173 (proxies /api to 8787)
npm run dev
```

Checks:

```bash
npm run typecheck        # tsc --noEmit
npm run validate:content # paragraph bank rules
npm test                 # 187 unit tests (no network, no key)
npm run scan:secrets     # fails on API keys / tokens / private keys in the repo
npm run build            # tsc + vite build → dist/
```

Live smoke test against the real Gemini API (your key must be in `GEMINI_API_KEY`):

```bash
LIVE_GEMINI=1 npm run test:live
# with a sample recording (any mp3/wav clip) for the audio path:
LIVE_AUDIO_PATH=/path/to/sample.mp3 LIVE_GEMINI=1 npm run test:live
```

---

## API — `POST /api/coach`

Takes a reading attempt and returns a coaching card. **All Gemini calls happen on the server.** The API key is a Worker secret and never reaches the browser.

### Request

```json
{
  "targetId": "en-l1-everyday-01",
  "transcript": "The bus was late so I walked to work.",
  "lang": "en",
  "level": 1,
  "recentWords": ["again"]
}
```

| Field | Type | Notes |
| --- | --- | --- |
| `targetId` | string | Paragraph id from `content/paragraphs.json` (preferred). |
| `targetText` | string | Or an ad-hoc sentence, 3–320 chars, 1–40 words. |
| `audio` | object | `{ mimeType, dataBase64 }`. Allowed: `audio/wav`, `audio/x-wav`, `audio/wave`, `audio/mpeg`, `audio/mp3`, `audio/webm`, `audio/ogg`, `audio/mp4`, `audio/m4a`, `audio/flac`. Max 1.5 MB decoded (≈ 40 s of 16 kHz mono WAV). Send `audio` **or** `transcript`. |
| `transcript` | string | What the learner read, typed. 1–1500 chars. |
| `lang` | `en` \| `es` \| `ko` | Language of praise and tip (the learner's own language). Default `en`. |
| `level` | 1–5 | Optional; passed to the prompt. |
| `recentWords` | string[] | Up to 10 words the learner has been practising. |

### Response `200`

```json
{
  "heard_text": "The bus was late so I walked to work.",
  "words_total": 10,
  "words_read_correctly": 9,
  "words_to_practice": ["again"],
  "praise": "You read most of that sentence clearly and kept a great pace.",
  "one_tip": "Try to look out for the word again when you see it.",
  "fluency": "steady",
  "meta": { "model": "gemini-3.5-flash-lite", "cached": false, "latency_ms": 1601, "fallbacks": 0 }
}
```

### Errors

Every error is `{ "error": { "code", "message", "retry_after_seconds?" } }`.

| HTTP | `code` | When |
| --- | --- | --- |
| 400 | `bad_request` / `invalid_json` | Missing or malformed input |
| 400 | `audio_too_short` | Recording is too short to hear |
| 413 | `payload_too_large` | Body > 2.4 MB or audio > 1.5 MB |
| 415 | `unsupported_audio` | Audio MIME type not in the allow-list |
| 429 | `rate_limited` | More than 30 sessions/hour from one IP (`Retry-After` set) |
| 503 | `coach_resting` | Daily budget spent or every model is busy/unavailable |
| 503 | `coach_unconfigured` | `GEMINI_API_KEY` is not set on the server |

Other routes: `GET /api/health` → `{ ok, service, version, kv, coach_configured, snap_configured }`.

---

## API — `POST /api/snap` (D6 · photo → words)

One photo in, a plain summary and up to six everyday words out. **All Gemini calls happen on the server.** The photo is sent inline to the model once and is never stored.

### Request

```json
{
  "image": { "mimeType": "image/jpeg", "dataBase64": "/9j/4AAQ…" },
  "lang": "en"
}
```

| Field | Type | Notes |
| --- | --- | --- |
| `image.mimeType` | string | `image/jpeg` · `image/png` · `image/webp`. The first bytes must really match the type (magic-byte check). |
| `image.dataBase64` | string | Base64 (a `data:…;base64,` prefix is stripped). Decoded size 200 B – 1.5 MB. The app resizes to ≤ 1024 px / JPEG 0.78 first, so a typical photo is 100–400 KB. |
| `lang` | `en` \| `es` \| `ko` | Language of the summary, meanings and examples. Default `en`. |

### Response `200`

```json
{
  "summary": "A housing office letter asks for two missing papers by January 15.",
  "words": [
    { "word": "renewal", "meaning_simple": "Starting something again for a new period.", "example_short": "My bus pass renewal is ready." }
  ],
  "found": true,
  "disclaimer": "This is reading help, not medical, legal or money advice.",
  "meta": { "model": "gemini-3.5-flash-lite", "latency_ms": 1840, "fallbacks": 0 }
}
```

- `words` holds at most **6** entries, de-duplicated; `found: false` with `words: []` means the photo had no readable text.
- The server trims and re-checks every field: shaming language (EN/ES/KO) drops a word, long text is cut, and a `disclaimer` that does not carry the *advice* meaning in the right language is replaced by the server’s own line — the answer always says this is **not medical, legal or money advice**.
- If the model’s JSON is unusable, one repair call runs on the same model, then the next model in the chain is tried. Every model call (including a repair) counts against the same daily `budget:` key as the coach; the per-IP hourly limit is shared too.

### Errors

| HTTP | `code` | When |
| --- | --- | --- |
| 400 | `bad_request` / `invalid_json` | Missing image, bad base64, photo under 200 bytes |
| 413 | `payload_too_large` | Body > 2.4 MB or photo > 1.5 MB |
| 415 | `unsupported_image` | MIME type not allowed, or the bytes are not a JPEG/PNG/WebP |
| 429 | `rate_limited` | More than 30 requests/hour from one IP (`Retry-After` set) |
| 503 | `snap_resting` | Daily budget spent or every model is busy/unavailable |
| 503 | `snap_unconfigured` | `GEMINI_API_KEY` is not set on the server |

### Privacy of a photo

- **No cache:** unlike typed coaching answers, a photo answer is never written to KV (there is no `cache:` key for snap at all — a second photo always makes a fresh call).
- **Not in logs:** the snap log line carries `outcome · model · latency_ms · image_bytes · image_mime · lang · found · words_count · summary_chars` only — never the photo, the summary, the words or the key.
- **Not on the device:** the preview is an in-memory `blob:` object URL of the resized JPEG, revoked on Hide/Esc, on leaving the screen, on error and on *Snap another*. Nothing about the photo goes into `localStorage`.
- Saving a word keeps only the word text in `My words` (the same as any other word).

---

## Design decisions worth knowing

### The model listens; the code counts

The response schema the model must follow is:

```json
{ "heard_text": "…", "words_to_practice": ["…"], "praise": "…", "one_tip": "…", "fluency": "slow and careful | steady | fluent" }
```

There is **no count field**. After the reply arrives, the server:

1. aligns the target sentence and `heard_text` with a longest-common-subsequence match (`shared/alignment.ts`) → `words_read_correctly`, `missed_words`;
2. keeps only practice words that really exist in the target sentence, de-duplicated, in sentence order, capped at 8;
3. replaces any shaming language in praise/tip (EN/ES/KO patterns such as "wrong", "failed", "틀렸", "mal") with gentle deterministic text;
4. falls back to a deterministic fluency label if the model's value is invalid.

If the model's JSON is unusable, the server tries **one repair call** on the same model, then moves to the next model. If every model fails, it returns `503 coach_resting` — it never invents a praise.

### Free-tier protection

Measured free-tier limits (AI Studio, 2027-01-01): `gemini-3.5-flash-lite` and `gemini-3.1-flash-lite` each 500 requests/day; `gemini-3.6-flash` and `gemini-4-hydrogen` 20/day.

- **Model chain**: `gemini-3.5-flash-lite` → `gemini-3.1-flash-lite` → `gemini-3.6-flash` → `gemini-4-hydrogen` (`thinkingBudget: 0`).
- **Fallback triggers**: 404 / 408 / 429 / 5xx and timeouts move to the next model. 401/403 (bad key) and 400 stop immediately.
- **Rate limit**: 30 sessions per hour per IP (`cf-connecting-ip`), KV counter with TTL.
- **Daily budget**: 380 model calls per UTC day across all users; each model call (including a repair) counts one. When it is spent the API answers honestly with 503.
- **Cache**: typed-practice answers are cached 24 h in KV keyed by SHA-256 of the canonical request, so a repeat is instant and costs no quota. **Audio answers are never cached** — nothing derived from a learner's voice is kept.
- **SDK retries disabled** (`attempts: 1`) so our own fallback chain is the only retry path, with a 25 s timeout per model call.
- **Logs**: metadata only — outcome, mode, model, latency, word counts, request bytes. Never the key, the audio, the transcript or the target text.

### Privacy

- No account, no name, no email, no analytics.
- What the learner types and their progress are stored in `localStorage` on their device only, and can be deleted with one button.
- Recordings are not stored. Audio answers are not cached. **Photos are not stored, not cached and not logged** — only counts and timings.
- `Hide` (or `Esc`) swaps the screen for a neutral *Notes* page, stops speech, **stops any microphone recording and releases the audio tracks immediately**, aborts any in-flight request (coach or photo), revokes the photo preview, and keeps the neutral page across a reload until the learner returns.
- The `Content-Security-Policy` in `public/_headers` allows only same-origin scripts and styles; `Permissions-Policy` is `microphone=(self)`, so the microphone is only available to this origin and never embedded frames.

### The microphone pipeline (D2)

```
getUserMedia({ audio: { channelCount: 1 } })
  → MediaRecorder (webm/opus · mp4/aac · ogg/opus, whichever the browser supports)
     + AudioContext AnalyserNode → live waveform + timer (0:00 / 0:40), auto-stop at 40 s
  → on stop: OfflineAudioContext(1, 1, 16000).decodeAudioData(blob)
  → mixToMono → resampleTo16k → limitSamples (min(40 s, 1.5 MB − 44 B)) → analyzeAudio
  → encodeWav (16 kHz · mono · 16-bit PCM, 44-byte header) → base64
  → POST /api/coach { targetId, audio: { mimeType: "audio/wav", dataBase64 }, lang, level?, recentWords? }
```

- A 40-second clip is 640,000 samples = **1,280,044 bytes** (under the 1.5 MB ceiling and under the Worker's 2.4 MB body cap once base64-encoded).
- Local pre-checks (`classifyAttempt`) are deliberately forgiving and only stop clips that clearly cannot be read: under 1.0 s → *too short*; near-zero peak / almost no active frames → *silent*; heavy clipping or steady loud noise with no rise and fall (noise floor ≥ 0.03, p90/p10 < 1.8, ≥ 90 % active frames) → *unclear*. Anything that might be a voice is sent to Gemini; a 200 reply with an empty `heard_text` is shown as the *unclear* retry card, not as an empty coach card.
- Server error mapping: `audio_too_short` → *too short*; `unsupported_audio` / `payload_too_large` → *recording didn’t come through* (with the same retry / type fallback); `rate_limited` / `coach_resting` / `offline` keep their existing honest messages.
- `tests/wav.test.ts`, `tests/analysis.test.ts` and `tests/i18n.test.ts` cover the header, rounding, resampling, 40 s / 1.5 MB limits, base64, the three verdicts and that no failure copy contains shaming language in any of the three languages.

---

## Content bank

`content/paragraphs.json` holds the full D4 bank — **100 adult paragraphs**:

| Language | Total | Per level | Topics |
| --- | --- | --- | --- |
| English (`en`) | 50 | 10 × 5 levels | work · home · money · neighbors · everyday (2 each per level) |
| Korean (`ko`) | 30 | 6 × 5 levels | all five topics at every level |
| Spanish (`es`) | 20 | 4 × 5 levels | all five topics covered (some topics start at another level) |

Each entry:

```json
{ "id": "en-l1-everyday-01", "lang": "en", "level": 1, "topic": "everyday", "text": "The bus was late again, so I walked to work." }
```

Rules enforced by `npm run validate:content` and `tests/content.test.ts`:

- id pattern `{lang}-l{level}-{topic}-{NN}`, unique; `lang` ∈ `en, es, ko`; `level` ∈ 1–5; `topic` ∈ `work, home, money, neighbors, everyday`; id parts match the fields.
- word limits: L1 ≤ 10, L2 ≤ 13, L3 ≤ 17, L4 ≤ 22, L5 ≤ 28; single-spaced; ends with `.`, `!` or `?`; English and Spanish get gradually longer with each level.
- bank shape: exactly 100 paragraphs with the counts above, every language covering all five topics.
- written for adults: a childlike-tone guard and the same shaming-language filter the coach uses both fail the build; Korean paragraphs must contain Hangul and other languages must not; no duplicate texts.
- the 16 D1 seed paragraphs are kept as they were; the other 84 were written for D4 against the same adult-topic brief (work, home, money, neighbours, everyday errands).

---

## Deploy (Cloudflare, free plan)

```bash
wrangler kv namespace create READWITH_KV     # paste the id into wrangler.toml
wrangler secret put GEMINI_API_KEY           # paste the AI Studio key at the prompt (never in files)
npm run build && wrangler deploy             # Worker + static assets → https://readwith.<subdomain>.workers.dev
```

`wrangler.toml` binds `ASSETS` (the Vite build) and `READWITH_KV` to one Worker, so there is a single deploy and one free workers.dev URL. Optional vars: `DAILY_BUDGET`, `RATE_LIMIT_PER_HOUR`, `MODEL_CHAIN` (comma-separated, for tests/incidents).

---

## Repository map

```
content/paragraphs.json     100-paragraph adult bank (EN 50 · KO 30 · ES 20)
shared/                     types + deterministic alignment (used by app, worker, tests)
worker/                     Cloudflare Worker: index.ts · coach.ts · snap.ts · gemini.ts · evaluate.ts · models.ts · limits.ts · catalog.ts
src/                        Vite SPA: app.ts · i18n.ts · tts.ts · storage.ts · api.ts · content.ts · snap.ts · styles.css · audio/{recorder,wav,analysis}.ts
public/                     favicon.svg · _headers (CSP + security headers)
scripts/                    validate-content.mjs (100-bank shape, word limits, tone guards) · scan-secrets.mjs
tests/                      alignment · evaluate · coach · index · snap · snap-client · content · storage · wav · analysis · i18n · smoke.live
.github/workflows/ci.yml    typecheck → content → tests (187) → secret scan → build
```

## License

MIT © 2027 Namjin Kim. See [LICENSE](LICENSE).

Readwith does not give medical, legal or financial advice, and it is not a test: it is practice.
