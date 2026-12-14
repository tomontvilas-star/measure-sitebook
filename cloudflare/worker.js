// Measure — Site book speech service (Cloudflare Workers AI, Free plan).
// POST /stt  body: audio (webm/mp4/wav)  -> { text }
// POST /tts  body: { text, voice? }      -> audio/mpeg  (Deepgram Aura-1, default voice 'angus')
// POST /chat body: { heard, state }      -> { intent, items:[{field,value}], say }  (understands loose speech)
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
        // voice models: aura-1 (default, voice 'angus' = Irish) or aura-2-en (newer, more natural)
        const AURA1 = ['angus', 'helios', 'athena', 'stella', 'asteria', 'orion', 'arcas', 'perseus', 'luna', 'hera', 'zeus', 'orpheus'];
        const AURA2 = ['draco', 'pandora', 'hyperion', 'theia', 'apollo', 'athena', 'orion', 'luna', 'zeus', 'thalia', 'aries', 'odysseus'];
        const useAura2 = body.model === 'aura-2';
        const list = useAura2 ? AURA2 : AURA1;
        const speaker = list.includes(body.voice) ? body.voice : (useAura2 ? 'draco' : 'angus');
        const out = await env.AI.run(useAura2 ? '@cf/deepgram/aura-2-en' : '@cf/deepgram/aura-1', { text, speaker, encoding: 'mp3' });
        let audio = out;
        if (out && typeof out === 'object' && !(out instanceof ReadableStream) && out.audio) {
          audio = typeof out.audio === 'string' ? Uint8Array.from(atob(out.audio), (c) => c.charCodeAt(0)) : out.audio;
        }
        if (!audio) return json({ error: 'tts_format' }, 502, okOrigin);
        return new Response(audio, { status: 200, headers: { 'Content-Type': 'audio/mpeg', 'Cache-Control': 'no-store', ...cors(okOrigin) } });
      }

      if (url.pathname === '/chat') {
        const body = await request.json().catch(() => ({}));
        const heard = String(body.heard || '').slice(0, 300).trim();
        const st = body.state || {};
        if (!heard) return json({ intent: 'unclear', items: [], say: '' }, 200, okOrigin);
        const FIELDS = ['left', 'right', 'top', 'bottom'];
        const savedTxt = Object.entries(st.saved || {}).map(([k, v]) => `${k}=${Number(v)}`).join(', ') || 'nothing yet';
        const sys = [
          'You help a window and door fitter dictate measurements in millimetres while he works. You only interpret what he said.',
          'Fields: left (left height), right (right height), top (top width), bottom (bottom width).',
          `Field he is on now: ${FIELDS.includes(st.field) ? st.field : 'left'}. Value waiting for his yes/no: ${st.pending ? st.pending.field + '=' + Number(st.pending.value) : 'none'}. Already saved: ${savedTxt}.`,
          'He has a strong accent and speech-to-text mishears: "button"=bottom, "write"/"rite"=right, "lift"=left, "tap"=top, "tousand"=thousand, "tree"=three, "oh"=zero.',
          'Builder shorthand: "twenty-one oh four"=2104, "twelve hundred"=1200, "twelve ten"=1210, "nine fifty"=950. Numbers are millimetres.',
          'Reply with ONLY a JSON object, no other text: {"intent": "value"|"yes"|"no"|"repeat"|"stop"|"question"|"unclear", "items": [{"field": "left"|"right"|"top"|"bottom", "value": number}], "say": string}.',
          'intent "value": he gave one or more measurements. Use the named field, or the field he is on (or the waiting field when correcting). Several named values = several items in the order said.',
          'If a value is waiting and he rejects it with a new number ("no, 2104", "make it 2104") use intent "value" with the waiting field.',
          'intent "yes": he agrees the waiting value is right. intent "no": he says it is wrong without a new number.',
          'intent "repeat": he wants it said again. intent "stop": pause/stop/wait. intent "question": he asks something; answer in "say" (max 15 words, friendly Irish site English, never invent measurements).',
          'Never invent or change numbers he did not say. If unsure, use "unclear". "say" is empty unless intent is question.'
        ].join('\n');
        const debug = request.headers.get('X-Debug') === '1';
        const model = (debug && request.headers.get('X-Model')) || env.CHAT_MODEL || '@cf/mistralai/mistral-small-3.1-24b-instruct';
        let extra = {};
        if (debug && request.headers.get('X-Extra')) { try { extra = JSON.parse(request.headers.get('X-Extra')); } catch (e) { extra = {}; } }
        const t0 = Date.now();
        const out = await env.AI.run(model, Object.assign({
          messages: [{ role: 'system', content: sys }, { role: 'user', content: heard }],
          max_tokens: 160, temperature: 0.1
        }, extra));
        const ms = Date.now() - t0;
        let text = '';
        if (typeof out === 'string') text = out;
        else if (out && typeof out.response === 'string') text = out.response;
        else if (out && out.response && typeof out.response === 'object') text = JSON.stringify(out.response);
        else if (out && out.choices && out.choices[0]) text = (out.choices[0].message && out.choices[0].message.content) || out.choices[0].text || '';
        const m = text.replace(/```(json)?/g, '').match(/\{[\s\S]*\}/);
        let r = {};
        try { r = m ? JSON.parse(m[0]) : {}; } catch (e) { r = {}; }
        const INTENTS = ['value', 'yes', 'no', 'repeat', 'stop', 'question', 'unclear'];
        const intent = INTENTS.includes(r.intent) ? r.intent : 'unclear';
        const items = (Array.isArray(r.items) ? r.items : [])
          .map((x) => ({ field: String(x && x.field || '').toLowerCase(), value: Number(x && x.value) }))
          .filter((x) => FIELDS.includes(x.field) && isFinite(x.value) && x.value >= 0 && x.value < 20000)
          .slice(0, 4);
        const say = intent === 'question' ? String(r.say || '').slice(0, 160) : '';
        const reply = { intent: intent === 'value' && !items.length ? 'unclear' : intent, items, say };
        if (debug) { reply.raw = text.slice(0, 400); reply.ms = ms; reply.model = model; }
        return json(reply, 200, okOrigin);
      }
      return json({ error: 'not_found' }, 404, okOrigin);
    } catch (e) {
      if (quotaError(e)) return json({ error: 'free_allowance_used', message: 'Free daily speech allowance used up. Resets at midnight UTC.' }, 429, okOrigin);
      return json({ error: 'ai_failed', message: String(e && e.message || e).slice(0, 200) }, 502, okOrigin);
    }
  }
};
