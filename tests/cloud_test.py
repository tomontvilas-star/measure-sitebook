"""Cloud voice flow: fake mic tone as 'speech', fake Cloudflare worker answers."""
import os, sys, time, json, struct, threading, http.server, functools
from playwright.sync_api import sync_playwright
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
srv = http.server.ThreadingHTTPServer(('127.0.0.1', 8769), functools.partial(http.server.SimpleHTTPRequestHandler, directory=ROOT))
threading.Thread(target=srv.serve_forever, daemon=True).start()
URL = 'http://127.0.0.1:8769/index.html'
src = open(os.path.join(ROOT, 'tests', 'ui_test.py')).read()
FAKE = src.split('FAKE = r"""')[1].split('"""')[0]
MIC = r"""
(() => {
  const fctx = new AudioContext(); const osc = fctx.createOscillator(); const g = fctx.createGain(); g.gain.value = 0;
  const dest = fctx.createMediaStreamDestination(); osc.connect(g); g.connect(dest); osc.start();
  window.__tone = (v) => { fctx.resume(); g.gain.value = v; };
  navigator.mediaDevices.getUserMedia = async () => { await fctx.resume(); return dest.stream; };
})();
"""
def wav():
    n = 3200; data = b'\x00\x00' * n
    return b'RIFF' + struct.pack('<I', 36 + len(data)) + b'WAVEfmt ' + struct.pack('<IHHIIHH', 16, 1, 1, 16000, 32000, 2, 16) + b'data' + struct.pack('<I', len(data)) + data
WAV = wav()
fails = []
def check(c, m):
    print(('PASS ' if c else 'FAIL ') + m)
    if not c: fails.append(m)
answers = []; tts = []; stt_bodies = []; keys = []
chats = []
def route(r):
    req = r.request; keys.append(req.headers.get('x-speech-key'))
    if req.url.endswith('/chat'):
        b = json.loads(req.post_data); chats.append(b)
        h = b['heard'].lower()
        if 'which one' in h: rep = {'intent': 'question', 'items': [], 'say': "You're on the right side."}
        elif 'make it' in h: rep = {'intent': 'value', 'items': [{'field': 'right', 'value': 2104}], 'say': ''}
        else: rep = {'intent': 'unclear', 'items': [], 'say': ''}
        r.fulfill(status=200, body=json.dumps(rep), headers={'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*'}); return
    if req.url.endswith('/tts'):
        tts.append(json.loads(req.post_data)['text']); r.fulfill(status=200, body=WAV, headers={'Content-Type': 'audio/mpeg', 'Access-Control-Allow-Origin': '*'}); return
    stt_bodies.append(len(req.post_data_buffer or b''))
    st, body = answers.pop(0) if answers else (200, {'text': ''})
    r.fulfill(status=st, body=json.dumps(body), headers={'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*'})

