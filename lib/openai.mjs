// Thin server-side OpenAI client (no SDK). Keys never leave the server.
export const EMBED_MODEL = 'text-embedding-3-small';
export const EMBED_DIMS = 512;
export const MODERATION_MODEL = 'omni-moderation-latest';
export const OPENAI_SOURCE = `openai:${EMBED_MODEL}:${EMBED_DIMS}`;

export function hasOpenAI() {
  return Boolean(process.env.OPENAI_API_KEY && process.env.OPENAI_API_KEY.trim());
}

async function post(path, body, timeoutMs = 10000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`https://api.openai.com/v1/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
      body: JSON.stringify(body),
      signal: ctrl.signal
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`OpenAI ${path} ${res.status}: ${text.slice(0, 200)}`);
    }
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

export async function openaiModerate(text) {
  const json = await post('moderations', { model: MODERATION_MODEL, input: text });
  const r = json.results?.[0] || {};
  const categories = Object.entries(r.categories || {}).filter(([, v]) => v).map(([k]) => k);
  return { flagged: Boolean(r.flagged), categories };
}

export async function openaiEmbed(inputs) {
  const arr = Array.isArray(inputs) ? inputs : [inputs];
  const json = await post('embeddings', { model: EMBED_MODEL, input: arr, dimensions: EMBED_DIMS }, 30000);
  const out = json.data.sort((a, b) => a.index - b.index).map((d) => {
    const v = new Float32Array(d.embedding);
    let n = 0; for (const x of v) n += x * x; n = Math.sqrt(n) || 1;
    for (let i = 0; i < v.length; i++) v[i] /= n;
    return v;
  });
  return Array.isArray(inputs) ? out : out[0];
}
