// One measure, one metaphor: how HOT is a take?
// The reading runs 0° (everyone already thinks it) to 100° (nobody does).
// - With enough votes it is the crowd: 100 − agree %.
// - Before that it is the map: how few takes sit near it (heat percentile). A visitor's new take
//   starts hot instead: only its author has said it.
// The two are blended while votes come in, so a take's reading never jumps.
// Shared by the server, the map renderer and the UI so every screen uses the same words.

export const VOTES_FOR_CROWD = 5;

export const TIERS = [
  {
    key: 'room', name: 'Room temp', short: 'ROOM TEMP', min: 0, max: 25,
    vote: 'Room temperature. Most people already think this.',
    own: 'Room temperature. Plenty of people think this. Quietly.'
  },
  {
    key: 'luke', name: 'Lukewarm', short: 'LUKEWARM', min: 25, max: 50,
    vote: 'Lukewarm. Not quite everyone, but close.',
    own: 'Lukewarm. You have company. Not a crowd, but company.'
  },
  {
    key: 'hot', name: 'Hot', short: 'HOT', min: 50, max: 75,
    vote: 'Hot. This one splits the room.',
    own: 'Hot. A few people are with you. Not many.'
  },
  {
    key: 'scorch', name: 'Scorching', short: 'SCORCHING', min: 75, max: 101,
    vote: 'Scorching. Almost nobody is with it.',
    own: 'Scorching. Almost nobody on the map is with you.'
  }
];

// Joke tier, own takes only, and only with 5+ votes: so far off the scale it reads as a bit. Discourages try-hard takes.
export const TOO_CLEVER = {
  key: 'clever', name: 'Off the scale', short: 'OFF THE SCALE', min: 100, max: 101,
  vote: 'Off the scale. It might be a bit.',
  own: 'All smoke, no fire. Nobody can tell if you mean it. Next time, say what you actually think.'
};
export const TOO_CLEVER_AT = 96;

export const clamp100 = (v) => Math.max(0, Math.min(100, v));

export function votesOf(t) { return (t?.agreeCount || 0) + (t?.disagreeCount || 0); }

// A brand-new take written by a visitor has one believer: its author. 1 of 1 means nobody else
// has said it yet, so it starts hot (inside the Hot band, nudged by how lonely its spot on the map
// is) and settles as real votes arrive.
export const isNewKind = (t) => t?.kind === 'user' || t?.source === 'visitor' || t?.source === 'usertest';
export const hotStart = (t) => 60 + 0.14 * clamp100(t?.heatPercentile ?? 50);

export function standOut(t) {
  if (!t) return 50;
  const map = isNewKind(t) ? hotStart(t) : clamp100(t.heatPercentile ?? 50);
  const n = votesOf(t);
  if (!n || t.agreePct == null) return map;
  const crowd = clamp100(100 - t.agreePct);
  const w = Math.min(1, n / VOTES_FOR_CROWD);
  return crowd * w + map * (1 - w);
}

// The joke tier needs real votes: a take only goes off the scale once people have weighed in,
// never from where it happens to land on the map.
export function tierFor(s, { own = false, votes = 0 } = {}) {
  if (own && s >= TOO_CLEVER_AT && votes >= VOTES_FOR_CROWD) return TOO_CLEVER;
  return TIERS.find((t) => s < t.max) || TIERS[TIERS.length - 1];
}
export const tierIndexOf = (tier) => (tier.key === 'clever' ? TIERS.length - 1 : TIERS.findIndex((t) => t.key === tier.key));

// Prediction is a single tap: runs cool (stored as 25) or runs hot (stored as 75).
// The keys stay 'blend'/'stand' so takes stored before the rename still read correctly.
export const PREDICT = { blend: 25, stand: 75 };
export const predictedSide = (p) => (p == null ? null : p >= 50 ? 'stand' : 'blend');
export function predictionLine(p, s) {
  const said = predictedSide(p);
  if (!said) return null;
  const is = s >= 50 ? 'stand' : 'blend';
  if (said === is) return said === 'stand' ? 'You called it hot. It is.' : 'You called it cool. It is.';
  return said === 'stand' ? 'You thought it would run hot. It runs cool.' : 'You thought it would run cool. It runs hot.';
}

// How many takes sit close to a point on the map (what "near yours" means on screen).
export const NEAR_RADIUS = 0.09;
export function nearbyCount(take, takes, r = NEAR_RADIUS) {
  let n = 0;
  for (const t of takes) if (t.id !== take.id && Math.hypot(t.x - take.x, t.y - take.y) < r) n++;
  return n;
}

// Prompt topics: seed topic key -> how it reads in "An opinion about ___".
export const TOPICS = {
  food: 'food', work: 'work', nyc: 'New York', tech: 'tech', money: 'money', relationships: 'dating',
  school: 'school', social: 'social life', travel: 'travel', media: 'TV and music', habits: 'daily habits',
  culture: 'culture', health: 'health', sports: 'sports'
};
export const TOPIC_KEYS = Object.keys(TOPICS);
export const PROMPT_EXAMPLES = {
  food: 'Brunch is just lunch with a cover charge.',
  work: 'Open offices are worse than working from home.',
  nyc: 'The subway is the best part of living here.',
  tech: 'Most apps would be better as a website.',
  money: 'Splitting the bill evenly is always fair.',
  relationships: 'Texting back fast is attractive.',
  school: 'Group projects teach you nothing.',
  social: 'Leaving a party without saying bye is polite.',
  travel: 'Window seats are overrated.',
  media: 'Most albums would be better at half the length.',
  habits: 'Making your bed is a waste of time.',
  culture: 'Museums should let you touch things.',
  health: 'Ten thousand steps is a made-up number.',
  sports: 'Watching sports is more fun than playing them.'
};
