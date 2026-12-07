# Shared Minds

Weekly assignments for ITP's Shared Minds class. Cathy Doss.

**Live site: [shared-minds-two.vercel.app](https://shared-minds-two.vercel.app/)**, the class
page with every week. The page itself is [`index.html`](index.html); to run it locally, serve the
folder with `python3 -m http.server`.

---

## Week 1 — Thought Forest

Type a thought and it takes root. Each one becomes a small procedural tree that grows into
a swaying forest, so a stream of consciousness ends up as something you can stand in and
look at. An **Overwhelm** slider drives how hard the whole forest moves.

**[Open the forest](https://cvd9683-gif.github.io/shared-minds-thought-forest/)**
· [Source](https://github.com/cvd9683-gif/shared-minds-thought-forest)

---

## Week 2 — Learning the Steps, Feeling the Dance

Take turns with a dancer. You teach it a phrase of four to eight moves using the arrow keys
and the space bar, in whatever rhythm you like; it answers with a phrase of its own. A
language model makes that answer from nothing but your move names and the millisecond gaps
between them — it never sees the figure, or you — and both phrases are drawn at the same
scale so one can be read against the other.

**[Teach the dancer](https://shared-minds-learning-the-steps.vercel.app/)**
· [Source](https://github.com/cvd9683-gif/shared-minds-learning-the-steps)

The dancer really answers — a language model reads your rhythm and dances back. A few turns
each, since it runs on a class budget.

---

## Week 3 — Do You See What I Mean?

Pictionary, except you paint with your face. You get a simple prompt and 90 seconds; your
webcam watches your head and face, and those movements steer the brush. Afterwards your face
and your painting replay side by side, in sync — the machine measured every expression, but
did it ever understand what you were trying to draw?

**[Paint with your face](https://cvd9683-gif.github.io/do-you-see-what-i-mean/)**
· [Source](https://github.com/cvd9683-gif/do-you-see-what-i-mean)

---

## Week 4 — Music Map

A song has a history before it becomes part of yours. Move through tracks by the date they
were saved, then open one into a map of the recordings, samples, interpolations and people
connected to it. Each route is recorded as a journey — JSON saved under your name to
localStorage, or Firebase once configured — so you can return to the original track, listen
again, and note what you hear now. Connects to Spotify for your saved tracks and search.

**[Open the map](https://shared-minds-two.vercel.app/week-4-music-map/site/)**
· [Source and setup](week-4-music-map/)

---

## Week 5 — My Dancing Trees

A habit tracker where every habit you keep grows a singing plant on your own island. The
plants stand together like a choir, each kind singing one part, and friends sail between
islands to leave each other plants. Finish a habit for a week and you grow something rarer.

**[Grow your island](https://shared-minds-two.vercel.app/week-5-my-dancing-trees/)**
· [Source and write-up](week-5-my-dancing-trees/)

---

## Week 6 — Every Image

A screen of TV static where every dot is a whole picture, squeezed down to its average colour. The
cursor is a lens: under it the dots swell into AI-generated pictures from DiffusionDB. Open one to
see its number among all 10<sup>7,398</sup> possible pictures, and the prompt and seed that found it.

**[Look closer](https://shared-minds-two.vercel.app/week-6-every-image/)**
· [Source and write-up](week-6-every-image/)
· Earlier sketch: [Eyes Closed](https://shared-minds-two.vercel.app/week-6-eyes-closed/)

---

## Final Project — Temp Check

Drop a hot take anonymously and watch where it lands on a living thermal map: cold where
everyone agrees, hot where an opinion is rare. Next.js app in
[`final-temp-check/`](final-temp-check/); see its README and `AGENTS.md` to run and build it.
Needs `OPENAI_API_KEY` and `FIREBASE_DATABASE_URL` in `.env.local` for the full version (it runs
in a fallback mode without them).
