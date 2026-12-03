"""E2E spectator mode: full table → spectator, swap request accepted, takeover of an AWAY player mid-hand.
Run with dev server on :3000."""
import os, json, time, urllib.request
from playwright.sync_api import sync_playwright
B = os.environ.get('BASE', 'http://localhost:3000')
OUT = os.path.join(os.path.dirname(__file__), '..', 'production', 'qa', 'evidence')
CHROME = os.environ.get('CHROME', '/usr/bin/google-chrome')

def api(body):
    r = urllib.request.Request(B + '/api/game', data=json.dumps(body).encode(), headers={'content-type': 'application/json'})
    try:
        return json.load(urllib.request.urlopen(r))
    except urllib.error.HTTPError as e:
        return json.load(e)

with sync_playwright() as p:
    br = p.chromium.launch(executable_path=CHROME, args=['--no-sandbox'])
    errs = []
    def ctx(**kw):
        pg = br.new_context(**kw).new_page()
        pg.on('pageerror', lambda e: errs.append(str(e)))
        return pg
    mob = dict(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True, device_scale_factor=2)
    host = ctx(viewport={'width': 1440, 'height': 900})
    budi = ctx(**mob)
    dika = ctx(**mob)
    token = lambda pg: json.loads(pg.evaluate("localStorage.getItem('holdem.session.v1')"))['token']

    host.goto(B); host.fill('#name', 'Afiq'); host.click('[data-tab=create]'); host.click('#btn-create'); host.wait_for_selector('#game:not(.hidden)')
    code = host.inner_text('#room-code').strip()
    bots = [api({'op': 'join', 'code': code, 'name': n})['token'] for n in ('Citra', 'Eko', 'Fajar', 'Gita')]
    budi.goto(f'{B}/?room={code}'); budi.fill('#name', 'Budi'); budi.click('#btn-join'); budi.wait_for_selector('#game:not(.hidden)')
    dika.goto(f'{B}/?room={code}'); dika.fill('#name', 'Dika'); dika.click('#btn-join'); dika.wait_for_selector('#game:not(.hidden)')
    time.sleep(0.4)
    assert 'penonton' in dika.inner_text('#toast'), dika.inner_text('#toast')
    host.click('[data-act=start]'); time.sleep(1.8)

    # spectator sees no hole cards (only backs) and the spectator pill
    v = api({'op': 'state', 'code': code, 'token': token(dika)})['view']
    assert v['role'] == 'spectator' and all(pl['cards'] is None for pl in v['players'])
    assert '1 penonton' in host.inner_text('#btn-specs')
    dika.screenshot(path=f'{OUT}/17-spectator-view-mobile.png')

    # Dika asks Budi to swap, fresh start
    dika.click('[data-act=open-swap]'); dika.click('[data-act=set-mode][data-mode=fresh]')
    dika.screenshot(path=f'{OUT}/18-spectator-picker-mobile.png')
    budi_id = api({'op': 'state', 'code': code, 'token': token(budi)})['view']['meId']
    dika.click(f'[data-act=req][data-id="{budi_id}"]'); time.sleep(1.8)
    budi.wait_for_selector('#req-prompt:not(.hidden)')
    budi.screenshot(path=f'{OUT}/19-swap-prompt-mobile.png')
    host.screenshot(path=f'{OUT}/20-request-tag-desktop.png')
    assert '🙋 Dika' in host.inner_text('#seats')
    budi.click('[data-act=req-accept]'); time.sleep(1.6)
    assert 'setuju' in dika.inner_text('#actions'), dika.inner_text('#actions')

    # finish the hand: everybody folds/checks via API
    toks = [token(host), token(budi)] + bots
    for _ in range(60):
        v = api({'op': 'state', 'code': code, 'token': toks[0]})['view']
        if v['hand']['street'] in ('showdown', 'done'): break
        for t in toks:
            vv = api({'op': 'state', 'code': code, 'token': t})['view']
            if vv['actions']:
                api({'op': 'act', 'code': code, 'token': t, 'action': 'check' if vv['actions']['canCheck'] else 'fold'}); break
    time.sleep(7.5)  # showdown pause → next hand, swap applied
    vd = api({'op': 'state', 'code': code, 'token': token(dika)})['view']
    vb = api({'op': 'state', 'code': code, 'token': token(budi)})['view']
    assert vd['role'] == 'player' and vd['meId'] == budi_id, 'Dika sits in Budi\'s seat'
    assert vb['role'] == 'spectator'
    assert [s for s in vb['spectators'] if s['name'] == 'Budi'][0]['savedChips'] > 0, 'Budi chips saved'
    seat = [pl for pl in vd['players'] if pl['id'] == budi_id][0]
    print('Dika stack after fresh start (incl. blinds):', seat['chips'] + seat['bet'])
    time.sleep(1.2)
    dika.screenshot(path=f'{OUT}/21-after-swap-mobile.png')

    # Gita goes away; Budi (spectator now) takes over mid-hand with her cards
    gita = bots[3]
    gita_id = api({'op': 'state', 'code': code, 'token': gita})['view']['meId']
    gita_cards = api({'op': 'state', 'code': code, 'token': gita})['view']['players']
    api({'op': 'away', 'code': code, 'token': gita, 'away': True}); time.sleep(1.6)
    budi.click('[data-act=open-swap]'); budi.click('[data-act=set-mode][data-mode=continue]')
    budi.click(f'[data-act=take][data-id="{gita_id}"]'); time.sleep(1.6)
    vb = api({'op': 'state', 'code': code, 'token': token(budi)})['view']
    assert vb['role'] == 'player' and vb['meId'] == gita_id
    mine = [pl for pl in vb['players'] if pl['id'] == gita_id][0]
    assert mine['cards'] and len(mine['cards']) == 2, 'Budi now holds the cards of the seat'
    budi.screenshot(path=f'{OUT}/22-takeover-mobile.png')
    old = api({'op': 'state', 'code': code, 'token': gita})['view']
    assert old['role'] == 'spectator'
    print('errors', errs); assert not errs
    print('SPECTATOR E2E OK')
    br.close()
