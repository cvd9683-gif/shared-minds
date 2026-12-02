// Deterministic local "semantic-ish" embedding used when OPENAI_API_KEY is not set.
// It is NOT a language model: it combines a hand-built concept lexicon (so takes about
// the same topic land near each other), hashed word stems, and light character trigrams.
// Output: L2-normalised Float32Array(512). Same input -> same vector, everywhere.

export const FALLBACK_SOURCE = 'fallback-lexical-v1';
export const DIMS = 512;

const STOP = new Set(('a an the and or but if is are was were be been being to of in on at for with without by from as it its it\'s this that these those than then so too very just only even ever all any every each most more much many some no not nor do does did doing have has had i me my we our you your they them their he she his her who whom what which when where why how can could should would will shall may might must also about into over under again there here out up down off own same such both few other because while until per vs one two three get got really actually still always never anyone everyone nobody people person thing things way lot make makes made say said think thinks better best worse worst good bad fine').split(/\s+/));

// concept -> stems. Matching is on stems (see stem()).
const CONCEPTS = {
  meeting: ['meet', 'agenda', 'sync', 'call', 'zoom', 'standup', 'calendar'],
  email: ['email', 'inbox', 'reply', 'cc', 'slack', 'message', 'notif'],
  work: ['work', 'job', 'office', 'boss', 'monday', 'career', 'salary', 'pto', 'linkedin', 'company', 'productiv', 'coworker', 'title', 'network', 'hustl'],
  texting: ['text', 'call', 'phone', 'read', 'voice', 'note', 'facetime', 'chat', 'emoji', 'haha', 'lowercase', 'period', 'repl', 'group'],
  friends: ['friend', 'friendship', 'plan', 'cancel', 'birthday', 'party', 'hang'],
  flight: ['plane', 'flight', 'fly', 'airport', 'seat', 'armrest', 'reclin', 'layover', 'window', 'land', 'clap', 'airplan'],
  travel: ['travel', 'trip', 'vacation', 'hotel', 'pack', 'road', 'train', 'car'],
  food: ['food', 'eat', 'meal', 'dinner', 'lunch', 'snack', 'tast', 'cook', 'restaurant', 'tip', 'sauce', 'ketchup', 'ranch', 'mayo', 'mayonnais', 'hot', 'onion', 'cilantro'],
  bread: ['sandwich', 'hot', 'dog', 'taco', 'bread', 'toast', 'bagel', 'pizza', 'ravioli', 'pop', 'tart', 'sushi', 'burrito'],
  breakfast: ['breakfast', 'brunch', 'cereal', 'milk', 'oatmeal', 'egg', 'coffee', 'pancak', 'morning'],
  sweet: ['dessert', 'cream', 'ice', 'chocolat', 'cooki', 'sugar', 'sweet', 'cake', 'orang', 'raisin'],
  drink: ['water', 'juic', 'coffee', 'drink', 'milk', 'cocktail', 'iced', 'lukewarm', 'temperatur'],
  nyc: ['new', 'york', 'nyc', 'brooklyn', 'queen', 'manhattan', 'bodega', 'staten', 'island', 'central', 'park', 'times', 'squar', 'block', 'rooftop', 'jaywalk'],
  subway: ['subway', 'train', 'transit', 'transport', 'commut', 'metro', 'mta', 'seat', 'showtim'],
  city: ['city', 'rent', 'roommat', 'apartment', 'bar', 'street', 'block', 'walk'],
  ai: ['ai', 'chatbot', 'gpt', 'model', 'robot', 'automat', 'assistant', 'therapist', 'self', 'driving'],
  tech: ['app', 'phone', 'iphon', 'android', 'tech', 'internet', 'browser', 'tab', 'keyboard', 'password', 'smart', 'devic', 'data', 'privacy', 'online', 'dark', 'mode', 'screen', 'vr', 'virtual', 'website', 'button', 'notif', 'explorer'],
  social: ['social', 'media', 'post', 'feed', 'follow', 'like', 'onlin', 'instagram', 'tiktok', 'scroll'],
  screen: ['movi', 'film', 'show', 'tv', 'season', 'sequel', 'superhero', 'stream', 'cable', 'subtitl', 'spoiler', 'reality', 'sitcom', 'laugh', 'track', 'commercial', 'award', 'musical', 'theater', 'rewatch'],
  books: ['book', 'read', 'audiobook', 'novel', 'library'],
  music: ['music', 'song', 'album', 'vinyl', 'shuffl', 'podcast', 'karaok', 'listen', 'elevator'],
  dating: ['date', 'dating', 'relationship', 'partner', 'love', 'ex', 'marriag', 'wedding', 'soulmat', 'valentin', 'single', 'couple', 'romant', 'bed', 'credit'],
  school: ['school', 'class', 'homework', 'grade', 'exam', 'study', 'college', 'teacher', 'student', 'learn', 'cram', 'project', 'gap', 'year', 'note', 'handwrit', 'open'],
  sleep: ['sleep', 'nap', 'bed', 'snooz', 'wake', 'morning', 'night', 'hour', 'am'],
  hygiene: ['shower', 'wash', 'teeth', 'brush', 'toothpast', 'dentist', 'leg', 'sock', 'laundri', 'dish', 'fold', 'sheet'],
  body: ['gym', 'exercis', 'walk', 'step', 'stretch', 'run', 'fit', 'athlet', 'cold', 'wellness', 'therapi', 'health', 'placebo'],
  money: ['money', 'budget', 'rent', 'buy', 'pay', 'cash', 'credit', 'subscript', 'spend', 'price', 'markup', 'gift', 'card', 'bill', 'expens', 'shop', 'convenienc', 'hous', 'scam'],
  culture: ['halloween', 'christmas', 'holiday', 'year', 'resolut', 'tattoo', 'fashion', 'trend', 'astrolog', 'surpris', 'parti', 'dress', 'small', 'talk', 'loud'],
  animals: ['cat', 'dog', 'pet', 'pigeon', 'bird', 'penguin', 'anim'],
  sports: ['sport', 'basebal', 'golf', 'olympic', 'chess', 'footbal', 'fantasy', 'stadium', 'game', 'team'],
  weather: ['rain', 'cloud', 'weather', 'winter', 'summer', 'decemb', 'pavement', 'sun', 'snow'],
  places: ['dmv', 'waiting', 'room', 'grocery', 'store', 'lighting', 'fluorescent', 'midnight', 'doorknob', 'door', 'handl', 'traffic', 'jam', 'quiet'],
  feelings: ['lonely', 'lonelier', 'happi', 'anxieti', 'stress', 'cozy', 'peaceful', 'calm', 'relax', 'joy', 'cri', 'guilt', 'honest', 'sincer', 'intimat', 'character', 'spiritual', 'meditat']
};

