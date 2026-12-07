# Temp Check handoff

You're taking over Temp Check, my final project for ITP's Shared Minds class (NYU). Read `AGENTS.md` and `README.md` in this folder first, then the code, before changing anything.

## Where it lives
- Repo: github.com/cvd9683-gif/shared-minds, folder `final-temp-check/` (Next.js app, full commit history). The rest of the repo is my weekly assignments; don't touch those.
- Current version is deployed as a Vercel Preview only (team cvd9683-7828s-projects). Never deploy to Production unless I explicitly say so.

## What it is
People anonymously drop one hot take and see where it lands on a living thermal map: cold where everyone agrees, hot where the opinion is rare. Each person gets one take (localStorage limit) and can check back later on how it's doing.

## How it works now
- Next.js 16, HTML5 Canvas halftone dot-grid heat map with an ambient "living" animation and a heat-coloured cursor.
- Flow: blind warm-up (rate other takes on a temperature slider without seeing results), then write your take, predict how hot it'll be, zoom-in landing reveal, and check back via `/?take=<id>`.
- API routes: `/api/place` (moderation, text-embedding-3-small at 512 dims, kNN k=8, heat = percentile), `/api/warmup`, `/api/vote`, `/api/takes`, `/api/health`.
- Seeds: `data/seed-takes.txt` (Reddit-style controversial takes, demo filler only) and `data/user-test-takes.txt` (my 8 deciding takes). Rebake with `npm run build-seeds`.
- Without keys it runs in fallback mode (word-matching vectors, local moderation, in-memory store / `local-data/store.json`). Full mode needs `OPENAI_API_KEY` and `FIREBASE_DATABASE_URL` (optional `FIREBASE_DATABASE_SECRET`) in `.env.local`. Never commit keys.
- Test helpers: `?reset=1` clears the one-shot limit, `?blind=1` forces the blind warm-up.

## Where I am
I'm user testing the digital prototype now (no paper prototype). Don't redesign yet. After my class we'll apply all the changes together. Testing notes are in my Notion User Testing Log.

## Backlog for after testing
1. Voting has too much info on screen. Show one thing at a time.
2. "Cold = common" may not be intuitive. Test labelling the slider ends "Everyone agrees" vs "Rare hot take".
3. The map should feel more dynamic and alive.
4. Hard to tell when you're on a point. Show a visible point cloud and snap the cursor to points.
5. Anonymous cookie (e.g. `tc_anon`) plus a "My Takes" view so people can check back without logging in.
6. Rotate real user takes into the voting pool so returners see votes and where their take sits. Reddit seeds stay as demo filler only.
7. Firebase persistence for real takes and votes.

Reference I liked: Krillion's reveal. One thing on screen at a time, physical motion reveal, a named tier plus raw count plus one-liner, and a joke "Too Clever" tier that discourages try-hard takes.

## How I want you to work
- Classy, refined, non-generic design. Nothing that looks vibe coded.
- Keep it responsive on mobile and desktop.
- Small commits with clear messages; tell me what changed and how to test it.
- Ask before big structural changes.
