"""End-to-end test of the real app page with a fake microphone and fake voice.
Run: python3 tests/ui_test.py  (serves the folder on localhost:8765)"""
import json, sys, threading, http.server, functools, os, time
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
srv = http.server.ThreadingHTTPServer(('127.0.0.1', 8765), functools.partial(http.server.SimpleHTTPRequestHandler, directory=ROOT))
threading.Thread(target=srv.serve_forever, daemon=True).start()
URL = 'http://127.0.0.1:8765/index.html'

FAKE = r"""
window.__spoken = []; window.__recs = [];
Object.defineProperty(window,'speechSynthesis',{configurable:true,value:{ speaking:false, getVoices(){return []}, onvoiceschanged:null,
  cancel(){}, speak(u){ if (u.text.trim()) window.__spoken.push(u.text); setTimeout(()=>u.onend&&u.onend(), 5); } }});
window.SpeechSynthesisUtterance = function(t){ this.text=t; };
class FakeRec { constructor(){ this.started=false; this.ended=false; window.__recs.push(this); }
  start(){ if (window.__denyStart) throw new Error('nope'); this.started=true; }
  stop(){ this._end(); } abort(){ this._end(); }
  _end(){ if(this.ended) return; this.ended=true; setTimeout(()=>this.onend&&this.onend(),1); }
}
window.webkitSpeechRecognition = FakeRec; window.SpeechRecognition = FakeRec;
window.__live = () => { const r = window.__recs.filter(r=>r.started && !r.ended); return r[r.length-1]; };
window.__say = (text, alts) => { const r = window.__live(); if(!r) return false;
  const list = [text].concat(alts||[]).map(t=>({transcript:t})); list.isFinal = true;
  r.onresult({results:[list]}); return true; };
window.__silence = () => { const r = window.__live(); if(!r) return false; r._end(); return true; };
window.__err = (code) => { const r = window.__live(); if(!r) return false; r.onerror({error:code}); r._end(); return true; };
"""

fails = []
def check(cond, msg):
    print(('PASS ' if cond else 'FAIL ') + msg)
    if not cond: fails.append(msg)