export function fnv1a(str, seed = 0x811c9dc5) {
  let h = seed >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export function stem(w) {
  let s = w;
  if (s.length > 5 && s.endsWith('ing')) s = s.slice(0, -3);
  else if (s.length > 4 && s.endsWith('ied')) s = s.slice(0, -3) + 'i';
  else if (s.length > 4 && s.endsWith('ed')) s = s.slice(0, -2);
  if (s.length > 4 && s.endsWith('ly')) s = s.slice(0, -2);
  if (s.length > 3 && s.endsWith('ies')) s = s.slice(0, -3) + 'i';
  else if (s.length > 3 && s.endsWith('es') && !s.endsWith('ses')) s = s.slice(0, -2);
  else if (s.length > 3 && s.endsWith('s') && !s.endsWith('ss')) s = s.slice(0, -1);
  if (s.length > 4 && s.endsWith('e')) s = s.slice(0, -1);
  if (s.length > 4 && s.endsWith('y')) s = s.slice(0, -1) + 'i';
  return s;
}

export function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/[\s-]+/)
    .filter(Boolean);
}

// Concept stems are run through stem() too so both sides match consistently.
const CONCEPT_INDEX = new Map();
for (const [concept, words] of Object.entries(CONCEPTS)) {
  for (const w of words) {
    const s = stem(w);
    if (!CONCEPT_INDEX.has(s)) CONCEPT_INDEX.set(s, []);
    CONCEPT_INDEX.get(s).push(concept);
  }
}

function add(vec, key, weight, spread = 1) {
  for (let r = 0; r < spread; r++) {
    const h = fnv1a(key + '#' + r);
    const idx = h % DIMS;
    const sign = (h >>> 16) & 1 ? 1 : -1;
    vec[idx] += sign * weight;
  }
}

export function fallbackEmbed(text) {
  const vec = new Float32Array(DIMS);
  const tokens = tokenize(text);
  const content = tokens.filter((t) => !STOP.has(t) && t.length > 1);
  const stems = content.map(stem);
  const conceptHits = new Map();
  for (const s of stems) {
    // prefix match so "meetings" -> "meet", "productivity" -> "productiv"
    for (const [cs, concepts] of CONCEPT_INDEX) {
      if (s === cs || (cs.length >= 4 && s.startsWith(cs))) {
        for (const c of concepts) conceptHits.set(c, (conceptHits.get(c) || 0) + 1);
      }
    }
  }
  for (const [c, n] of conceptHits) add(vec, 'concept:' + c, 3.0 * Math.sqrt(n), 6);
  for (const s of stems) add(vec, 'w:' + s, 1.0, 2);
  for (let i = 0; i + 1 < stems.length; i++) add(vec, 'b:' + stems[i] + '_' + stems[i + 1], 0.6, 1);
  for (const s of stems) {
    const p = `^${s}$`;
    for (let i = 0; i + 3 <= p.length; i++) add(vec, 'c:' + p.slice(i, i + 3), 0.22, 1);
  }
  // A faint shared "this is a take" direction so empty-ish inputs still normalise.
  add(vec, 'bias', 0.35, 4);
  let n = 0;
  for (let i = 0; i < DIMS; i++) n += vec[i] * vec[i];
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < DIMS; i++) vec[i] /= n;
  return vec;
}
