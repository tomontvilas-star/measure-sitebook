"""Phone-size test: measure two windows by voice, name them, then cut staff beads in Saw mode."""
import os, sys, time
sys.argv = ['x']
__file__ = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'ui_test.py')
src = open(__file__).read()
exec(src.split('fails = []')[0].replace("8765", "8766"))
fails = []
def check(c, m):
    print(('PASS ' if c else 'FAIL ') + m)
    if not c: fails.append(m)

with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True, user_agent='Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1')
    ctx.add_init_script(FAKE + ';window.__testSpeak=true;')
    pg = ctx.new_page(); errors = []
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.goto(URL.replace('8765', '8766')); pg.wait_for_timeout(300)
    def until(fn, t=3000):
        end = time.time() + t / 1000
        while time.time() < end:
            try:
                if fn(): return True
            except Exception: pass
            pg.wait_for_timeout(25)
        return False
    nrec = lambda: pg.evaluate('__recs.length')
    def fresh(prev): return until(lambda: nrec() > prev and pg.evaluate('!!__live()'))
    def say(t):
        n = nrec(); pg.evaluate('t => __say(t)', t); return n
    spoken = lambda: pg.evaluate('__spoken[__spoken.length-1]') or ''
    ph = lambda: pg.evaluate('__measure.S.phase')
    db = lambda js: pg.evaluate('(()=>{const d=__measure.db; const s=d.surveys[0]; return ' + js + '})()')

    # thumb zone: mic, No and Yes on one row near the bottom
    mic = pg.locator('#mic').bounding_box(); yes = pg.locator('#yesBtn').bounding_box(); no = pg.locator('#noBtn').bounding_box()
    check(abs(mic['y'] + mic['height'] / 2 - (yes['y'] + yes['height'] / 2)) < 30 and no['x'] < mic['x'] < yes['x'], 'No · mic · Yes on one row')
    check(844 * 0.75 < mic['y'] and mic['y'] + mic['height'] <= 844, f"mic fully on screen at the bottom (y={int(mic['y'])}..{int(mic['y']+mic['height'])})")
    check(pg.evaluate('document.documentElement.scrollWidth') <= 390, 'no sideways scrolling on phone')
    pg.screenshot(path='shots/phone-measure.png')

    # window 1: name it, four sizes in one go, allowances
    n = nrec(); pg.click('#mic'); fresh(n)
    n = say('call it kitchen'); fresh(n)
    check(db('s.openings[0].label') == 'Kitchen' and 'Kitchen' in spoken(), 'named by voice: ' + spoken())
    n = say('left 2100 right 2102 top 1196 bottom 1198'); fresh(n)
    for _ in range(4):
        n = say('yes'); fresh(n)
    n = say('10'); fresh(n); n = say('yes'); fresh(n)
    n = say('5'); fresh(n); n = say('yes'); fresh(n)
    check(until(lambda: 'Kitchen done' in spoken()), 'window done announced: ' + spoken())
    # cut it straight away
    n = say('cut it')
    check(until(lambda: pg.evaluate('__measure.S.view') == 'saw'), 'cut it -> Saw mode')
    check(until(lambda: spoken() == 'Kitchen, left staff bead, 2100, mitre both ends.'), 'reads first piece: ' + spoken())
    fresh(n)
    check(pg.text_content('#sawLen') == '2100', 'huge number shows 2100')
    check(not pg.is_visible('main') and not pg.is_visible('#mic') and pg.is_visible('#sawMic'), 'only the saw screen is visible')
    pg.wait_for_timeout(2300)
    pg.screenshot(path='shots/phone-saw.png')
    n = say('again'); fresh(n)
    check(spoken() == 'Kitchen, left staff bead, 2100, mitre both ends.', 'again repeats')
    n = say('next'); fresh(n)
    check(db("s.openings[0].cuts && !!s.openings[0].cuts.left") and 'right staff bead, 2102' in spoken(), 'next ticks left and reads right')
    n = say('back'); fresh(n)
    check(db("!(s.openings[0].cuts && s.openings[0].cuts.left)") and 'left staff bead' in spoken(), 'back un-ticks and returns')
    n = say('top one'); fresh(n)
    check('top staff bead, 1196' in spoken(), 'asks for a piece: ' + spoken())
    n = say("what's left"); fresh(n)
    check('3 pieces left' in spoken(), 'what is left: ' + spoken())
    n = say('which window'); fresh(n)
    check(spoken().startswith('Kitchen'), 'which window')
    # noise: junk does not change anything, keeps listening quietly
    before = len(pg.evaluate('__spoken'))
    n = say('bzzzz grr'); fresh(n)
    check(len(pg.evaluate('__spoken')) == before and ph() == 'listening-saw', 'saw noise ignored, still listening')
    # go measure next window by voice
    n = say('measure'); fresh(n)
    check(until(lambda: pg.evaluate('__measure.S.view') == 'measure') and 'Room name' in spoken(), 'measure -> new window asks room name: ' + spoken())
    n = say('front bedroom'); fresh(n)
    check(db('s.openings[1].label') == 'Front Bedroom', 'second window named')
    n = say('1500'); fresh(n)
    check(pg.evaluate('__measure.S.queue[0].field') == 'hL', 'first size goes to left height')
    n = say('yes'); fresh(n)
    pg.click('#mic'); until(lambda: ph() == 'idle')
    # tap a piece in the list, cut button, cut stays after reload
    pg.click('#tabCut'); pg.wait_for_timeout(100)
    pg.click('#cutList [data-key$=":top"]'); pg.wait_for_timeout(100)
    pg.click('#sawCut'); pg.wait_for_timeout(100)
    check(db("!!s.openings[0].cuts.top"), 'Cut button ticks the piece')
    check('not measured' in pg.text_content('#cutList'), 'unmeasured beads shown as not measured')
    pg.reload(); pg.wait_for_timeout(300)
    check(pg.is_visible('#start'), 'reload on cut link offers Tap to start')
    pg.click('#notNow')
    check(db("!!s.openings[0].cuts.top"), 'ticks survive reload')
    # re-measure clears the tick for that bead only
    pg.click('#tabMeasure'); pg.click('[data-op="' + db('s.openings[0].id') + '"]'); pg.click('[data-field=wTop]')
    pg.fill('#typed', '1195'); pg.click('#typedForm button'); pg.click('#yesBtn'); pg.wait_for_timeout(100)
    check(db("!s.openings[0].cuts.top"), 'changing top width un-ticks top bead')
    # iPhone deaf mic after read-back: "yes" not heard
    pg.click('#tabMeasure'); pg.click('[data-op="' + db('s.openings[1].id') + '"]')
    n = nrec(); pg.click('#mic'); fresh(n)
    n = say('2101'); fresh(n)
    t_spoken = pg.evaluate('__spoken.length')
    n = nrec(); pg.evaluate('__silence()')
    check(fresh(n) and pg.evaluate('__spoken.length') == t_spoken, 'missed yes: listens again quietly, does not repeat the read-back')
    check('say yes or no' in pg.text_content('#statusText').lower(), 'tells you to say yes or no: ' + pg.text_content('#statusText'))
    n = nrec(); pg.evaluate('__silence()'); fresh(n); pg.evaluate('__silence()')
    check(until(lambda: ph() == 'confirm') and pg.is_enabled('#yesBtn'), 'after 3 misses: waits with Yes/No buttons, value kept')
    check(db('s.openings[1].values.hR') is None, 'nothing saved while unanswered')
    n = nrec(); pg.click('#mic'); fresh(n); say('yes')
    check(until(lambda: db('s.openings[1].values.hR && s.openings[1].values.hR.value') == 2101), 'tap mic then yes saves')
    pg.click('#mic'); until(lambda: ph() == 'idle')
    # iPhone default: no speaking voice (it breaks the mic on iOS 18), flow still works
    p3 = b.new_context(viewport={'width': 390, 'height': 844}, user_agent='Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1')
    p3.add_init_script(FAKE); q = p3.new_page(); q.goto(URL.replace('8765', '8766')); q.wait_for_timeout(300)
    q.click('#mic'); q.wait_for_timeout(100); q.evaluate("__say('2100')"); q.wait_for_timeout(500)
    check(q.evaluate('__spoken.length') == 0 and q.evaluate('__measure.S.phase') == 'listening-confirm', 'iPhone: no spoken read-back, listens for yes straight away')
    check('2100' in q.text_content('#bigValue'), 'iPhone: number shown big for checking')
    q.evaluate("__say('yes')"); q.wait_for_timeout(400)
    check(q.evaluate("__measure.db.surveys[0].openings[0].values.hL.value") == 2100, 'iPhone: yes saves without the voice')
    p3.close()
    # Siri link opens Saw with a start button
    p2 = ctx.new_page(); p2.goto(URL.replace('8765', '8766') + '#cut'); p2.wait_for_timeout(300)
    check(p2.is_visible('#start') and 'cutting' in p2.text_content('#startTitle'), '#cut link shows Tap to start cutting')
    p2.click('#startBtn')
    check(until(lambda: p2.evaluate('__spoken.length') > 0) and 'staff bead' in p2.evaluate('__spoken[0]'), 'tap reads first piece')
    p2.screenshot(path='shots/phone-start.png')
    check(errors == [], 'no page errors ' + str(errors))
    b.close()
print('\nALL PASSED' if not fails else f'\n{len(fails)} failed'); sys.exit(1 if fails else 0)