with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width': 1180, 'height': 820}, accept_downloads=True)
    ctx.add_init_script(FAKE)
    pg = ctx.new_page()
    errors = []
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.goto(URL); pg.wait_for_timeout(300)

    st = lambda: pg.evaluate("({phase: __measure.S.phase, field: __measure.S.field, queue: __measure.S.queue.map(q=>[q.field,q.value])})")
    saved = lambda k: pg.evaluate(f"(()=>{{const d=JSON.parse(localStorage.getItem('measure.sitebook.v1'));const s=d.surveys.find(x=>x.id===d.current.surveyId);const o=s.openings.find(x=>x.id===d.current.openingId);const e=o.values['{k}'];return e&&e.confirmed?e.value:null}})()")
    def wait_phase(ph, t=2000):
        end = time.time() + t / 1000
        while time.time() < end:
            if pg.evaluate('__measure.S.phase') == ph: return True
            pg.wait_for_timeout(20)
        return False
    def until(fn, t=2500):
        end = time.time() + t / 1000
        while time.time() < end:
            try:
                if fn(): return True
            except Exception: pass
            pg.wait_for_timeout(25)
        return False
    def fresh_listen(prev):
        return until(lambda: pg.evaluate('__recs.length') > prev and pg.evaluate('!!__live()'))
    nrec = lambda: pg.evaluate('__recs.length')
    def say(t, alts=None):
        ok = pg.evaluate('([t,a]) => __say(t,a)', [t, alts]); pg.wait_for_timeout(60); return ok
    last_spoken = lambda: pg.evaluate('__spoken[__spoken.length-1]')

    check(pg.text_content('#fieldName') == 'Left height', 'Quick starts on Left height')
    check(pg.evaluate("__measure.db.surveys[0].openings[0].mode") == 'quick', 'new opening defaults to Quick (2+2)')
    check(pg.locator('#pills button').count() == 6, 'Quick shows 6 pills (4 sizes + 2 allowances)')
    pg.click('#modeFull'); pg.wait_for_timeout(50)
    check(pg.locator('#pills button').count() == 8, 'Full check shows 8 pills')
    check(pg.text_content('#fieldName') == 'Top width', 'Full check starts on Top width')
    # 1 simple value + yes
    pg.click('#mic'); check(wait_phase('listening-value'), 'mic starts listening for value')
    say('1200'); check(wait_phase('listening-confirm'), 'after value it reads back then listens for yes/no')
    check(last_spoken() == 'Top width, 1200 millimetres. Correct?', 'read-back wording: ' + str(last_spoken()))
    check(saved('wTop') is None, 'not saved before yes')
    say('yes'); check(wait_phase('listening-value'), 'continues hands-free to next field')
    check(saved('wTop') == 1200, 'top width saved after yes')
    check(st()['field'] == 'wMid', 'moved to middle width')
    # 2 correction during confirm
    say('twelve oh five'); wait_phase('listening-confirm')
    say("no, it's 1210"); wait_phase('listening-confirm')
    check(last_spoken() == 'Middle width, 1210 millimetres. Correct?', 'correction re-read: ' + str(last_spoken()))
    say('yeah'); wait_phase('listening-value')
    check(saved('wMid') == 1210, 'middle width saved as corrected value')
    # 3 queued named measurements
    say('bottom 1198 left height 2100 centre 2095 right 2102'); wait_phase('listening-confirm')
    check(st()['queue'] == [['wBot', 1198], ['hL', 2100], ['hC', 2095], ['hR', 2102]], 'four named values queued: ' + str(st()['queue']))
    check(saved('wBot') is None and saved('hL') is None, 'queued values not saved yet')
    for k, v in [('wBot', 1198), ('hL', 2100), ('hC', 2095)]:
        check(last_spoken().startswith(pg.evaluate(f"MeasureLogic.FIELD['{k}'].label")), f'asks {k} separately')
        say('yes'); wait_phase('listening-confirm')
        check(saved(k) == v, f'{k} saved {v}')
    say('no'); wait_phase('listening-value')
    check(saved('hR') is None and st()['field'] == 'hR', 'plain "no" saves nothing and asks right height again')
    say('2101'); wait_phase('listening-confirm'); say('correct'); wait_phase('listening-value')
    check(saved('hR') == 2101, 'right height saved after redo')
    # 4 allowance zero needs confirmation, missing allowance never zero
    check(pg.text_content('#wsValue').startswith('—'), 'workshop blank while allowances missing')
    check('width allowance' in pg.text_content('#wsCalc'), 'shows waiting for width allowance')
    check(st()['field'] == 'aW', 'on width allowance')
    say('zero'); wait_phase('listening-confirm')
    check(last_spoken() == 'Width allowance, 0 millimetres. Correct?', 'zero read back for confirmation')
    check(saved('aW') is None, 'zero not saved before yes')
    say('yes'); wait_phase('listening-value')
    say('height allowance 5'); wait_phase('listening-confirm'); say('yes')
    pg.wait_for_timeout(200)
    check(saved('aW') == 0 and saved('aH') == 5, 'allowances saved')
    check(pg.text_content('#wsValue').replace('mm', '').strip() == '1198 × 2090', 'workshop size: ' + pg.text_content('#wsValue'))
    check(until(lambda: 'done' in (last_spoken() or '') and 'next window' in last_spoken()), 'announces finished window and offers cut / next window')
    check(until(lambda: st()['phase'] == 'listening-value'), 'keeps listening for "cut it" or "next window"')
    pg.click('#mic'); until(lambda: st()['phase'] == 'idle')
    pg.screenshot(path='/home/claude/measure/shots/landscape-done.png')

    # 5 correction keeps old saved value until confirmed
    pg.click('[data-field=wTop]'); pg.click('#mic'); wait_phase('listening-value')
    say('1195'); wait_phase('listening-confirm')
    check(saved('wTop') == 1200, 'old value kept while correction pending')
    check('1200 mm stays saved' in pg.text_content('#sub'), 'screen says old value stays saved')
    pg.screenshot(path='/home/claude/measure/shots/landscape-confirm.png')
    say('no'); wait_phase('listening-value')
    check(saved('wTop') == 1200, 'after "no" old value still saved')
    # 6 cancel: stale result must not affect anything
    pg.click('#mic'); pg.wait_for_timeout(50)
    check(st()['phase'] == 'idle', 'tapping mic again stops')
    stale = pg.evaluate("(()=>{const r=__recs[__recs.length-1]; r.ended=false; r.started=true; return __say('999')})()")
    pg.wait_for_timeout(80)
    check(st()['queue'] == [] and saved('wTop') == 1200, 'late result after cancel is ignored')
    # 7 field change drops stale listening
    pg.click('#mic'); wait_phase('listening-value')
    old = pg.evaluate('__recs.length-1')
    pg.click('[data-field=hC]')
    pg.evaluate(f"(()=>{{const r=__recs[{old}]; r.ended=false; return __say('777')}})()"); pg.wait_for_timeout(80)
    check(st()['queue'] == [] and saved('hC') == 2095 and saved('wTop') == 1200, 'result from old field does not land on new field')
    # 8 failed save does not advance
    pg.click('[data-field=wTop]'); pg.click('#mic'); wait_phase('listening-value')
    say('1201'); wait_phase('listening-confirm')
    pg.evaluate("(()=>{window.__realSet = Storage.prototype.setItem; Storage.prototype.setItem = function(){ throw new Error('QuotaExceeded') }})()")
    say('yes'); pg.wait_for_timeout(150)
    check(saved('wTop') == 1200, 'failed save leaves stored value')
    check(pg.evaluate("__measure.db.surveys[0].openings[0].values.wTop.value") == 1200, 'failed save rolls back memory')
    check(st()['field'] == 'wTop' and st()['queue'] == [['wTop', 1201]], 'failed save keeps place and pending value')
    check(pg.is_visible('#err') and 'Save failed' in pg.text_content('#err'), 'save failure shown')
    pg.evaluate("(()=>{Storage.prototype.setItem = window.__realSet})()")
    pg.click('#yesBtn'); pg.wait_for_timeout(100)
    check(saved('wTop') == 1201, 'Yes after fixing storage saves')
    hist = pg.evaluate("__measure.db.surveys[0].history.filter(h=>h.field==='wTop').map(h=>[h.value,h.prev])")
    check(hist[-1] == [1201, 1200], 'history keeps previous value: ' + str(hist))
    # 9 missed speech keeps place: listens again quietly (no talking), then pauses
    pg.click('[data-field=hL]'); pg.click('#mic'); wait_phase('listening-value')
    spoken_n = pg.evaluate('__spoken.length')
    n0 = nrec(); pg.evaluate('__silence()')
    check(fresh_listen(n0) and pg.evaluate('__spoken.length') == spoken_n, 'one miss: listens again without talking')
    check('Didn’t hear' in pg.text_content('#statusText'), 'shows it did not hear: ' + pg.text_content('#statusText'))
    check(st()['field'] == 'hL', 'same field after a miss')
    n0 = nrec(); pg.evaluate('__silence()'); fresh_listen(n0)
    pg.evaluate('__silence()')
    check(until(lambda: st()['phase'] == 'idle') and st()['field'] == 'hL', 'repeated misses pause on same field')
    # 10 words without number
    n0 = nrec(); pg.click('#mic'); fresh_listen(n0); n0 = nrec(); say('hello there')
    check(until(lambda: 'No number heard' in (last_spoken() or '')), 'no-number phrase handled')
    fresh_listen(n0); pg.click('#mic'); until(lambda: st()['phase'] == 'idle')
    # 11 pause command during confirm keeps pending
    n0 = nrec(); pg.click('#mic'); fresh_listen(n0); n0 = nrec(); say('2099'); fresh_listen(n0)
    say('wait')
    check(until(lambda: st()['phase'] == 'confirm' and st()['queue'] == [['hL', 2099]]), 'pause keeps the waiting value')
    n0 = nrec(); pg.click('#mic'); fresh_listen(n0); say('yes')
    check(until(lambda: saved('hL') == 2099), 'resumed and saved after pause')
    until(lambda: st()['phase'] == 'listening-value'); pg.click('#mic'); until(lambda: st()['phase'] == 'idle')
    # 12 mic denied: typing still works
    pg.click('[data-field=hR]'); pg.click('#mic'); wait_phase('listening-value')
    pg.evaluate("__err('not-allowed')"); pg.wait_for_timeout(80)
    check('blocked' in pg.text_content('#err'), 'mic blocked message')
    check(pg.is_disabled('#mic'), 'mic disabled after denial')
    pg.fill('#typed', '2103'); pg.click('#typedForm button'); pg.wait_for_timeout(100)
    check(st()['queue'] == [['hR', 2103]] and saved('hR') == 2101, 'typed value needs confirming')
    pg.click('#yesBtn'); pg.wait_for_timeout(80)
    check(saved('hR') == 2103, 'typed + Yes saved')
    # 13 reload keeps data
    pg.reload(); pg.wait_for_timeout(300)
    check(saved('wTop') == 1201 and saved('aW') == 0, 'data survives reload')
    # 14 backup download + restore adds, never overwrites
    with pg.expect_download() as d:
        pg.click('#surveyBtn'); pg.click('#expBtn')
    path = d.value.path(); data = json.load(open(path))
    check(data['surveys'][0]['openings'][0]['values']['wTop']['value'] == 1201, 'backup file contains measurements')
    data['surveys'][0]['openings'][0]['values']['wTop']['value'] = 5555
    open('/tmp/bk.json', 'w').write(json.dumps(data))
    pg.set_input_files('#impFile', '/tmp/bk.json'); pg.wait_for_timeout(200)
    n = pg.evaluate('__measure.db.surveys.length')
    check(n == 2 and saved('wTop') == 1201, 'restore adds a copy and keeps current survey untouched')
    check('(restored)' in pg.text_content('#surveyList'), 'restored copy labelled')
    # context lock
    check(pg.is_disabled('#opCtx'), 'cannot switch opening/frame/leaf after measuring')
    pg.click('#opAddCtx'); pg.wait_for_timeout(100)
    check(pg.evaluate("__measure.db.surveys.find(s=>s.id===__measure.db.current.surveyId).openings.map(o=>o.context)") == ['opening', 'frame'], 'frame entry added separately')
    check(pg.locator('#setVoiceName option').count() >= 1 and pg.is_visible('#testVoice'), 'voice picker present')
    pg.click('#dClose')
    check(pg.text_content('#ctxChip').startswith('Frame') and pg.text_content('#bigValue') == '—', 'frame entry starts empty')
    # Quick 2+2 on a new opening, allowances offered as "same as last"
    pg.click('[data-op=__add]'); pg.wait_for_timeout(80); pg.click('#modeQuick'); pg.wait_for_timeout(50)
    n0 = nrec(); pg.click('#mic'); fresh_listen(n0)
    n0 = nrec(); say('left 2100 right 2102 top 1200 bottom 1198'); fresh_listen(n0)
    check(st()['queue'] == [['hL', 2100], ['hR', 2102], ['wTop', 1200], ['wBot', 1198]], 'quick: four sizes queued left, right, top, bottom: ' + str(st()['queue']))
    for k in ['hL', 'hR', 'wTop', 'wBot']:
        n0 = nrec(); say('yes'); fresh_listen(n0)
    check(st()['queue'] == [['aW', 0]] and 'same as last' in last_spoken(), 'width allowance offered from last opening: ' + str(last_spoken()))
    check(saved('aW') is None, 'offered allowance not saved before yes')
    n0 = nrec(); say('yes'); fresh_listen(n0)
    check(st()['queue'] == [['aH', 5]], 'height allowance offered')
    n0 = nrec(); say('no 6'); fresh_listen(n0)
    check(last_spoken() == 'Height allowance, 6 millimetres. Correct?', 'can correct an offered allowance')
    say('yes'); until(lambda: st()['phase'] == 'idle')
    check(pg.text_content('#wsValue').replace('mm', '').strip() == '1198 × 2094', 'quick workshop size: ' + pg.text_content('#wsValue'))
    check(pg.locator('#drawing line').count() == 4, 'quick drawing has 4 dimension lines')
    pg.screenshot(path='/home/claude/measure/shots/quick.png')
    # print view builds
    pg.click('#surveyBtn'); pg.evaluate("(()=>{window.print = () => { window.__printed = true }})()"); pg.click('#pdfBtn'); pg.wait_for_timeout(300)
    check(pg.evaluate('window.__printed === true') and 'Overall workshop size' in pg.inner_html('#print'), 'PDF/print sheet generated')
    pg.emulate_media(media='print'); pg.pdf(path='/home/claude/measure/shots/survey.pdf', format='A4'); pg.emulate_media(media='screen')
    check(errors == [], 'no page errors: ' + str(errors))
    # portrait screenshot
    pg.set_viewport_size({'width': 820, 'height': 1180}); pg.click('[data-op]'); pg.wait_for_timeout(200)
    pg.screenshot(path='/home/claude/measure/shots/portrait.png', full_page=True)

    # 15 browser without speech recognition
    ctx2 = b.new_context(viewport={'width': 1180, 'height': 820})
    ctx2.add_init_script("delete window.webkitSpeechRecognition; delete window.SpeechRecognition;")
    p2 = ctx2.new_page(); e2 = []; p2.on('pageerror', lambda e: e2.append(str(e)))
    p2.goto(URL); p2.wait_for_timeout(300)
    check(p2.is_disabled('#mic') and p2.text_content('#micLabel') == 'Voice off', 'no speech support: mic off')
    p2.fill('#typed', '1200'); p2.click('#typedForm button'); p2.wait_for_timeout(80); p2.click('#yesBtn'); p2.wait_for_timeout(80)
    check(p2.evaluate("JSON.parse(localStorage.getItem('measure.sitebook.v1')).surveys[0].openings[0].values.hL.value") == 1200, 'typing works without voice')
    check(e2 == [], 'no errors without voice')
    b.close()

print(f'\n{len(fails)} failed' if fails else '\nALL PASSED')
sys.exit(1 if fails else 0)