with sync_playwright() as p:
    b = p.chromium.launch(args=['--autoplay-policy=no-user-gesture-required'])
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, user_agent='Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1')
    ctx.add_init_script(FAKE); ctx.add_init_script(MIC)
    ctx.route('https://measure-speech.tomontvilas.workers.dev/**', route)
    pg = ctx.new_page(); errors = []; pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.goto(URL + '#key=test-key-123'); pg.wait_for_timeout(500)
    def until(fn, t=6000):
        end = time.time() + t / 1000
        while time.time() < end:
            try:
                if fn(): return True
            except Exception: pass
            pg.wait_for_timeout(30)
        return False
    ph = lambda: pg.evaluate('__measure.S.phase')
    def speak_tone(ms=700):
        pg.evaluate('__tone(0.4)'); pg.wait_for_timeout(ms); pg.evaluate('__tone(0)')
    check(pg.evaluate("localStorage.getItem('measure.speechKey')") == 'test-key-123', 'key from QR link saved on the phone')
    check('#key' not in pg.url, 'key removed from the address bar')
    check(pg.evaluate("JSON.stringify(__measure.db)").find('test-key-123') == -1, 'key not stored with surveys/backups')

    pg.click('#mic'); check(until(lambda: ph() == 'listening-value'), 'mic tap -> cloud listening')
    answers.append((200, {'text': 'Left, 2100.'}))
    pg.wait_for_timeout(500); speak_tone()
    check(until(lambda: len(stt_bodies) == 1), 'recording sent to Cloudflare after you stop talking')
    check(stt_bodies and stt_bodies[0] > 44, 'audio was recorded (%s bytes)' % (stt_bodies[0] if stt_bodies else 0))
    check(until(lambda: any('twenty-one hundred' in t.lower() for t in tts) and any('left side' in t.lower() for t in tts)), 'natural read-back in builder words: %s' % tts[:4])
    check(until(lambda: ph() == 'listening-confirm'), 'listens for yes after the read-back (no tap)')
    answers.append((200, {'text': 'Yes.'}))
    pg.wait_for_timeout(400); speak_tone(400)
    check(until(lambda: pg.evaluate("(__measure.db.surveys[0].openings[0].values.hL||{}).value") == 2100), 'yes saves left height')
    check(until(lambda: ph() == 'listening-value') and pg.evaluate('__measure.S.field') == 'hR', 'moves on to right height and listens')
    # AI: a question, then a loose correction — still read back, still needs yes
    answers.append((200, {'text': 'Hang on, which one am I on?'}))
    pg.wait_for_timeout(400); speak_tone()
    check(until(lambda: chats and chats[-1]['state']['field'] == 'right'), 'loose sentence sent to the AI with where you are')
    check(until(lambda: "You're on the right side." in tts), 'AI answer spoken')
    check(until(lambda: ph() == 'listening-value'), 'then listens again')
    answers.append((200, {'text': '2102'}))
    pg.wait_for_timeout(400); speak_tone()
    check(until(lambda: ph() == 'listening-confirm') and len(chats) == 1, 'plain number understood on the phone (no AI call)')
    answers.append((200, {'text': 'No, make it twenty one oh four.'}))
    pg.wait_for_timeout(400); speak_tone()
    check(until(lambda: len(chats) == 2 and chats[-1]['state'].get('pending') == {'field': 'right', 'value': 2102}), 'correction sent to AI with the waiting size')
    check(until(lambda: pg.evaluate("__measure.S.queue.map(q=>q.value)") == [2104] and ph() == 'listening-confirm'), 'AI correction read back and waits for yes')
    check(pg.evaluate("(__measure.db.surveys[0].openings[0].values.hR)") is None, 'nothing saved by the AI')
    answers.append((200, {'text': 'Yeah.'}))
    pg.wait_for_timeout(400); speak_tone(400)
    check(until(lambda: pg.evaluate("(__measure.db.surveys[0].openings[0].values.hR||{}).value") == 2104), 'yes saves the corrected size')
    until(lambda: ph() == 'listening-value')
    check(all(k == 'test-key-123' for k in keys), 'every call carries the private key header')
    # silence -> quiet re-listen
    n = len(stt_bodies)
    check(until(lambda: pg.evaluate('__measure.S.status').startswith('Didn'), 11000) and len(stt_bodies) == n, 'no speech: nothing sent, listens again quietly')
    # free allowance used up
    answers.append((429, {'error': 'free_allowance_used', 'message': 'used up'}))
    until(lambda: ph() == 'listening-value'); pg.wait_for_timeout(400); speak_tone()
    check(until(lambda: 'free cloud speech is used up' in pg.text_content('#errText')), 'free allowance used up: clear message, nothing charged')
    check(pg.evaluate("(__measure.db.surveys[0].openings[0].values.wTop)") is None and pg.evaluate('__measure.S.field') == 'wTop', 'place kept, nothing saved')
    recs = pg.evaluate('__recs.length'); pg.click('#mic'); pg.wait_for_timeout(200)
    check(pg.evaluate('__recs.length') == recs + 1, 'after that the mic uses the phone recognition instead')
    pg.click('#mic'); pg.wait_for_timeout(100)
    # wrong key
    pg.evaluate("localStorage.setItem('measure.speechKey','bad')"); pg.reload(); pg.wait_for_timeout(400)
    answers.append((401, {'error': 'key'}))
    pg.click('#mic'); until(lambda: ph() == 'listening-value'); pg.wait_for_timeout(400); speak_tone()
    check(until(lambda: 'key not accepted' in pg.text_content('#errText')), 'wrong key: clear message')
    # no signal
    pg.reload(); pg.wait_for_timeout(400); ctx.unroute('https://measure-speech.tomontvilas.workers.dev/**')
    ctx.route('https://measure-speech.tomontvilas.workers.dev/**', lambda r: r.abort())
    pg.click('#mic'); until(lambda: ph() == 'listening-value'); pg.wait_for_timeout(400); speak_tone()
    check(until(lambda: 'No signal' in pg.text_content('#errText')), 'no signal: clear message, can type instead')
    # settings show cloud state, disconnect
    pg.click('#surveyBtn')
    check('connected' in pg.text_content('#cloudInfo'), 'settings show cloud connected')
    check(errors == [], 'no page errors ' + str(errors))
    b.close()
print('\nALL PASSED' if not fails else f'\n{len(fails)} failed'); sys.exit(1 if fails else 0)
