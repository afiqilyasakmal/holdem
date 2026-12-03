"""E2E animations: deal, chips to bet & pot, board flips, all-in runout, winner. Dev server on :3000."""
import os, json, time, urllib.request
from playwright.sync_api import sync_playwright
B = os.environ.get('BASE', 'http://localhost:3000')
OUT = os.environ.get('OUT', os.path.join(os.path.dirname(__file__), '..', 'production', 'qa', 'evidence'))
os.makedirs(OUT, exist_ok=True)
def api(body):
    r = urllib.request.Request(B + '/api/game', data=json.dumps(body).encode(), headers={'content-type': 'application/json'})
    try: return json.load(urllib.request.urlopen(r))
    except urllib.error.HTTPError as e: return json.load(e)
with sync_playwright() as p:
    br = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    errs = []
    c = br.new_context(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True, device_scale_factor=2)
    pg = c.new_page(); pg.on('pageerror', lambda e: errs.append(str(e)))
    desk = br.new_context(viewport={'width': 1366, 'height': 800}).new_page(); desk.on('pageerror', lambda e: errs.append(str(e)))
    pg.goto(B); pg.fill('#name', 'Afiq'); pg.click('[data-tab=create]'); pg.click('#btn-create'); pg.wait_for_selector('#game:not(.hidden)')
    code = pg.inner_text('#room-code').strip()
    b = api({'op': 'join', 'code': code, 'name': 'Budi'})['token']
    desk.goto(f'{B}/?room={code}'); desk.fill('#name', 'Citra'); desk.click('#btn-join'); desk.wait_for_selector('#game:not(.hidden)')
    me = json.loads(pg.evaluate("localStorage.getItem('holdem.session.v1')"))['token']
    ct = json.loads(desk.evaluate("localStorage.getItem('holdem.session.v1')"))['token']
    time.sleep(1.4)
    pg.click('[data-act=start]')
    time.sleep(1.0); pg.screenshot(path=f'{OUT}/a1-dealing.png')   # cards flying
    fx_during_deal = pg.evaluate("document.querySelectorAll('#fx .fx-card').length")
    time.sleep(1.2); pg.screenshot(path=f'{OUT}/a2-dealt.png')
    toks = [me, b, ct]
    def act_until(cond, choose):
        for _ in range(40):
            v = api({'op': 'state', 'code': code, 'token': me})['view']
            if cond(v): return v
            for t in toks:
                vv = api({'op': 'state', 'code': code, 'token': t})['view']
                if vv['actions']:
                    api({'op': 'act', 'code': code, 'token': t, **choose(vv)}); break
            time.sleep(0.15)
    # everybody shoves → bets fly, collect, runout flips, winner
    act_until(lambda v: v['hand']['street'] in ('showdown', 'done'),
              lambda vv: {'action': 'raise', 'amount': vv['actions']['maxRaiseTo']} if vv['actions']['canRaise'] else {'action': 'call'})
    shots = []
    for i, dt in enumerate([0.9, 0.5, 0.5, 0.6, 0.7, 0.8]):
        time.sleep(dt); f = f'{OUT}/b{i}-runout.png'; pg.screenshot(path=f); shots.append(f)
        print(i, 'fx nodes:', pg.evaluate("document.querySelectorAll('#fx > *').length"),
              'flipping:', pg.evaluate("document.querySelectorAll('.card.flip').length"))
    desk.screenshot(path=f'{OUT}/c-desktop-after.png')
    print('fx during deal:', fx_during_deal, 'errors:', errs)
    assert fx_during_deal > 0 and not errs
    print('ANIM E2E OK')
    br.close()
