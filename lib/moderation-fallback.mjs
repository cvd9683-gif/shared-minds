// Conservative local moderation used only when OPENAI_API_KEY is not configured.
// Blocks obvious personal info (the map is anonymous), links, threats/self-harm prompts and slurs.
const RULES = [
  { category: 'personal-info', re: /[\w.+-]+@[\w-]+\.[\w.]{2,}/i },
  { category: 'personal-info', re: /(\+?\d[\s().-]?){9,}/ },
  { category: 'links', re: /\b(https?:\/\/|www\.)\S+/i },
  { category: 'harassment/threatening', re: /\b(kill|shoot|stab|hurt)\s+(you|him|her|them|everyone|myself)\b/i },
  { category: 'self-harm', re: /\b(kys|kill\s+yourself|end\s+my\s+life|want\s+to\s+die)\b/i },
  { category: 'hate', re: /\b(n[i1]gg(er|a)s?|f[a@]gg?[o0]ts?|k[i1]kes?|sp[i1]cs?|ch[i1]nks?|tr[a@]nn(y|ies)|retards?)\b/i },
  { category: 'sexual', re: /\b(porn|nudes?|blowjob|rape)\b/i }
];

export function fallbackModerate(text) {
  const categories = [...new Set(RULES.filter((r) => r.re.test(text)).map((r) => r.category))];
  return { flagged: categories.length > 0, categories };
}
