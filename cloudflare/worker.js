// Measure — Site book speech service (Cloudflare Workers AI, Free plan).
// POST /stt  body: audio (webm/mp4/wav)  -> { text }
// POST /tts  body: { text, voice? }      -> audio/mpeg  (Deepgram Aura-1, default voice 'angus')
// Every request needs header  X-Speech-Key: <SPEECH_KEY secret>  and comes from the app's own origin.
// On the Free plan, when the daily free allowance is used up Cloudflare refuses the call — nothing is charged.

const ALLOWED_ORIGINS = ['https://tomontvilas-star.github.io'];
const MAX_AUDIO_BYTES = 2_000_000;   // ~1 minute of compressed speech
const MAX_TTS_CHARS = 300;

function cors(origin) {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Speech-Key',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin'
  };
}
const json = (obj, status, origin) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json', ...cors(origin) } });

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

function quotaError(e) {
  const m = String(e && (e.message || e)).toLowerCase();
  return /neuron|quota|limit|429|exceed|capacity/.test(m);
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const okOrigin = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(okOrigin) });
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname === '/health') {
      return json({ ok: true, freePlanConfirmed: env.FREE_PLAN_CONFIRMED === 'yes' }, 200, okOrigin);
    }
    if (env.FREE_PLAN_CONFIRMED !== 'yes') return json({ error: 'not_enabled', message: 'Free plan not confirmed yet.' }, 503, okOrigin);
    if (!ALLOWED_ORIGINS.includes(origin)) return json({ error: 'origin' }, 403, okOrigin);
    if (!env.SPEECH_KEY || !safeEqual(request.headers.get('X-Speech-Key') || '', env.SPEECH_KEY)) return json({ error: 'key' }, 401, okOrigin);
    if (request.method !== 'POST') return json({ error: 'method' }, 405, okOrigin);

    try {
      if (url.pathname === '/stt') {
        const buf = await request.arrayBuffer();
        if (!buf.byteLength) return json({ error: 'empty' }, 400, okOrigin);
        if (buf.byteLength > MAX_AUDIO_BYTES) return json({ error: 'too_long' }, 413, okOrigin);
        const bytes = new Uint8Array(buf);
        let bin = '';
        for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
        const out = await env.AI.run('@cf/openai/whisper-large-v3-turbo', {
          audio: btoa(bin),
          language: 'en',
          task: 'transcribe',
          vad_filter: true,
          // nudges Whisper towards site words and numbers
          initial_prompt: 'Measurements in millimetres. Top width, bottom width, left height, right height, allowance. Yes. No. Next window. Cut it. Again. 1200, 2100.'
        });
        return json({ text: (out && out.text || '').trim() }, 200, okOrigin);
      }
      if (url.pathname === '/tts') {
        const body = await request.json().catch(() => ({}));
        const text = String(body.text || '').slice(0, MAX_TTS_CHARS).trim();
        if (!text) return json({ error: 'empty' }, 400, okOrigin);
        const VOICES = ['angus', 'helios', 'athena', 'stella', 'asteria', 'orion', 'arcas', 'perseus', 'luna', 'hera', 'zeus', 'orpheus'];
        const speaker = VOICES.includes(body.voice) ? body.voice : 'angus';   // angus = Irish English
        const out = await env.AI.run('@cf/deepgram/aura-1', { text, speaker, encoding: 'mp3' });
        let audio = out;
        if (out && typeof out === 'object' && !(out instanceof ReadableStream) && out.audio) {
          audio = typeof out.audio === 'string' ? Uint8Array.from(atob(out.audio), (c) => c.charCodeAt(0)) : out.audio;
        }
        if (!audio) return json({ error: 'tts_format' }, 502, okOrigin);
        return new Response(audio, { status: 200, headers: { 'Content-Type': 'audio/mpeg', 'Cache-Control': 'no-store', ...cors(okOrigin) } });
      }
      return json({ error: 'not_found' }, 404, okOrigin);
    } catch (e) {
      if (quotaError(e)) return json({ error: 'free_allowance_used', message: 'Free daily speech allowance used up. Resets at midnight UTC.' }, 429, okOrigin);
      return json({ error: 'ai_failed', message: String(e && e.message || e).slice(0, 200) }, 502, okOrigin);
    }
  }
};
