// One measure, one metaphor: does a take BLEND IN or STAND OUT?
// "Stand out" runs 0 (everyone's with it) to 100 (nobody is).
// - With enough votes it is the crowd: 100 − agree %.
// - Before that it is the map: how few takes sit near it (heat percentile).
// The two are blended while votes come in, so a take's tier never jumps.
// Shared by the server, the map renderer and the UI so every screen uses the same words.

export const VOTES_FOR_CROWD = 5;

export const TIERS = [
  {
    key: 'sheep', name: 'Sheep', short: 'SHEEP', max: 25,
    vote: 'Blends right in. Most people already think this.',
    own: 'You blend right in. Plenty of people think this. Quietly.'
  },
  {
    key: 'flock', name: 'Part of the flock', short: 'FLOCK', max: 50,
    vote: 'Good company. Not quite everyone, but close.',
    own: 'You have company. Not a crowd, but company.'
  },
  {
    key: 'odd', name: 'Odd one out', short: 'ODD ONE OUT', max: 75,
    vote: 'Splits the room. This one gets noticed.',
    own: 'A few people are near you. Not many.'
  },
  {
    key: 'swan', name: 'Black swan', short: 'BLACK SWAN', max: 101,
    vote: 'Almost nobody is with it. It stands out a mile.',
    own: 'Nobody on the map has said anything like this.'
  }
];

// Joke tier, own takes only: so rare it reads as a bit. Discourages try-hard takes.
export const TOO_CLEVER = {
  key: 'clever', name: 'Too clever', short: 'TOO CLEVER', max: 101,
  vote: 'So far out it might be a bit.',
  own: 'So far out it reads like a bit. Next time, say what you actually think.'
};
export const TOO_CLEVER_AT = 96;

export const clamp100 = (v) => Math.max(0, Math.min(100, v));

export function votesOf(t) { return (t?.agreeCount || 0) + (t?.disagreeCount || 0); }

export function standOut(t) {
  if (!t) return 50;
  const map = clamp100(t.heatPercentile ?? 50);
  const n = votesOf(t);
  if (!n || t.agreePct == null) return map;
  const crowd = clamp100(100 - t.agreePct);
  const w = Math.min(1, n / VOTES_FOR_CROWD);
  return crowd * w + map * (1 - w);
}

export function tierFor(s, { own = false } = {}) {
  if (own && s >= TOO_CLEVER_AT) return TOO_CLEVER;
  return TIERS.find((t) => s < t.max) || TIERS[TIERS.length - 1];
}
export const tierIndexOf = (tier) => (tier.key === 'clever' ? TIERS.length - 1 : TIERS.findIndex((t) => t.key === tier.key));

// Prediction is a single tap: blend in (stored as 25) or stand out (stored as 75).
export const PREDICT = { blend: 25, stand: 75 };
export const predictedSide = (p) => (p == null ? null : p >= 50 ? 'stand' : 'blend');
export function predictionLine(p, s) {
  const said = predictedSide(p);
  if (!said) return null;
  const is = s >= 50 ? 'stand' : 'blend';
  if (said === is) return said === 'stand' ? 'You said it would stand out. It does.' : 'You said it would blend in. It does.';
  return said === 'stand' ? 'You thought it would stand out. It blends in.' : 'You thought it would blend in. It stands out.';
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
