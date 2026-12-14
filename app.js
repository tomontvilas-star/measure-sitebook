/* Measure — Site book: app shell, voice loop, storage. Uses window.MeasureLogic. */
{
  const L = window.MeasureLogic;
  const $ = (s) => document.getElementById(s);
  const KEY = 'measure.sitebook.v1';
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const label = (k) => L.FIELD[k].label;

  /* ---------------- storage (every save is read back and compared) ---------------- */
  const Store = {
    load() {
      try { const raw = localStorage.getItem(KEY); return raw ? JSON.parse(raw) : null; } catch (e) { return null; }
    },
    save(data) {
      try {
        const s = JSON.stringify(data);
        localStorage.setItem(KEY, s);
        return localStorage.getItem(KEY) === s;
      } catch (e) { return false; }
    }
  };

  function newOpening(n, extra) {
    const mode = (db && db.settings && db.settings.mode) || 'quick';
    return Object.assign({ id: uid(), label: 'W' + n, kind: 'window', context: 'opening', mode, notes: '', values: {} }, extra || {});
  }
  function newSurvey(name, address) {
    const s = { id: uid(), name: name || 'Survey ' + new Date().toLocaleDateString('en-IE'), address: address || '', createdAt: Date.now(), updatedAt: Date.now(), openings: [], history: [] };
    s.openings.push(newOpening(1));
    return s;
  }

  let db = null;
  db = Store.load();
  let storageOk = true;
  if (!db || !Array.isArray(db.surveys) || !db.surveys.length) {
    const s = newSurvey();
    db = { version: 1, surveys: [s], settings: {}, current: { surveyId: s.id, openingId: s.openings[0].id } };
    storageOk = Store.save(db);
  }
  db.settings = Object.assign({ lang: 'en-GB', rate: 1, voice: true, auto: true, mode: 'quick', voiceURI: '', iosSpeak: false }, db.settings || {});
  const modeOf = (o) => o.mode || (o.values.wMid || o.values.hC ? 'full' : 'quick');
  const keysOf = (o) => L.keysFor(modeOf(o));

  const survey = () => db.surveys.find((s) => s.id === db.current.surveyId) || db.surveys[0];
  const opening = () => { const s = survey(); return s.openings.find((o) => o.id === db.current.openingId) || s.openings[0]; };
  const findOpening = (id) => { for (const s of db.surveys) { const o = s.openings.find((x) => x.id === id); if (o) return { s, o }; } return null; };

  /* ---------------- session state (not saved) ---------------- */
  const S = {
    field: L.nextUnconfirmed(opening().values, null, modeOf(opening())) || keysOf(opening())[0],
    queue: [],          // values waiting for confirmation, head is being asked
    phase: 'idle',      // idle | listening-value | speaking | listening-confirm | confirm
    heard: '', status: '', error: '',
    handsFree: false, epoch: 0, ear: null, misses: 0, unclear: 0, micBlocked: false,
    view: location.hash === '#cut' ? 'saw' : 'measure', sawKey: null, sawUndo: [], sawRead: false
  };
  window.__measure = { S, get db() { return db; }, Store };

  /* ---------------- Cloudflare voice (Whisper in, MeloTTS out) ---------------- */
  const CLOUD = 'https://measure-speech.tomontvilas.workers.dev';
  const KEYK = 'measure.speechKey';          // kept apart from surveys: never in backups or PDFs
  let speechKey = null;
  try { speechKey = localStorage.getItem(KEYK); } catch (e) { /* ignore */ }
  if (location.hash.startsWith('#key=')) {
    speechKey = decodeURIComponent(location.hash.slice(5));
    try { localStorage.setItem(KEYK, speechKey); } catch (e) { /* ignore */ }
    history.replaceState(null, '', location.pathname);
    S.cloudLinked = true;
  }
  const canHear = () => cloudOn() || (!!SR && !S.micBlocked);
  const cloudOn = () => !!speechKey && db.settings.engine !== 'phone' && !S.cloudDown;
  let ac = null, micStream = null, micSrc = null, playing = null;
  const ttsCache = new Map();
  function audioCtx() {
    if (!ac) ac = new (window.AudioContext || window.webkitAudioContext)();
    if (ac.state === 'suspended') ac.resume();
    return ac;
  }
  async function getMic() {
    if (micStream && micStream.getAudioTracks().some((t) => t.readyState === 'live')) return micStream;
    micStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    micSrc = audioCtx().createMediaStreamSource(micStream);
    return micStream;
  }
  function cloudFetch(path, opts, ms) {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), ms || 15000);
    return fetch(CLOUD + path, Object.assign({ signal: ctl.signal }, opts, { headers: Object.assign({ 'X-Speech-Key': speechKey }, opts.headers || {}) }))
      .then(async (res) => {
        clearTimeout(t);
        if (!res.ok) { const j = await res.json().catch(() => ({})); const e = new Error(j.message || j.error || 'http ' + res.status); e.code = res.status; e.kind = j.error; throw e; }
        return res;
      }, (e) => { clearTimeout(t); const x = new Error('network'); x.code = 0; throw x; });
  }
  function encodeWav(chunks, inRate) {
    const outRate = 16000, ratio = inRate / outRate;
    let len = 0; chunks.forEach((c) => { len += c.length; });
    const all = new Float32Array(len); let o = 0; chunks.forEach((c) => { all.set(c, o); o += c.length; });
    const n = Math.floor(len / ratio), pcm = new Int16Array(n);
    for (let i = 0; i < n; i++) {
      const a = Math.floor(i * ratio), b = Math.min(len, Math.floor((i + 1) * ratio)); let sum = 0;
      for (let j = a; j < b; j++) sum += all[j];
      const v = Math.max(-1, Math.min(1, sum / Math.max(1, b - a))); pcm[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
    }
    const buf = new ArrayBuffer(44 + pcm.length * 2), d = new DataView(buf);
    const w = (p, str) => { for (let i = 0; i < str.length; i++) d.setUint8(p + i, str.charCodeAt(i)); };
    w(0, 'RIFF'); d.setUint32(4, 36 + pcm.length * 2, true); w(8, 'WAVE'); w(12, 'fmt '); d.setUint32(16, 16, true);
    d.setUint16(20, 1, true); d.setUint16(22, 1, true); d.setUint32(24, outRate, true); d.setUint32(28, outRate * 2, true);
    d.setUint16(32, 2, true); d.setUint16(34, 16, true); w(36, 'data'); d.setUint32(40, pcm.length * 2, true);
    new Int16Array(buf, 44).set(pcm);
    return new Blob([buf], { type: 'audio/wav' });
  }
  // Speak in small reusable pieces ("Left height" | "2100" | "millimetres" | "Correct?"): the fixed words are
  // fetched once and remembered, so each read-back only spends free allowance on the number.
  const ttsParts = (text) => String(text).split(/,\s*|\.\s+(?=[A-Z])|\s+(?=millimetres)/).map((x) => x.trim()).filter(Boolean);
  let speakSeq = 0;
  async function clip(part) {
    const ctx = audioCtx();
    if (ttsCache.has(part)) return ttsCache.get(part);
    const p = cloudFetch('/tts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: part, voice: db.settings.cloudVoice || 'angus' }) }, 10000)
      .then((res) => res.arrayBuffer())
      .then((ab) => new Promise((ok, bad) => ctx.decodeAudioData(ab, ok, bad)));
    ttsCache.set(part, p);
    p.catch(() => ttsCache.delete(part));
    if (ttsCache.size > 200) ttsCache.delete(ttsCache.keys().next().value);
    return p;
  }
  async function cloudSpeak(text) {
    const ctx = audioCtx(), seq = ++speakSeq;
    const bufs = await Promise.all(ttsParts(text).map(clip));
    for (const buf of bufs) {
      if (seq !== speakSeq) return;
      await new Promise((res) => {
        const src = ctx.createBufferSource(); src.buffer = buf; src.connect(ctx.destination);
        playing = src; src.onended = () => { if (playing === src) playing = null; res(); };
        src.start();
      });
    }
  }
  function cloudFail(err, purpose) {
    S.handsFree = false;
    if (err.code === 401 || err.code === 403) { S.cloudDown = true; S.error = 'Cloud voice key not accepted. On your PC, run the QR step again and scan it with the iPhone.'; }
    else if (err.code === 429) { S.cloudDown = true; S.error = 'Today’s free cloud speech is used up (it resets at midnight). Nothing is charged. Using the phone’s own recognition for now — tap the mic.'; }
    else if (err.code === 503) { S.cloudDown = true; S.error = 'Cloud voice is switched off on Cloudflare. Using the phone’s own recognition.'; }
    else if (err.code === 0) S.error = 'No signal for the cloud voice. Tap the mic to try again, or type the number.';
    else S.error = 'Cloud voice problem (' + err.message + '). Tap the mic to try again, or type.';
    pause(purpose === 'saw' ? 'Stopped. Your place is kept.' : 'Your place is kept.');
  }
  function cloudListen(purpose, keepStatus) {
    const tok = { purpose, epoch: S.epoch, cloud: true, done: false };
    let node = null;
    const cleanup = () => { try { micSrc && node && micSrc.disconnect(node); } catch (e) { /* */ } try { node && node.disconnect(); } catch (e) { /* */ } };
    tok.rec = { abort() { tok.done = true; cleanup(); }, stop() { tok.forceEnd = true; } };
    S.ear = tok;
    const live = () => S.ear === tok && S.epoch === tok.epoch;
    S.phase = purpose === 'confirm' ? 'listening-confirm' : purpose === 'saw' ? 'listening-saw' : purpose === 'name' ? 'listening-name' : 'listening-value';
    if (!keepStatus) S.status = '';
    render(); keepAwake();
    getMic().then(() => {
      if (!live()) return;
      const ctx = audioCtx(), rate = ctx.sampleRate;
      node = ctx.createScriptProcessor(4096, 1, 1);
      const chunks = []; let started = false, lastLoud = 0, floor = null; const floorS = []; const t0 = performance.now();
      const finish = async (hasSpeech) => {
        if (tok.done) return; tok.done = true; cleanup();
        if (!live()) return;
        const after = (fn) => { S.ear = null; fn(); };
        if (!hasSpeech) return after(() => (purpose === 'saw' ? sawMissed('') : missed(purpose === 'name' ? 'value' : purpose, '')));
        S.phase = 'thinking'; render();
        let text = '';
        try { const res = await cloudFetch('/stt', { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: encodeWav(chunks, rate) }); text = ((await res.json()).text || '').trim(); }
        catch (err) { if (live()) after(() => cloudFail(err, purpose)); return; }
        if (!live()) return;
        if (!text || /^(thank you|thanks for watching|you)\.?$/i.test(text)) return after(() => (purpose === 'saw' ? sawMissed('') : missed(purpose === 'name' ? 'value' : purpose, '')));
        after(() => { S.heard = text; heardText(purpose, [text], 'voice'); });
      };
      node.onaudioprocess = (ev) => {
        if (tok.done || !live()) return;
        const d = ev.inputBuffer.getChannelData(0); let sum = 0;
        for (let i = 0; i < d.length; i++) sum += d[i] * d[i];
        const rms = Math.sqrt(sum / d.length), now = performance.now();
        if (floor === null) { floorS.push(rms); if (now - t0 > 350) floor = floorS.slice().sort((a, b) => a - b)[Math.floor(floorS.length / 2)]; }
        const thr = Math.max(0.012, (floor || 0.004) * 3);
        chunks.push(new Float32Array(d));
        if (!started && chunks.length > 5) chunks.shift();               // keep ~0.4 s before you start talking
        if (rms > thr) { if (!started) { started = true; S.heard = ''; renderHeard(true); } lastLoud = now; }
        if (tok.forceEnd) return finish(started);
        if (!started && now - t0 > (purpose === 'saw' ? 8000 : 9000)) return finish(false);
        if (started && (now - lastLoud > 850 || now - t0 > 14000)) return finish(true);
      };
      micSrc.connect(node); node.connect(ctx.destination);
    }).catch((e) => {
      if (!live()) return; S.ear = null;
      earError(e && e.name === 'NotAllowedError' ? 'not-allowed' : 'audio-capture');
    });
  }

  /* ---------------- speech out ---------------- */
  let voice = null;
  const NOVELTY = /\b(albert|bad news|bahh|bells|boing|bubbles|cellos|good news|jester|organ|superstar|trinoids|whisper|wobble|zarvox|fred|junior|ralph|kathy|grandma|grandpa|eddy|flo|reed|rocko|sandy|shelley)\b/i;
  function quality(v) {
    const id = (v.name + ' ' + v.voiceURI).toLowerCase();
    return /premium/.test(id) ? 3 : /enhanced|neural|natural|siri/.test(id) ? 2 : 1;
  }
  function rankVoice(v) {
    if (!/^en[-_]/i.test(v.lang) || NOVELTY.test(v.name)) return -1;
    const want = db.settings.lang.toLowerCase(), l = v.lang.replace('_', '-').toLowerCase();
    return quality(v) * 10 + (l === want ? 4 : /^en-(gb|ie)/.test(l) ? 3 : /^en-(au|nz|za)/.test(l) ? 2 : 1);
  }
  function englishVoices() {
    if (!window.speechSynthesis) return [];
    return speechSynthesis.getVoices().filter((v) => rankVoice(v) >= 0).sort((a, b) => rankVoice(b) - rankVoice(a) || a.name.localeCompare(b.name));
  }
  function pickVoice() {
    $('cloudInfo').textContent = speechKey
      ? (S.cloudDown ? 'Cloud voice: paused (' + (S.error || 'problem') + ')' : 'Cloud voice: connected. Free daily allowance — if it runs out, nothing is charged; the app switches to the phone.')
      : 'Cloud voice: not connected. On your PC, scan the QR code with the iPhone camera.';
    $('setEngine').value = db.settings.engine === 'phone' ? 'phone' : 'cloud';
    $('setEngine').disabled = !speechKey; $('unlinkCloud').hidden = !speechKey;
    $('copyKey').hidden = !speechKey;
    const base = location.origin + location.pathname;
    $('linkMeasure').value = base + '#measure'; $('linkCut').value = base + '#cut';
    const vs = englishVoices();
    voice = vs.find((v) => v.voiceURI === db.settings.voiceURI) || vs[0] || null;
  }
  if (window.speechSynthesis) { pickVoice(); speechSynthesis.onvoiceschanged = pickVoice; }
  let unlocked = false;
  function unlockAudio() {
    if (speechKey) { try { audioCtx(); } catch (e) { /* ignore */ } }
    if (unlocked || !window.speechSynthesis) return;
    unlocked = true;
    try { const u = new SpeechSynthesisUtterance(' '); u.volume = 0; speechSynthesis.speak(u); } catch (e) { /* ignore */ }
  }
  function speak(text) {
    if (cloudOn() && db.settings.voice) {
      S.phase = 'speaking'; render();
      return cloudSpeak(text).catch(() => { S.status = text; }).then(() => new Promise((r) => setTimeout(r, 200)));
    }
    return new Promise((resolve) => {
      // iOS 18: Safari's speaking voice breaks speech recognition for the rest of the page. Off unless chosen.
      if (IOS && !db.settings.iosSpeak && !window.__testSpeak) { setTimeout(resolve, 150); return; }
      if (!db.settings.voice || !window.speechSynthesis) { resolve(); return; }
      try { speechSynthesis.cancel(); } catch (e) { /* ignore */ }
      const u = new SpeechSynthesisUtterance(text);
      u.lang = db.settings.lang; u.rate = db.settings.rate; if (voice) u.voice = voice;
      let done = false;
      const fin = () => {
        if (done) return; done = true; clearTimeout(t);
        if (IOS) { try { speechSynthesis.cancel(); } catch (e) { /* frees the audio for the mic */ } }
        setTimeout(resolve, AFTER_SPEECH_MS);
      };
      u.onend = fin; u.onerror = fin;
      const t = setTimeout(fin, 1800 + text.length * 85 / db.settings.rate); // Safari sometimes never fires onend
      S.phase = 'speaking'; render();
      speechSynthesis.speak(u);
    });
  }
  function hush() {
    try { window.speechSynthesis && speechSynthesis.cancel(); } catch (e) { /* ignore */ }
    speakSeq++;
    try { if (playing) { const p = playing; playing = null; const done = p.onended; p.onended = null; p.stop(); if (done) done(); } } catch (e) { /* ignore */ }
  }

  /* ---------------- speech in ---------------- */
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  // iPhone/iPad: the mic is often deaf for a moment right after the phone has spoken.
  const IOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const AFTER_SPEECH_MS = IOS ? 900 : 280;
  function abortEar() {
    const e = S.ear; S.ear = null;
    if (e) { clearTimeout(e.timer); try { e.rec.abort(); } catch (x) { /* ignore */ } }
  }
  function listen(purpose, keepStatus) {
    abortEar();
    if (cloudOn()) return cloudListen(purpose, keepStatus);
    if (!canHear()) { S.handsFree = false; S.phase = S.queue.length ? 'confirm' : 'idle'; render(); return; }
    const tok = { purpose, epoch: S.epoch, rec: new SR(), alts: null, err: null };
    S.ear = tok;
    const r = tok.rec;
    r.lang = db.settings.lang; r.interimResults = true; r.continuous = false; r.maxAlternatives = 5;
    const live = () => S.ear === tok && S.epoch === tok.epoch;
    r.onresult = (e) => {
      if (!live()) return;
      const res = e.results[e.results.length - 1];
      const alts = Array.from(res).map((a) => a.transcript).filter(Boolean);
      if (!alts.length) return;
      tok.alts = alts; S.heard = alts[0]; renderHeard(true);
      if (res.isFinal) { tok.final = true; try { r.stop(); } catch (x) { /* ignore */ } }
    };
    r.onerror = (e) => { if (live()) tok.err = e.error; };
    r.onend = () => {
      if (!live()) return;            // cancelled or stale: never touches any field
      S.ear = null; clearTimeout(tok.timer);
      if (tok.alts) heardText(purpose, tok.alts, 'voice');
      else if (tok.err && !['no-speech', 'aborted'].includes(tok.err)) earError(tok.err);
      else if (purpose === 'saw') sawMissed('');
      else missed(purpose === 'name' ? 'value' : purpose, '');
    };
    tok.timer = setTimeout(() => { if (live()) { try { r.stop(); } catch (x) { /* ignore */ } } }, purpose === 'saw' ? 8000 : 9000);
    try { r.start(); } catch (e) { S.ear = null; earError('start-failed'); return; }
    keepAwake();
    S.phase = purpose === 'confirm' ? 'listening-confirm' : purpose === 'saw' ? 'listening-saw' : purpose === 'name' ? 'listening-name' : 'listening-value';
    if (!keepStatus) S.status = '';
    render();
  }
  function earError(code) {
    S.handsFree = false;
    S.phase = S.queue.length ? 'confirm' : 'idle';
    if (code === 'not-allowed' || code === 'service-not-allowed') {
      S.micBlocked = true;
      S.error = 'Microphone or speech recognition is blocked. On iPad: Settings › Apps › Safari › Microphone › Allow, and Settings › General › Keyboard › Enable Dictation. Then reload. You can still type, or use the keyboard mic.';
    } else if (code === 'network') {
      S.error = 'Speech recognition could not reach the internet. Type the number, or try again when you have signal.';
    } else if (code === 'audio-capture') {
      S.error = 'No microphone found. Type the number instead.';
    } else if (code === 'start-failed') {
      S.status = 'Tap the mic to listen.';
    } else {
      S.error = 'Speech stopped (' + code + '). Tap the mic to try again. Your place is kept.';
    }
    render();
  }

  /* ---------------- the conversation ---------------- */
  function pause(msg) {
    S.epoch++; abortEar(); hush();
    S.handsFree = false;
    S.phase = S.queue.length ? 'confirm' : 'idle';
    S.status = msg || 'Paused. Your place is kept.';
    render();
  }
  async function sayThenListen(text, purpose) {
    const ep = S.epoch;
    await speak(text);
    if (ep !== S.epoch) return;
    if (S.handsFree) listen(purpose); else { S.phase = S.queue.length ? 'confirm' : 'idle'; render(); }
  }
  function missed(purpose, heard) {
    S.misses++;
    if (S.handsFree && S.misses < 3) {
      if (!heard) {
        // Heard nothing: listen again quietly. Talking again would make the iPhone mic deaf again.
        S.status = purpose === 'confirm' ? 'Didn’t hear you — say yes or no now.' : 'Didn’t hear — say ' + label(S.field).toLowerCase() + ' again.';
        render(); listen(purpose, true); return;
      }
      S.status = 'Heard words but no number.';
      sayThenListen('No number heard. ' + label(S.field) + '?', purpose);
      return;
    }
    pause(purpose === 'confirm' ? 'Didn’t hear yes or no. Tap Yes or No, or tap the mic and say it.' : 'Didn’t catch a number. Tap the mic when ready — your place is kept.');
  }

  function heardText(purpose, alts, via) {
    if (purpose === 'saw') return handleSaw(alts);
    if (purpose === 'confirm' && S.queue.length) return handleConfirm(alts, via);
    if (purpose === 'name') return handleName(alts, via);
    return handleValue(alts, via);
  }

  /* ---------------- windows: names, next window ---------------- */
  function switchOpening(id) {
    S.queue = []; db.current.openingId = id;
    S.field = L.nextUnconfirmed(opening().values, null, modeOf(opening())) || keysOf(opening())[0];
    persist();
  }
  function isComplete(o) { return keysOf(o).every((k) => L.confirmedValue(o.values, k) !== null); }
  async function nextWindow() {
    const s = survey(), i = s.openings.indexOf(opening());
    let o = s.openings.slice(i + 1).find((x) => !isComplete(x));
    let fresh = false;
    if (!o) {
      o = newOpening(s.openings.length + 1, { mode: modeOf(opening()), kind: opening().kind });
      if (!change(() => s.openings.push(o))) return pause('Could not add a window. Storage full?');
      fresh = true;
    }
    S.view = 'measure'; switchOpening(o.id); S.heard = '';
    S.status = fresh ? 'New window. Say the room name, or the first size.' : o.label + '.';
    render();
    if (!S.handsFree) return;
    const ep = S.epoch;
    await speak(fresh ? 'New window. Room name?' : o.label + '. ' + label(S.field) + '.');
    if (ep !== S.epoch) return;
    listen(fresh ? 'name' : 'value');
  }
  function rename(name) {
    const op = opening();
    if (!change(() => { op.label = name; })) return false;
    toast('Named ' + name); return true;
  }
  function handleName(alts, via) {
    const a = alts[0] || '';
    S.heard = a;
    if (alts.some((x) => L.parseNumbers(x).length) || alts.some((x) => L.parseMeasureCommand(x))) return handleValue(alts, via);
    const u = L.parseUtterance(a, {});
    if (u.command) return command(u.command);
    const name = L.parseMeasureCommand('call it ' + a);
    if (!name || name.cmd !== 'name') return missed('value', a);
    if (!rename(name.name)) return;
    return sayThenListen(name.name + '. ' + label(S.field) + '.', 'value');
  }
  function measureCommand(mc) {
    if (mc.cmd === 'nextWindow') return nextWindow();
    if (mc.cmd === 'cut') return startSaw(opening().id, true);
    if (mc.cmd === 'name') { if (rename(mc.name)) return sayThenListen(mc.name + '. ' + label(S.field) + '.', 'value'); }
  }

  function handleValue(alts, via) {
    for (const a of alts) {
      const mc = L.parseMeasureCommand(a);
      if (mc) { S.heard = a; return measureCommand(mc); }
    }
    const text = alts[0] || '';
    const u0 = L.parseUtterance(text, { field: S.field, mode: modeOf(opening()) });
    if (u0.command && !u0.numbers.length) { S.heard = text; return command(u0.command); }
    // anything the phone can't be sure of goes to the AI (when the cloud voice is connected)
    if (cloudOn() && text && !alts.some((a) => L.isSimple(a))) return aiChat(text, 'value', alts, via);
    return handleValueLocal(alts, via);
  }
  function handleValueLocal(alts, via) {
    let pick = null, cmd = null, amb = false;
    for (const a of alts) {
      const u = L.parseUtterance(a, { field: S.field, mode: modeOf(opening()) });
      if (u.items.length) { pick = { u, a }; break; }
      if (u.command && !cmd) cmd = u.command;
      if (u.ambiguous) amb = true;
    }
    S.heard = pick ? pick.a : (alts[0] || '');
    if (pick) {
      S.misses = 0; S.unclear = 0; S.error = '';
      const opId = opening().id, mode = modeOf(opening());
      const fresh = pick.u.items.map((it) => ({ id: uid(), openingId: opId, mode, field: it.field, value: it.value, heard: pick.a, via }));
      const rest = S.queue.filter((q) => !fresh.some((f) => f.field === q.field));
      S.queue = fresh.concat(rest);
      return askConfirm();
    }
    if (cmd) return command(cmd);
    if (amb) { S.status = 'Which one?'; return sayThenListen('Which one? Say for example: ' + label(S.field).toLowerCase() + ', then the number.', 'value'); }
    return missed('value', S.heard);
  }

  async function askConfirm() {
    const p = S.queue[0];
    if (!p) return advance();
    S.field = p.field; S.phase = 'confirm'; S.status = ''; render();
    const ep = S.epoch;
    await speak(cloudOn() ? L.naturalConfirm(p.field, p.value, p.note) : L.readback(p.field, p.value, p.note));
    if (ep !== S.epoch || S.queue[0] !== p) return;
    S.phase = 'confirm';
    if (S.handsFree && db.settings.auto && canHear()) listen('confirm'); else render();
  }

  function handleConfirm(alts, via) {
    const p = S.queue[0], text = alts[0] || '';
    if (cloudOn() && text && !alts.some((a) => L.isSimple(a))) {
      const c = L.parseConfirm(text, p);
      if (c.intent === 'command') { S.heard = text; return command(c.command); }
      return aiChat(text, 'confirm', alts, via);
    }
    return handleConfirmLocal(alts, via);
  }
  function rejectHead() {
    const p = S.queue.shift(); if (!p) return;
    S.field = p.field; S.unclear = 0;
    S.status = 'Not saved.';
    return sayThenListen(cloudOn() ? L.naturalNo(p.field) : 'OK. ' + label(p.field) + '?', 'value');
  }
  function unclearConfirm() {
    S.unclear++;
    if (S.unclear < 2 && S.handsFree) { S.status = 'Say yes or no.'; render(); return listen('confirm', true); }
    return pause('Not sure what you said. Tap Yes or No, or tap the mic and say it.');
  }

  /* ---------------- the AI: understands loose sentences, never saves anything itself ---------------- */
  async function aiChat(text, mode, alts, via) {
    const ep = S.epoch;
    S.phase = 'thinking'; S.heard = text; S.status = ''; render();
    const op = opening(), saved = {};
    Object.keys(L.TO_AI).forEach((k) => { const v = L.confirmedValue(op.values, k); if (v !== null) saved[L.TO_AI[k]] = v; });
    const p = S.queue[0];
    const state = { field: L.TO_AI[S.field] || 'left', saved };
    if (p && L.TO_AI[p.field]) state.pending = { field: L.TO_AI[p.field], value: p.value };
    let r;
    try {
      const res = await cloudFetch('/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ heard: text, state }) }, 12000);
      r = await res.json();
    } catch (err) {
      if (ep !== S.epoch) return;
      if (err.code === 429) S.error = 'Today’s free AI allowance is used up (resets at midnight, nothing charged). Simple phrases still work.';
      else if (err.code === 401 || err.code === 403) S.error = 'AI key not accepted — scan the newest QR code.';
      return mode === 'confirm' ? handleConfirmLocal(alts, via) : handleValueLocal(alts, via);
    }
    if (ep !== S.epoch) return;                    // stopped or moved on meanwhile: ignore
    applyAi(r || {}, mode, text);
  }
  function applyAi(r, mode, text) {
    S.misses = 0;
    const op = opening(), ks = keysOf(op), md = modeOf(op);
    switch (r.intent) {
      case 'value': {
        const items = (r.items || []).map((x) => ({ field: L.AI_FIELD[x.field], value: Number(x.value) }))
          .filter((x) => x.field && ks.includes(x.field) && isFinite(x.value) && x.value >= 0 && x.value < 20000);
        if (!items.length) return mode === 'confirm' ? unclearConfirm() : missed('value', text);
        const fresh = items.map((it) => ({ id: uid(), openingId: op.id, mode: md, field: it.field, value: it.value, heard: text, via: 'ai' }));
        const rest = S.queue.filter((q) => !fresh.some((f) => f.field === q.field));
        S.queue = fresh.concat(rest);
        return askConfirm();                       // every size is still read back and needs a yes
      }
      case 'yes':
        if (S.queue[0]) return commit(S.queue[0]);
        return S.handsFree ? listen('value') : render();
      case 'no':
        return S.queue[0] ? rejectHead() : missed('value', text);
      case 'repeat':
        return S.queue.length ? askConfirm() : sayThenListen(L.naturalPrompt(S.field), 'value');
      case 'stop':
        return pause('Paused. Your place is kept.');
      case 'question':
        return sayThenListen(r.say || 'Sorry, say that again?', mode === 'confirm' && S.queue.length ? 'confirm' : 'value');
      default:
        return mode === 'confirm' ? unclearConfirm() : missed('value', text);
    }
  }

  function handleConfirmLocal(alts, via) {
    const p = S.queue[0];
    let r = { intent: 'unclear' }, heard = alts[0] || '';
    for (const a of alts) { const x = L.parseConfirm(a, p); if (x.intent !== 'unclear') { r = x; heard = a; break; } }
    S.heard = heard;
    switch (r.intent) {
      case 'yes': return commit(p);
      case 'correct':
        S.queue[0] = Object.assign({}, p, { id: uid(), value: r.value, heard, via, note: null });
        S.unclear = 0; return askConfirm();
      case 'no':
        return rejectHead();
      case 'named': {
        const fresh = r.items.map((it) => ({ id: uid(), openingId: p.openingId, mode: p.mode, field: it.field, value: it.value, heard, via }));
        const head = fresh.find((f) => f.field === p.field) ? [] : [p];
        const rest = S.queue.slice(1).filter((q) => !fresh.some((f) => f.field === q.field));
        S.queue = head.concat(fresh, rest);
        return askConfirm();
      }
      case 'command': return command(r.command);
      default:
        return unclearConfirm();
    }
  }

  function commit(p) {
    if (S.queue[0] !== p) return;                 // stale
    const hit = findOpening(p.openingId);
    if (!hit) { S.queue.shift(); return pause('That opening was removed. Nothing saved.'); }
    const before = JSON.stringify(db);            // rollback copy
    const prev = L.confirmedValue(hit.o.values, p.field);
    try {
      hit.o.values = L.confirmValue(hit.o.values, p.field, p.value, { via: p.via, heard: String(p.heard || '').slice(0, 120) });
    } catch (e) { S.queue.shift(); return pause('That value could not be used. Nothing saved.'); }
    hit.s.history.push({ t: Date.now(), openingId: hit.o.id, field: p.field, value: p.value, prev, via: p.via });
    const bead = L.PIECES.find((x) => x.from === p.field);
    if (bead && hit.o.cuts && hit.o.cuts[bead.piece] && prev !== p.value) { hit.o.cuts = Object.assign({}, hit.o.cuts); delete hit.o.cuts[bead.piece]; }
    hit.s.updatedAt = Date.now();
    if (!Store.save(db)) {
      db = JSON.parse(before);                    // saved value is untouched
      S.epoch++; abortEar(); S.handsFree = false; S.phase = 'confirm';
      S.error = 'Save failed — nothing changed and I have not moved on. Storage may be full or private browsing is on. Download a backup, then press Yes again.';
      render(); speak('Save failed. Not moving on.');
      return;
    }
    storageOk = true;
    S.queue.shift(); S.unclear = 0; S.misses = 0; S.error = '';
    toast(label(p.field) + ' saved: ' + L.fmt(p.value) + ' mm');
    if (S.queue.length) return askConfirm();
    return advance(true);
  }

  async function advance(saved) {
    const op = opening();
    const next = L.nextUnconfirmed(op.values, S.field, modeOf(op));
    if (!next) {
      S.phase = 'idle'; render();
      const w = L.workshop(op.values, modeOf(op));
      const ep = S.epoch;
      if (saved) await speak((cloudOn() ? L.naturalAck() + ' ' : '') + op.label + ' done. Workshop size ' + (cloudOn() ? L.builderSay : L.sayNumber)(w.width.value) + ' by ' + (cloudOn() ? L.builderSay : L.sayNumber)(w.height.value) + '. Say cut it, or next window.');
      if (ep !== S.epoch) return;
      S.status = op.label + ' done. Say “cut it” or “next window”.';
      if (S.handsFree && saved && canHear()) { listen('value'); return; }
      S.handsFree = false; S.phase = 'idle'; render();
      return;
    }
    S.field = next;
    if (S.handsFree && offerLast(next)) { const ep = S.epoch; if (saved) await speak(cloudOn() ? L.naturalAck() : 'Saved.'); if (ep === S.epoch) askConfirm(); return; }
    render();
    if (S.handsFree) {
      if (cloudOn()) return sayThenListen((saved ? L.naturalAck() + ' ' : '') + L.naturalPrompt(next), 'value');
      return sayThenListen((saved ? 'Saved. ' : '') + label(next) + '.', 'value');
    }
    S.phase = 'idle'; render();
  }

  // Allowance: offer the value confirmed on the last opening. It still needs a yes.
  function lastAllowance(field) {
    if (field !== 'aW' && field !== 'aH') return null;
    const s = survey(), op = opening();
    if (L.confirmedValue(op.values, field) !== null) return null;
    const h = s.history.slice().reverse().find((x) => x.field === field && x.openingId !== op.id && findOpening(x.openingId));
    return h ? h.value : null;
  }
  function offerLast(field) {
    const v = lastAllowance(field);
    if (v === null || S.queue.length) return false;
    S.queue = [{ id: uid(), openingId: opening().id, mode: modeOf(opening()), field, value: v, heard: '', via: 'same as last', note: 'same as last' }];
    return true;
  }

  function command(c) {
    if (c === 'pause') return pause('Paused. Your place is kept.');
    if (c === 'repeat') return S.queue.length ? askConfirm() : sayThenListen(label(S.field) + '?', 'value');
    if (c === 'skip' || c === 'back') {
      const ks = keysOf(opening()), idx = ks.indexOf(S.field);
      const to = c === 'skip' ? (idx + 1) % ks.length : (idx + ks.length - 1) % ks.length;
      S.queue = S.queue.filter((q) => q.field !== S.field);
      S.field = ks[to];
      if (S.queue.length) return askConfirm();
      return sayThenListen(label(S.field) + '.', 'value');
    }
  }


  /* ---------------- saw mode ---------------- */
  const sawItems = () => L.cutList(survey().openings);
  function sawCurrent() {
    const items = sawItems();
    let cur = items.find((x) => x.key === S.sawKey && x.length !== null);
    if (!cur) cur = items.find((x) => !x.cut && x.length !== null) || items.find((x) => x.length !== null) || null;
    S.sawKey = cur ? cur.key : null;
    return cur;
  }
  function sawFindNext(fromKey, wantUncut) {
    const items = sawItems().filter((x) => x.length !== null);
    const i = items.findIndex((x) => x.key === fromKey);
    for (let k = 1; k <= items.length; k++) { const it = items[(i + k) % items.length]; if (!wantUncut || !it.cut) return it; }
    return null;
  }
  function keepAwake() {
    try { if (navigator.wakeLock && !S.wake) navigator.wakeLock.request('screen').then((w) => { S.wake = w; w.addEventListener('release', () => { S.wake = null; }); }).catch(() => {}); } catch (e) { /* ignore */ }
  }
  function startSaw(openingId, speakIt) {
    S.epoch++; abortEar(); hush();
    S.view = 'saw'; S.queue = [];
    const items = sawItems().filter((x) => x.length !== null);
    const first = items.find((x) => x.openingId === openingId && !x.cut) || items.find((x) => !x.cut) || items[0];
    S.sawKey = first ? first.key : null;
    history.replaceState(null, '', '#cut');
    render();
    if (speakIt && S.handsFree) sawSay();
  }
  async function sawSay(prefix) {
    const cur = sawCurrent();
    S.sawRead = true;
    const ep = S.epoch;
    if (!cur) { render(); await speak('Nothing to cut yet. Measure a window first.'); if (ep === S.epoch) { S.phase = 'idle'; render(); } return; }
    render();
    await speak((prefix || '') + L.sawSpeech(cur));
    if (ep !== S.epoch) return;
    if (S.handsFree && canHear()) listen('saw'); else { S.phase = 'idle'; render(); }
  }
  function sawMicTap() {
    unlockAudio(); keepAwake();
    if (S.phase !== 'idle' && S.phase !== 'confirm') return pause('Stopped. Your place is kept.');
    if (!canHear()) { sawSay(); return; }
    S.error = ''; S.handsFree = true; S.misses = 0;
    if (!S.sawRead) return sawSay();
    listen('saw');
  }
  function markCut(item, on) {
    const hit = findOpening(item.openingId); if (!hit) return false;
    return change(() => {
      hit.o.cuts = Object.assign({}, hit.o.cuts);
      if (on) hit.o.cuts[item.piece] = Date.now(); else delete hit.o.cuts[item.piece];
    }, 'Could not save the tick — nothing changed. Storage full?');
  }
  function sawCutNext() {
    const cur = sawCurrent(); if (!cur) return;
    if (!markCut(cur, true)) { S.handsFree = false; S.phase = 'idle'; render(); speak('Not saved.'); return; }
    S.sawUndo.push(cur.key);
    const next = sawFindNext(cur.key, true);
    if (!next) { S.sawKey = cur.key; render(); return sayEnd('All staff beads cut.'); }
    S.sawKey = next.key;
    const sameWin = next.openingId === cur.openingId;
    sawSay(sameWin ? '' : 'Next window. ');
  }
  async function sayEnd(text) {
    const ep = S.epoch; render(); await speak(text);
    if (ep === S.epoch) { S.handsFree = false; S.phase = 'idle'; S.status = text; render(); }
  }
  function sawBack() {
    const key = S.sawUndo.pop();
    const items = sawItems();
    if (key) { const it = items.find((x) => x.key === key); if (it && markCut(it, false)) { S.sawKey = key; return sawSay('Back. '); } }
    const list = items.filter((x) => x.length !== null), i = list.findIndex((x) => x.key === S.sawKey);
    if (i > 0) S.sawKey = list[i - 1].key;
    return sawSay('Back. ');
  }
  function sawMissed(heard) {
    S.misses++;
    S.status = heard ? 'Didn’t understand “' + heard.slice(0, 40) + '”.' : '';
    if (S.handsFree && S.misses < 4) { listen('saw'); return; }   // keep listening quietly while you cut
    pause('Stopped listening. Tap the mic when you need me.');
  }
  function handleSaw(alts) {
    const s = survey();
    const wins = s.openings.map((o, index) => ({ label: o.label, index }));
    let r = { cmd: 'none' };
    for (const a of alts) { const x = L.parseSaw(a, wins); if (x.cmd !== 'none') { r = x; S.heard = a; break; } }
    if (r.cmd === 'none') { S.heard = alts[0] || ''; return sawMissed(S.heard); }
    S.misses = 0;
    const cur = sawCurrent();
    switch (r.cmd) {
      case 'repeat': return sawSay();
      case 'cut': return sawCutNext();
      case 'back': return sawBack();
      case 'skip': { const n = cur && sawFindNext(cur.key, true); if (n) S.sawKey = n.key; return sawSay(); }
      case 'stop': return pause('Stopped. Your place is kept.');
      case 'measure': { if (cur) { db.current.openingId = cur.openingId; } S.view = 'measure'; history.replaceState(null, '', '#measure'); const o = opening(); if (isComplete(o)) return nextWindow(); switchOpening(o.id); return sayThenListen(o.label + '. ' + label(S.field) + '.', 'value'); }
      case 'nextWindow': {
        const items = sawItems().filter((x) => x.length !== null && !x.cut);
        const n = items.find((x) => cur && x.openingIndex > cur.openingIndex) || items[0];
        if (!n) return sayEnd('All staff beads cut.');
        S.sawKey = n.key; return sawSay();
      }
      case 'left': {
        const items = sawItems(), todo = items.filter((x) => x.length !== null && !x.cut);
        const wnames = [...new Set(todo.map((x) => x.windowLabel))];
        const missing = [...new Set(items.filter((x) => x.length === null).map((x) => x.windowLabel))];
        const t = todo.length ? `${todo.length} piece${todo.length === 1 ? '' : 's'} left: ${wnames.join(', ')}.` : 'Nothing left to cut.';
        return speakThenSaw(t + (missing.length ? ' Not measured yet: ' + missing.join(', ') + '.' : ''));
      }
      case 'which': return speakThenSaw(cur ? cur.windowLabel + ', ' + cur.label.toLowerCase() + '.' : 'No window yet.');
      case 'piece': {
        const winIdx = r.window !== null ? r.window : (cur ? cur.openingIndex : 0);
        const o = s.openings[winIdx];
        if (!o) return speakThenSaw('I can’t find that window.');
        const its = sawItems().filter((x) => x.openingIndex === winIdx);
        let piece = r.piece;
        if (piece === 'side') { const l = its.find((x) => x.piece === 'left'); piece = l && !l.cut ? 'left' : 'right'; }
        const it = piece ? its.find((x) => x.piece === piece) : (its.find((x) => !x.cut && x.length !== null) || its[0]);
        if (!it) return speakThenSaw('No staff beads for ' + o.label + '.');
        if (it.length === null) return speakThenSaw(o.label + ', ' + it.label.toLowerCase() + ' is not measured yet.');
        S.sawKey = it.key; return sawSay();
      }
    }
  }
  async function speakThenSaw(t) {
    const ep = S.epoch; await speak(t);
    if (ep !== S.epoch) return;
    if (S.handsFree) listen('saw'); else { S.phase = 'idle'; render(); }
  }
  function renderSaw() {
    const items = sawItems(), cur = sawCurrent();
    const done = items.filter((x) => x.cut && x.length !== null).length, total = items.filter((x) => x.length !== null).length;
    $('sawWin').textContent = cur ? cur.windowLabel : 'No windows measured';
    $('sawProg').textContent = total ? `${done} of ${total} cut` : '';
    $('sawPiece').textContent = cur ? cur.label : 'Measure a window first';
    const len = $('sawLen');
    len.textContent = cur ? L.fmt(cur.length) : '—';
    len.className = 'saw-len num' + (cur && cur.cut ? ' done' : '');
    $('sawNote').textContent = cur ? (cur.cut ? 'Already cut · ' : '') + 'Mitre both ends · long point' : '';
    const on = S.phase !== 'idle' && S.phase !== 'confirm';
    $('sawStatus').className = 'status ' + (S.phase.startsWith('listening') ? 'listening' : S.phase === 'speaking' ? 'speaking' : '');
    $('sawStatusText').textContent = S.phase === 'listening-saw' ? 'Listening… again, next, back or a piece' : S.phase === 'speaking' ? 'Speaking…' : (S.status || 'Tap the mic — it reads the piece, then listens');
    const h = $('sawHeard');
    if (S.heard) { h.innerHTML = 'Heard <q></q>'; h.querySelector('q').textContent = S.heard; } else h.textContent = 'What I hear shows here.';
    const mic = $('sawMic');
    mic.setAttribute('aria-pressed', String(on)); mic.setAttribute('aria-label', on ? 'Stop listening' : 'Start listening');
    $('sawMicLabel').textContent = on ? 'Tap to stop' : 'Tap to speak';
    $('sawCut').disabled = !cur;
    let lastWin = null, html = '';
    items.forEach((x) => {
      if (x.openingId !== lastWin) { html += `<li><h4>${esc(x.windowLabel)}</h4></li>`; lastWin = x.openingId; }
      const cls = [x.cut ? 'cut' : '', cur && x.key === cur.key ? 'cur' : '', x.length === null ? 'miss' : ''].join(' ');
      html += `<li class="${cls}"><button data-key="${esc(x.key)}" ${x.length === null ? 'disabled' : ''}><span>${esc(x.label)}${x.cut ? ' · cut' : ''}</span><b>${x.length === null ? 'not measured' : L.fmt(x.length)}</b></button></li>`;
    });
    $('cutList').innerHTML = html || '<li class="empty-note">No windows yet.</li>';
  }


  /* ---------------- voice test: logs what the mic really does ---------------- */
  function voiceTest(n) {
    S.epoch++; abortEar(); hush(); S.handsFree = false; S.phase = 'idle';
    const out = $('vtLog'), t0 = performance.now();
    const lines = [`Test ${n} · ${IOS ? 'iOS' : 'not iOS'} · ${navigator.userAgent.replace(/^.*?\(([^)]*)\).*?(Version\/[\d.]+)?.*$/, '$1 $2')}`];
    const log = (m) => { lines.push(`${String(Math.round(performance.now() - t0)).padStart(5)} ms  ${m}`); out.textContent = lines.join('\n'); };
    if (!SR) { log('No speech recognition in this browser'); return; }
    const mk = (continuous) => {
      const r = new SR(); r.lang = db.settings.lang; r.interimResults = true; r.continuous = continuous; r.maxAlternatives = 3;
      ['start', 'audiostart', 'soundstart', 'speechstart', 'speechend', 'soundend', 'audioend', 'nomatch'].forEach((e) => { r['on' + e] = () => log(e); });
      r.onresult = (e) => { const res = e.results[e.results.length - 1]; log(`result${res.isFinal ? ' FINAL' : ''}: "${res[0].transcript}"`); };
      r.onerror = (e) => log('ERROR ' + e.error + (e.message ? ' ' + e.message : ''));
      r.onend = () => log('end');
      return r;
    };
    const say = (text) => new Promise((res) => {
      if (!window.speechSynthesis) { log('no speech output'); res(); return; }
      const u = new SpeechSynthesisUtterance(text); u.lang = db.settings.lang; if (voice) u.voice = voice;
      u.onstart = () => log('phone starts speaking'); u.onend = () => { log('phone stops speaking'); res(); };
      u.onerror = (e) => { log('speak error ' + e.error); res(); };
      speechSynthesis.speak(u); setTimeout(res, 6000);
    });
    const stopLater = (r, ms) => setTimeout(() => { try { r.stop(); log('(test stops mic)'); } catch (e) { /* */ } }, ms);
    if (n === 1) { const r = mk(false); log('mic start (from tap) — say YES'); try { r.start(); } catch (e) { log('start threw ' + e.message); } stopLater(r, 7000); }
    if (n === 2) {
      unlockAudio();
      say('Top width, 1200 millimetres. Correct?').then(() => setTimeout(() => {
        const r = mk(false); log('mic start (after speaking, no tap) — say YES');
        try { r.start(); } catch (e) { log('start threw ' + e.message); }
        stopLater(r, 7000);
      }, AFTER_SPEECH_MS));
    }
    if (n === 4) {
      // keep a live microphone stream open the whole time, so iOS keeps the mic route while speaking
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { log('no getUserMedia'); return; }
      navigator.mediaDevices.getUserMedia({ audio: true }).then((stream) => {
        log('mic stream held on');
        say('Top width, 1200 millimetres. Correct?').then(() => setTimeout(() => {
          const r = mk(false); log('mic start (after speaking, stream held) — say YES');
          try { r.start(); } catch (e) { log('start threw ' + e.message); }
          setTimeout(() => { try { r.stop(); } catch (e) { /* */ } stream.getTracks().forEach((t) => t.stop()); log('(test stops mic + stream)'); }, 7000);
        }, AFTER_SPEECH_MS));
      }).catch((e) => log('mic stream refused: ' + e.name));
    }
    if (n === 5) {
      // ordinary sound instead of the speaking voice: does any sound break the mic, or only speech?
      try {
        const ac = new (window.AudioContext || window.webkitAudioContext)();
        const o = ac.createOscillator(), g = ac.createGain();
        o.frequency.value = 880; g.gain.value = 0.25; o.connect(g); g.connect(ac.destination);
        o.start(); log('beep'); o.stop(ac.currentTime + 0.35);
        o.onended = () => setTimeout(() => {
          const r = mk(false); log('mic start (after beep, no tap) — say YES');
          try { r.start(); } catch (e) { log('start threw ' + e.message); }
          stopLater(r, 7000); setTimeout(() => ac.close(), 8000);
        }, 300);
      } catch (e) { log('beep failed ' + e.message); }
    }
    if (n === 6) {
      const r1 = mk(false); log('mic start (from tap) — say ONE THOUSAND');
      try { r1.start(); } catch (e) { log('start threw ' + e.message); }
      const prevEnd = r1.onend;
      r1.onend = () => { prevEnd(); setTimeout(() => {
        const r2 = mk(false); log('second mic start on its own (no tap, no sound) — say YES');
        try { r2.start(); } catch (e) { log('start threw ' + e.message); }
        stopLater(r2, 7000);
      }, 300); };
      stopLater(r1, 7000);
    }
    if (n === 7 || n === 8) {
      // Recording route (what Cloudflare needs): does the mic still pick up sound after the phone plays sound / speaks?
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { log('no getUserMedia'); return; }
      const AC = window.AudioContext || window.webkitAudioContext;
      const ac = new AC(); ac.resume();               // created during the tap so iOS lets it run
      navigator.mediaDevices.getUserMedia({ audio: true }).then(async (stream) => {
        const an = ac.createAnalyser(); an.fftSize = 1024; ac.createMediaStreamSource(stream).connect(an);
        const buf = new Float32Array(an.fftSize);
        const loudest = (ms) => new Promise((res) => {
          let m = 0; const until = performance.now() + ms;
          const iv = setInterval(() => {
            an.getFloatTimeDomainData(buf); let sum = 0; for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
            m = Math.max(m, Math.sqrt(sum / buf.length));
            if (performance.now() > until) { clearInterval(iv); res(Math.round(m * 1000)); }
          }, 50);
        });
        log('recording on — say ONE THOUSAND now');
        const before = await loudest(3500); log('loudest before: ' + before);
        if (n === 7) {
          const o = ac.createOscillator(), g = ac.createGain(); o.frequency.value = 660; g.gain.value = 0.3;
          o.connect(g); g.connect(ac.destination); o.start(); o.stop(ac.currentTime + 0.8); log('phone plays a sound');
          await new Promise((r) => setTimeout(r, 900));
        } else {
          await say('Top width, 1200 millimetres. Correct?');
        }
        log('— say YES now —');
        const after = await loudest(4000); log('loudest after: ' + after);
        log(after >= Math.max(8, before * 0.25) ? 'RESULT: recording still hears you — GOOD' : 'RESULT: recording deaf after sound — BAD');
        stream.getTracks().forEach((t) => t.stop()); ac.close();
      }).catch((e) => log('mic refused: ' + e.name));
    }
    if (n === 3) {
      const r = mk(true); log('mic start continuous (from tap)');
      try { r.start(); } catch (e) { log('start threw ' + e.message); }
      setTimeout(() => say('Top width, 1200 millimetres. Correct? Say yes now.').then(() => log('— say YES now —')), 800);
      stopLater(r, 12000);
    }
  }

  /* ---------------- user actions ---------------- */
  function micTap() {
    unlockAudio();
    if (S.phase.startsWith('listening') || S.phase === 'speaking' || S.phase === 'thinking') return pause('Stopped. Your place is kept.');
    if (!canHear()) { if (!SR && !S.micBlocked) S.error = 'Voice recognition is not available in this browser. Type the number, or use the microphone on the keyboard.'; render(); return; }
    S.error = ''; S.handsFree = true; S.misses = 0; S.unclear = 0;
    if (S.queue.length) {                          // resume: ask the waiting value again
      if (S.phase === 'confirm' && !db.settings.auto) return askConfirm();
      return listen('confirm');
    }
    if (offerLast(S.field)) return askConfirm();
    listen('value');
  }
  function goField(k) {
    S.epoch++; abortEar(); hush();
    const dropped = S.queue.length;
    S.queue = []; S.handsFree = false; S.phase = 'idle'; S.field = k; S.heard = '';
    S.status = dropped ? 'Unconfirmed value dropped (it was never saved).' : '';
    render();
  }
  function goOpening(id) {
    S.epoch++; abortEar(); hush();
    S.queue = []; S.handsFree = false; S.phase = 'idle'; S.heard = ''; S.status = '';
    db.current.openingId = id;
    S.field = L.nextUnconfirmed(opening().values, null, modeOf(opening())) || keysOf(opening())[0];
    persist(); render();
  }
  function setMode(m) {
    const op = opening();
    if (modeOf(op) === m) return;
    S.epoch++; abortEar(); hush(); S.queue = []; S.handsFree = false; S.phase = 'idle'; S.heard = '';
    if (!change(() => { op.mode = m; db.settings.mode = m; })) return;
    S.field = L.nextUnconfirmed(op.values, null, m) || L.keysFor(m)[0];
    S.status = m === 'quick' ? 'Quick: 2 widths, 2 heights.' : 'Full check: 3 widths, 3 heights.';
    render();
  }
  function persist() {
    const ok = Store.save(db);
    storageOk = ok;
    if (!ok) { S.error = 'Could not save to this iPad. Download a backup now.'; render(); }
    return ok;
  }

  /* ---------------- rendering ---------------- */
  function render() {
    const saw = S.view === 'saw';
    $('saw').hidden = !saw; document.querySelector('main').hidden = saw; $('openings').hidden = saw;
    $('tabMeasure').setAttribute('aria-selected', String(!saw)); $('tabCut').setAttribute('aria-selected', String(saw));
    if (saw) { renderSaw(); $('surveyName').textContent = survey().name; return; }
    const s = survey(), op = opening(), vals = op.values;
    $('surveyName').textContent = s.name;
    $('openings').innerHTML = s.openings.map((o) => {
      const ks = keysOf(o), n = ks.filter((k) => L.confirmedValue(o.values, k) !== null).length;
      return `<button data-op="${esc(o.id)}" aria-current="${o.id === op.id}">${esc(o.label)} <small>${esc(L.CONTEXTS[o.context].label)} · ${n}/${ks.length}</small></button>`;
    }).join('') + '<button data-op="__add">+ Add</button>';
    $('ctxChip').textContent = L.CONTEXTS[op.context].label + (op.kind === 'door' ? ' · door' : ' · window');
    $('opLabel').textContent = op.label;
    const ks = keysOf(op), mode = modeOf(op);
    const done = ks.filter((k) => L.confirmedValue(vals, k) !== null).length;
    $('prog').textContent = done + ' of ' + ks.length + ' confirmed';
    $('modeQuick').setAttribute('aria-pressed', String(mode === 'quick'));
    $('modeFull').setAttribute('aria-pressed', String(mode === 'full'));
    if (!ks.includes(S.field)) S.field = L.nextUnconfirmed(vals, null, mode) || ks[0];

    const pend = S.queue[0];
    $('pills').style.gridTemplateColumns = `repeat(${innerWidth < 560 ? (ks.length === 8 ? 4 : 3) : ks.length},minmax(0,1fr))`;
    $('pills').innerHTML = ks.map((k) => L.FIELD[k]).map((f, i) => {
      const v = L.confirmedValue(vals, f.key);
      const q = S.queue.find((x) => x.field === f.key);
      const cls = ['pill', v !== null ? 'done' : '', q ? 'pend' : '', (i === 3 || i === 6) ? '' : ''].join(' ');
      return `<button class="${cls}" data-field="${f.key}" aria-current="${f.key === S.field}" aria-label="${esc(f.label)}"><small>${esc(f.short)}</small><b>${q ? L.fmt(q.value) + '?' : L.fmt(v)}</b></button>`;
    }).join('');

    $('fieldName').textContent = label(S.field);
    const big = $('bigValue'), saved = L.confirmedValue(vals, S.field);
    const mine = pend && pend.field === S.field ? pend : null;
    if (mine) { big.className = 'big num pending'; big.innerHTML = `${L.fmt(mine.value)}<span class="unit">mm?</span>`; }
    else if (saved !== null) { big.className = 'big num'; big.innerHTML = `${L.fmt(saved)}<span class="unit">mm</span>`; }
    else { big.className = 'big num empty'; big.innerHTML = '—'; }
    let sub = '';
    if (mine) sub = saved !== null ? `Not saved yet. ${L.fmt(saved)} mm stays saved until you say yes.` : 'Not saved yet — say yes or tap Yes, save.';
    else if (saved !== null) sub = 'Saved. Say a new number to change it.';
    else sub = 'Not measured yet.';
    if (mine && L.unusual(mine.field, mine.value)) sub = 'Unusual size — check it. ' + sub;
    if (mine && mine.note) sub = 'Same as the last opening. ' + sub;
    if (!mine && saved === null && lastAllowance(S.field) !== null) sub = `Last opening used ${L.fmt(lastAllowance(S.field))} mm — tap the mic and say yes to use it again.`;
    $('sub').textContent = sub;

    const st = $('status'), stT = $('statusText');
    st.className = 'status ' + (S.phase.startsWith('listening') ? 'listening' : S.phase === 'speaking' ? 'speaking' : '');
    const phaseText = {
      'listening-value': 'Listening… say ' + label(S.field).toLowerCase(),
      'listening-confirm': 'Listening… say YES or NO now',
      'listening-name': 'Listening… room name?',
      thinking: 'Checking what you said…',
      speaking: 'Reading back…',
      confirm: 'Correct? Say yes or no, or tap.',
      idle: canHear() ? 'Tap the mic and say the measurement' : 'Type the measurement'
    }[S.phase];
    stT.textContent = S.status && (S.phase === 'idle' || S.phase === 'confirm' || S.phase.startsWith('listening')) ? S.status : phaseText;
    renderHeard(false);
    $('err').hidden = !S.error; $('errText').textContent = S.error;

    const mic = $('mic'), on = S.phase !== 'idle' && S.phase !== 'confirm';
    mic.setAttribute('aria-pressed', String(on));
    mic.setAttribute('aria-label', on ? 'Stop listening' : 'Start listening');
    keepAwakeIfNeeded(on);
    mic.disabled = !canHear();
    $('micLabel').textContent = !canHear() ? 'Voice off' : on ? 'Tap to stop' : (S.queue.length ? 'Tap to answer' : 'Tap to speak');
    $('yesBtn').disabled = !pend; $('noBtn').disabled = !pend;
    $('queue').textContent = S.queue.length > 1 ? 'Also to check: ' + S.queue.slice(1).map((q) => L.FIELD[q.field].short + ' ' + L.fmt(q.value)).join(' · ') : '';

    $('drawing').innerHTML = drawing(op, { current: S.field, queue: S.queue });
    $('drawNote').textContent = L.CONTEXTS[op.context].note;
    renderWorkshop(op);
    renderHistory(s, op);
  }
  function keepAwakeIfNeeded(on) { if (on) keepAwake(); }
  function renderHeard(live) {
    if (S.view === 'saw') { renderSaw(); return; }
    const h = $('heard');
    if (!S.heard) { h.innerHTML = '<span style="opacity:.7">What I hear shows here.</span>'; return; }
    h.innerHTML = (live ? 'Hearing ' : 'Heard ') + '<q></q>';
    h.querySelector('q').textContent = S.heard;
  }
  function renderWorkshop(op) {
    const w = L.workshop(op.values, modeOf(op));
    const el = $('wsValue');
    el.className = 'ws num' + (w.width.ok && w.height.ok ? '' : ' incomplete');
    el.innerHTML = `${w.width.ok ? L.fmt(w.width.value) : '—'} × ${w.height.ok ? L.fmt(w.height.value) : '—'}<span class="unit">mm</span>`;
    $('wsCtx').textContent = L.CONTEXTS[op.context].label.toLowerCase() + ' · ' + op.label;
    const row = (name, side, allowKey) => {
      if (side.ok) return `<li>${name}: smallest <b>${L.fmt(side.min)}</b> (${esc(L.FIELD[side.minKey].short.toLowerCase())}) − allowance <b>${L.fmt(side.allowance)}</b> = <b>${L.fmt(side.value)}</b></li>`;
      return `<li>${name}: waiting for ${side.missing.map((k) => esc(label(k).toLowerCase())).join(', ')}</li>`;
    };
    let html = row('Width', w.width) + row('Height', w.height);
    if (w.width.spread !== null && w.width.spread > 6) html += `<li class="warn">Widths differ by ${L.fmt(w.width.spread)} mm — check for bow or out of square.</li>`;
    if (w.height.spread !== null && w.height.spread > 6) html += `<li class="warn">Heights differ by ${L.fmt(w.height.spread)} mm — check the head and cill.</li>`;
    $('wsCalc').innerHTML = html;
  }
  function renderHistory(s, op) {
    const items = s.history.filter((h) => h.openingId === op.id).slice(-15).reverse();
    $('hist').innerHTML = items.length ? items.map((h) => {
      const t = new Date(h.t).toLocaleTimeString('en-IE', { hour: '2-digit', minute: '2-digit' });
      return `<li><time>${esc(t)}</time><span>${esc(label(h.field))} <b class="num">${L.fmt(h.value)}</b>${h.prev !== null && h.prev !== undefined ? ` <span class="via">was ${L.fmt(h.prev)}</span>` : ''}</span><span class="via">${esc(h.via || '')}</span></li>`;
    }).join('') : '<li class="empty-note">Nothing confirmed yet.</li>';
  }

  /* ---------------- drawing ---------------- */
  function drawing(op, opt) {
    const door = op.kind === 'door';
    const R = door ? { x: 100, y: 22, w: 160, h: 336 } : { x: 46, y: 40, w: 268, h: 300 };
    const vals = op.values, cur = opt && opt.current, queue = (opt && opt.queue) || [];
    const ink = 'var(--ink)', tape = '#c79f00', mute = 'var(--line)';
    const st = (k) => {
      const q = queue.find((x) => x.field === k), v = L.confirmedValue(vals, k);
      const color = k === cur ? tape : v !== null ? ink : 'var(--mute)';
      const text = q ? L.fmt(q.value) + '?' : v !== null ? L.fmt(v) : L.FIELD[k].short;
      return { color, text, wdt: k === cur ? 3.5 : v !== null ? 2 : 1.4, dash: v === null && k !== cur ? '5 5' : '' };
    };
    const lbl = (x, y, s, rot) => `<text x="${x}" y="${y}" ${rot ? `transform="rotate(-90 ${x} ${y})"` : ''} text-anchor="middle" dominant-baseline="central" font-family="Barlow Condensed, sans-serif" font-weight="700" font-size="${s.text.length > 6 ? 15 : 18}" fill="${s.color}" stroke="var(--paper)" stroke-width="7" paint-order="stroke">${esc(s.text)}</text>`;
    let g = '';
    g += `<defs><marker id="ar" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="11" markerHeight="11" markerUnits="userSpaceOnUse" orient="auto-start-reverse"><path d="M0 1L9 5L0 9z" fill="context-stroke"/></marker></defs>`;
    g += `<rect x="${R.x}" y="${R.y}" width="${R.w}" height="${R.h}" fill="none" stroke="${ink}" stroke-width="3" rx="2"/>`;
    g += `<rect x="${R.x + 12}" y="${R.y + 12}" width="${R.w - 24}" height="${R.h - 24}" fill="${door ? 'none' : 'color-mix(in srgb, var(--teal) 6%, transparent)'}" stroke="${mute}" stroke-width="1.5"/>`;
    if (door) g += `<circle cx="${R.x + R.w - 26}" cy="${R.y + R.h * 0.55}" r="5" fill="none" stroke="${mute}" stroke-width="2"/>`;
    const quick = modeOf(op) === 'quick';
    const ws = quick ? [['wTop', 0.13], ['wBot', 0.87]] : [['wTop', 0.13], ['wMid', 0.5], ['wBot', 0.87]];
    ws.forEach(([k, f]) => {
      const y = R.y + R.h * f, s = st(k);
      g += `<line x1="${R.x + 4}" y1="${y}" x2="${R.x + R.w - 4}" y2="${y}" stroke="${s.color}" stroke-width="${s.wdt}" ${s.dash ? `stroke-dasharray="${s.dash}"` : ''} marker-start="url(#ar)" marker-end="url(#ar)"/>`;
    });
    const hs = quick ? [['hL', 0.13, 0.5], ['hR', 0.87, 0.5]] : [['hL', 0.13, 0.31], ['hC', 0.5, 0.69], ['hR', 0.87, 0.31]];
    hs.forEach(([k, f]) => {
      const x = R.x + R.w * f, s = st(k);
      g += `<line x1="${x}" y1="${R.y + 4}" x2="${x}" y2="${R.y + R.h - 4}" stroke="${s.color}" stroke-width="${s.wdt}" ${s.dash ? `stroke-dasharray="${s.dash}"` : ''} marker-start="url(#ar)" marker-end="url(#ar)"/>`;
    });
    ws.forEach(([k, f]) => { g += lbl(R.x + R.w * (k === 'wMid' ? 0.31 : 0.5), R.y + R.h * f, st(k), false); });
    hs.forEach(([k, f, fy]) => { g += lbl(R.x + R.w * f, R.y + R.h * fy, st(k), true); });
    return g;
  }

  /* ---------------- drawer: openings, surveys, backups, settings ---------------- */
  function openDrawer() { S.epoch++; abortEar(); hush(); S.handsFree = false; S.phase = S.queue.length ? 'confirm' : 'idle'; fillDrawer(); $('scrim').hidden = false; render(); }
  function closeDrawer() { $('scrim').hidden = true; render(); }
  function fillDrawer() {
    const s = survey(), op = opening();
    $('opName').value = op.label; $('opKind').value = op.kind; $('opCtx').value = op.context; $('opNotes').value = op.notes || '';
    const measured = Object.keys(op.values).length > 0;
    $('opCtx').disabled = measured;
    $('ctxNote').textContent = measured ? `Measured as ${L.CONTEXTS[op.context].label.toLowerCase()}. To measure the frame or leaf too, add a separate entry so the sizes never mix.` : L.CONTEXTS[op.context].note + '.';
    $('surveyList').innerHTML = db.surveys.slice().sort((a, b) => b.updatedAt - a.updatedAt).map((x) => `<li class="${x.id === s.id ? 'cur' : ''}"><span>${esc(x.name)}<br><small>${esc(x.address || '')} ${x.openings.length} openings · ${esc(new Date(x.updatedAt).toLocaleDateString('en-IE'))}</small></span><button class="btn" data-open="${esc(x.id)}">Open</button><button class="btn danger" data-del="${esc(x.id)}" aria-label="Delete ${esc(x.name)}">Delete</button></li>`).join('');
    $('svName').value = ''; $('svAddr').value = '';
    $('setLang').value = db.settings.lang; $('setRate').value = db.settings.rate; $('setVoice').checked = db.settings.voice; $('setAuto').checked = db.settings.auto; $('setIosSpeak').checked = !!db.settings.iosSpeak; $('iosRow').hidden = !IOS;
    const vs = englishVoices();
    $('setVoiceName').innerHTML = vs.length ? vs.map((v) => `<option value="${esc(v.voiceURI)}">${esc(v.name)} · ${esc(v.lang)}${quality(v) === 3 ? ' · Premium' : quality(v) === 2 ? ' · Enhanced' : ''}</option>`).join('') : '<option value="">Default voice</option>';
    if (voice) $('setVoiceName').value = voice.voiceURI;
    const best = vs[0] ? quality(vs[0]) : 0;
    $('voiceTip').textContent = best >= 2 ? '' : 'Only basic voices on this iPad — that is why it sounds robotic. Free fix: iPad Settings › Accessibility › Spoken Content (or Read & Speak) › Voices › English › tap a voice marked Premium or Enhanced (e.g. Serena, Daniel, Moira) and download it. Then close and reopen this app and pick it here.';
    $('voiceInfo').textContent = (SR ? 'Voice recognition: available (Safari sends audio to Apple’s free dictation service; needs signal). ' : 'Voice recognition: not available in this browser. ') + (window.speechSynthesis ? 'Read-back: built-in iPad voice, works offline.' : 'Read-back: not available.');
  }
  function ask(text) {
    return new Promise((resolve) => {
      $('modalText').textContent = text; $('modal').hidden = false;
      const done = (v) => { $('modal').hidden = true; $('modalYes').onclick = $('modalNo').onclick = null; resolve(v); };
      $('modalYes').onclick = () => done(true); $('modalNo').onclick = () => done(false);
    });
  }
  let toastT = null;
  function toast(t) { const el = $('toast'); el.textContent = t; el.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { el.hidden = true; }, 2200); }
  function change(fn, failMsg) {
    const before = JSON.stringify(db);
    fn();
    if (!Store.save(db)) { db = JSON.parse(before); S.error = failMsg || 'Could not save that change.'; render(); return false; }
    return true;
  }
  function backupJson() { return JSON.stringify({ app: 'measure-sitebook', version: 1, exportedAt: new Date().toISOString(), surveys: db.surveys }, null, 1); }
  function download() {
    try {
      const blob = new Blob([backupJson()], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = 'site-book-backup-' + new Date().toISOString().slice(0, 10) + '.json';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      toast('Backup ready — choose where to save it');
    } catch (e) { S.error = 'Download did not start. Use Copy backup and paste it into Notes.'; render(); }
  }
  function importBackup(text) {
    let obj; try { obj = JSON.parse(text); } catch (e) { S.error = 'That file is not a Site book backup.'; render(); return; }
    const r = L.validateBackup(obj);
    if (!r.ok) { S.error = 'Backup not restored: ' + r.errors.join('; '); render(); return; }
    let added = 0, same = 0;
    const ok = change(() => {
      r.surveys.forEach((sv) => {
        const existing = db.surveys.find((x) => x.id === sv.id);
        if (existing && JSON.stringify(existing.openings) === JSON.stringify(sv.openings)) { same++; return; }
        if (!sv.id || existing) { sv.id = uid(); if (existing) sv.name += ' (restored)'; }
        sv.openings.forEach((o) => { if (!o.id || findOpening(o.id)) o.id = uid(); });
        if (!sv.openings.length) sv.openings.push(newOpening(1));
        db.surveys.push(sv); added++;
      });
    }, 'Restore failed: not enough storage. Nothing changed.');
    if (ok) { toast(`Restored ${added} survey${added === 1 ? '' : 's'}${same ? `, ${same} already here` : ''}`); fillDrawer(); render(); }
  }
  function printSurvey() {
    const s = survey();
    const sheets = s.openings.map((o) => {
      const w = L.workshop(o.values, modeOf(o));
      const rows = keysOf(o).map((k) => L.FIELD[k]).map((f) => { const v = L.confirmedValue(o.values, f.key); return `<tr><td>${esc(f.label)}</td><td class="n">${v === null ? 'not confirmed' : L.fmt(v) + ' mm'}</td></tr>`; }).join('');
      const ws = (side) => side.ok ? L.fmt(side.value) : '—';
      return `<section class="psheet"><svg viewBox="0 0 360 380">${drawing(o, {})}</svg><div><h2>${esc(o.label)} — ${esc(L.CONTEXTS[o.context].label)} (${o.kind})</h2><table>${rows}<tr><th>Overall workshop size</th><th class="n" style="text-align:right">${ws(w.width)} × ${ws(w.height)} mm</th></tr></table>${o.notes ? `<p>${esc(o.notes)}</p>` : ''}<p style="font-size:11px">Smallest confirmed width/height minus its total allowance once. Overall size, not component cutting lengths.${w.width.ok && w.height.ok ? '' : ' INCOMPLETE — missing values.'}</p></div></section>`;
    }).join('');
    $('print').innerHTML = `<div class="phead"><h1>${esc(s.name)}</h1><div>${esc([s.address, new Date().toLocaleString('en-IE')].filter(Boolean).join(' · '))}</div></div>${sheets}`;
    closeDrawer();
    setTimeout(() => window.print(), 150);
  }

  /* ---------------- events ---------------- */
  $('mic').addEventListener('click', micTap);
  [1, 2, 3, 4, 5, 6, 7, 8].forEach((n) => $('vt' + n).addEventListener('click', () => voiceTest(n)));
  $('sawMic').addEventListener('click', sawMicTap);
  $('sawCut').addEventListener('click', () => { unlockAudio(); S.epoch++; abortEar(); hush(); sawCutNext(); });
  $('sawBack').addEventListener('click', () => { unlockAudio(); S.epoch++; abortEar(); hush(); sawBack(); });
  $('sawAgain').addEventListener('click', () => { unlockAudio(); S.epoch++; abortEar(); sawSay(); });
  $('sawSkip').addEventListener('click', () => { unlockAudio(); S.epoch++; abortEar(); hush(); const c = sawCurrent(); const n = c && sawFindNext(c.key, true); if (n) S.sawKey = n.key; sawSay(); });
  $('sawMeasure').addEventListener('click', () => { S.epoch++; abortEar(); hush(); S.handsFree = false; S.phase = 'idle'; S.view = 'measure'; history.replaceState(null, '', '#measure'); render(); });
  $('cutList').addEventListener('click', (e) => { const b = e.target.closest('[data-key]'); if (!b) return; unlockAudio(); S.epoch++; abortEar(); hush(); S.sawKey = b.dataset.key; S.handsFree = false; sawSay(); window.scrollTo({ top: 0, behavior: 'smooth' }); });
  $('tabMeasure').addEventListener('click', () => { S.epoch++; abortEar(); hush(); S.handsFree = false; S.phase = S.queue.length ? 'confirm' : 'idle'; S.view = 'measure'; history.replaceState(null, '', '#measure'); render(); });
  $('tabCut').addEventListener('click', () => { S.handsFree = false; startSaw(opening().id, false); });
  $('nextWinBtn').addEventListener('click', () => { unlockAudio(); S.epoch++; abortEar(); hush(); S.handsFree = false; nextWindow(); });
  $('cutItBtn').addEventListener('click', () => { startSaw(opening().id, false); });
  $('notNow').addEventListener('click', () => { $('start').hidden = true; });
  $('startBtn').addEventListener('click', () => { $('start').hidden = true; if (S.view === 'saw') sawMicTap(); else micTap(); });
  $('yesBtn').addEventListener('click', () => { unlockAudio(); S.epoch++; abortEar(); hush(); if (S.queue[0]) commit(S.queue[0]); });
  $('noBtn').addEventListener('click', () => {
    S.epoch++; abortEar(); hush();
    const p = S.queue.shift(); if (!p) return;
    S.field = p.field; S.handsFree = false; S.phase = S.queue.length ? 'confirm' : 'idle';
    S.status = 'Not saved. Say or type the right number.'; render(); $('typed').focus();
  });
  $('typedForm').addEventListener('submit', (e) => {
    e.preventDefault(); unlockAudio();
    const t = $('typed').value.trim(); if (!t) return;
    S.epoch++; abortEar(); hush(); S.handsFree = false;
    const u = L.parseUtterance(t, { field: S.field });
    if (!u.items.length) { S.status = 'No number in “' + t.slice(0, 30) + '”.'; render(); return; }
    $('typed').value = '';
    handleValue([t], 'typed');
  });
  $('repeatBtn').addEventListener('click', () => { unlockAudio(); S.epoch++; abortEar(); if (S.queue.length) askConfirm(); else speak(label(S.field) + '.').then(() => { S.phase = 'idle'; render(); }); });
  $('skipBtn').addEventListener('click', () => { const ks = keysOf(opening()), i = ks.indexOf(S.field); goField(ks[(i + 1) % ks.length]); });
  $('backBtn').addEventListener('click', () => { const ks = keysOf(opening()), i = ks.indexOf(S.field); goField(ks[(i + ks.length - 1) % ks.length]); });
  $('modeQuick').addEventListener('click', () => setMode('quick'));
  $('modeFull').addEventListener('click', () => setMode('full'));
  $('errClose').addEventListener('click', () => { S.error = ''; render(); });
  $('pills').addEventListener('click', (e) => { const b = e.target.closest('[data-field]'); if (b) goField(b.dataset.field); });
  $('openings').addEventListener('click', (e) => {
    const b = e.target.closest('[data-op]'); if (!b) return;
    if (b.dataset.op === '__add') { const s = survey(); const o = newOpening(s.openings.length + 1); if (change(() => s.openings.push(o))) goOpening(o.id); return; }
    goOpening(b.dataset.op);
  });
  $('surveyBtn').addEventListener('click', openDrawer);
  $('dClose').addEventListener('click', closeDrawer);
  $('scrim').addEventListener('click', (e) => { if (e.target === $('scrim')) closeDrawer(); });
  $('opName').addEventListener('change', () => { const v = $('opName').value.trim(); if (v) change(() => { opening().label = v; }); render(); });
  $('opKind').addEventListener('change', () => { change(() => { opening().kind = $('opKind').value; }); render(); });
  $('opCtx').addEventListener('change', () => { if (!Object.keys(opening().values).length) change(() => { opening().context = $('opCtx').value; }); fillDrawer(); render(); });
  $('opNotes').addEventListener('change', () => { change(() => { opening().notes = $('opNotes').value; }); });
  $('opAdd').addEventListener('click', () => { const s = survey(); const o = newOpening(s.openings.length + 1); if (change(() => s.openings.push(o))) { goOpening(o.id); fillDrawer(); } });
  $('opAddCtx').addEventListener('click', () => {
    const s = survey(), cur = opening();
    const nextCtx = cur.context === 'opening' ? 'frame' : cur.context === 'frame' ? (cur.kind === 'door' ? 'leaf' : 'opening') : 'opening';
    const o = newOpening(0, { label: cur.label, kind: cur.kind, context: nextCtx });
    if (change(() => s.openings.splice(s.openings.indexOf(cur) + 1, 0, o))) { goOpening(o.id); fillDrawer(); }
  });
  $('opDel').addEventListener('click', async () => {
    const s = survey(), o = opening();
    if (!(await ask(`Delete ${o.label} (${L.CONTEXTS[o.context].label.toLowerCase()})? Its measurements will be gone. This cannot be undone.`))) return;
    if (change(() => { s.openings = s.openings.filter((x) => x.id !== o.id); if (!s.openings.length) s.openings.push(newOpening(1)); db.current.openingId = s.openings[0].id; })) { goOpening(s.openings[0].id); fillDrawer(); }
  });
  $('svNew').addEventListener('click', () => {
    const s = newSurvey($('svName').value.trim(), $('svAddr').value.trim());
    if (change(() => { db.surveys.push(s); db.current = { surveyId: s.id, openingId: s.openings[0].id }; })) { goOpening(s.openings[0].id); fillDrawer(); }
  });
  $('surveyList').addEventListener('click', async (e) => {
    const o = e.target.closest('[data-open]'), d = e.target.closest('[data-del]');
    if (o) { const s = db.surveys.find((x) => x.id === o.dataset.open); db.current.surveyId = s.id; goOpening(s.openings[0].id); fillDrawer(); }
    if (d) {
      const s = db.surveys.find((x) => x.id === d.dataset.del);
      if (!(await ask(`Delete survey “${s.name}” and all its openings? This cannot be undone. Download a backup first if unsure.`))) return;
      if (change(() => {
        db.surveys = db.surveys.filter((x) => x.id !== s.id);
        if (!db.surveys.length) db.surveys.push(newSurvey());
        if (db.current.surveyId === s.id) db.current = { surveyId: db.surveys[0].id, openingId: db.surveys[0].openings[0].id };
      })) { goOpening(db.current.openingId); fillDrawer(); }
    }
  });
  $('pdfBtn').addEventListener('click', printSurvey);
  $('expBtn').addEventListener('click', download);
  $('copyBtn').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(backupJson()); toast('Backup copied — paste it into Notes or an email'); }
    catch (e) { S.error = 'Copy was blocked. Use Download backup instead.'; render(); }
  });
  $('impFile').addEventListener('change', (e) => {
    const f = e.target.files && e.target.files[0]; if (!f) return;
    const r = new FileReader(); r.onload = () => importBackup(String(r.result)); r.readAsText(f); e.target.value = '';
  });
  $('setLang').addEventListener('change', () => { change(() => { db.settings.lang = $('setLang').value; }); pickVoice(); });
  $('setRate').addEventListener('change', () => { change(() => { db.settings.rate = Number($('setRate').value); }); });
  $('setVoiceName').addEventListener('change', () => { change(() => { db.settings.voiceURI = $('setVoiceName').value; }); pickVoice(); });
  $('testVoice').addEventListener('click', () => {
    unlockAudio(); pickVoice();
    if (IOS && !cloudOn() && !db.settings.iosSpeak) { $('voiceTip').textContent = 'The iPhone’s own voice is off because on iOS 18 it stops the mic hearing you. Connect the cloud voice (scan the QR code) to hear read-backs.'; return; }
    speak('Top width, 1200 millimetres. Correct?').then(() => { S.phase = S.queue.length ? 'confirm' : 'idle'; render(); });
  });
  $('setEngine').addEventListener('change', () => { change(() => { db.settings.engine = $('setEngine').value; }); S.cloudDown = false; fillDrawer(); render(); });
  $('testCloud').addEventListener('click', () => {
    if (!speechKey) { S.error = 'Cloud voice is not connected on this phone yet. On your PC, scan the QR code with the iPhone camera, then try again.'; $('cloudInfo').textContent = S.error; render(); return; }
    unlockAudio(); S.cloudDown = false; $('cloudInfo').textContent = 'Testing cloud voice…';
    cloudSpeak('Top width, 1200 millimetres. Correct?').then(() => { toast('Cloud voice works'); $('cloudInfo').textContent = 'Cloud voice: connected and working.'; }).catch((e) => { const m = 'Cloud voice test failed: ' + (e.code === 401 ? 'key not accepted — scan the newest QR code again' : e.code === 0 ? 'no signal' : e.message); S.error = m; $('cloudInfo').textContent = m; render(); });
  });
  $('copyKey').addEventListener('click', async () => {
    if (!speechKey) return;
    try { await navigator.clipboard.writeText(speechKey); toast('Key copied — open the iPad app › Settings › Paste key'); }
    catch (e) { S.error = 'Copy was blocked. Try again.'; render(); }
  });
  $('unlinkCloud').addEventListener('click', async () => {
    if (!(await ask('Disconnect the cloud voice on this phone? You can reconnect by scanning the QR code again.'))) return;
    speechKey = null; try { localStorage.removeItem(KEYK); } catch (e) { /* ignore */ } fillDrawer(); render();
  });
  $('setIosSpeak').addEventListener('change', () => { change(() => { db.settings.iosSpeak = $('setIosSpeak').checked; }); });
  $('setVoice').addEventListener('change', () => { change(() => { db.settings.voice = $('setVoice').checked; }); });
  $('setAuto').addEventListener('change', () => { change(() => { db.settings.auto = $('setAuto').checked; }); });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && (S.phase.startsWith('listening') || S.phase === 'speaking')) pause('Paused while the app was in the background. Your place is kept.');
  });

  document.addEventListener('visibilitychange', () => { if (!document.hidden && S.wake === null && S.handsFree) keepAwake(); });
  if (location.hash === '#cut' || location.hash === '#measure') {          // opened from a Siri shortcut
    $('startTitle').textContent = location.hash === '#cut' ? 'Tap to start cutting' : 'Tap to start measuring';
    $('start').hidden = false;
  }
  if (S.cloudLinked) setTimeout(() => toast('Cloud voice connected'), 300);
  if (!storageOk) S.error = 'This browser is not keeping data (private browsing?). Measurements will not survive a reload.';
  render();
}
