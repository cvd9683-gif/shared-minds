# Temp Check

An anonymous thermal map of hot takes. Cool means common, hot means rare.

Next.js 16 (App Router) + a plain high-DPI canvas renderer. No accounts, names or profiles.

## Run it

```bash
npm install
npm run dev            # http://localhost:3000 (hot reload)
# or a production build:
npm run build && npm start
```

## The flow

1. **Warm up.** You see 6 seed takes in order. For each: Agree or Disagree, guess "what % of people agree?", then the real crowd split appears (`POST /api/vote` saves your vote and guess).
2. **Drop your take.** `POST /api/place` runs moderation, embeds the text, finds the k=8 nearest seeds by cosine similarity, and places the take at a similarity⁴-weighted average of their positions. It adds a tiny deterministic jitter, then pushes the take outward from the neighbours' centre by `0.24 × heat²`. Heat is `1 − mean top-k similarity`, reported as a percentile of the seeds' leave-one-out scores.
3. **Your path.** The map replays your trace. Agree pulls your marker halfway toward a take, Disagree pushes it 0.3 away, and your own take is the last stop. It's drawn as a white overlay with boxes, coordinate readouts and connecting lines. After that you can pan, zoom (wheel, pinch, or the +/−/RESET buttons) and hover or tap any cluster.

## API

| Route | |
|---|---|
| `GET /api/health` | Says whether OpenAI (moderation and embedding) and Firebase are `live` or `fallback`, plus seed info. Never shows keys. |
| `GET /api/takes` | Returns the seeds (without embeddings), user takes and the 6 warm-ups in order, with live crowd counts. |
| `POST /api/vote` | Takes `{ takeId, vote: 'agree' \| 'disagree', guess?: 0–100 }` and returns updated counts and the crowd's average guess. |
| `POST /api/place` | Takes `{ text }` (6–140 chars) and returns `{ take: { x, y, heatPercentile }, neighbors[8], mode }`. Returns 422 if moderation blocks it. |

## Live vs fallback

| Env var | Effect |
|---|---|
| `OPENAI_API_KEY` | Turns on live `omni-moderation-latest` right away. Live `text-embedding-3-small` (512d) placement starts once the seeds are re-baked with OpenAI (see below), so new takes are always compared in the same embedding space as the map. |
| `FIREBASE_DATABASE_URL` | Turns on live Firebase Realtime Database persistence over REST, under `/tempcheck/{votes,takes}`. Votes use server-side atomic increments. |
| `FIREBASE_DATABASE_SECRET` | Optional. A database secret or auth token, if your rules don't allow public writes. |

Without keys, everything still works end to end:
- A deterministic local lexical "semantic" vector (`lib/fallback-embed.mjs`) stands in for the embeddings.
- Local moderation rules block personal info, links, threats and slurs.
- Votes and takes are saved to `local-data/store.json`. On Vercel without Firebase they go to `/tmp` and are lost on a cold start.

## Re-bake the frozen map (real embeddings + UMAP)

```bash
OPENAI_API_KEY=sk-... npm run build-seeds         # embeds every line of data/seed-takes.txt, UMAP (cosine, seed 42), LOO heat
npm run build-seeds -- --fallback                  # same pipeline with local vectors
```

Edit `data/seed-takes.txt` to add takes (format `topic|crowd agree %|text`). For example, add the User Test 1 sticky notes, then re-bake. The output goes to `data/seeds.json`.

## Tests

```bash
npm test                                   # unit: kNN math, heat percentile, embeddings, moderation, path, API logic, mocked live OpenAI/Firebase
BASE_URL=http://localhost:3000 npm run test:api   # HTTP contract tests against a running server
BASE_URL=http://localhost:3000 npm run e2e        # Playwright walkthrough + screenshots (needs Chrome at /usr/bin/google-chrome or CHROME_PATH)
```

## Deploy a Vercel Preview (when ready)

```bash
vercel link                     # pick the project
vercel env add OPENAI_API_KEY preview
vercel env add FIREBASE_DATABASE_URL preview
vercel deploy                   # preview only; do NOT add --prod
```
