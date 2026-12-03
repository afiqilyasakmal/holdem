"""E2E: transfer host, end game after the running hand, final standings, share image, play again, close table."""
import os, json, time, urllib.request
from playwright.sync_api import sync_playwright
B = os.environ.get('BASE', 'http://localhost:3000')
OUT = os.environ.get('OUT', os.path.join(os.path.dirname(__file__), '..', 'production', 'qa', 'evidence'))
def api(body):
    r = urllib.request.Request(B + '/api/game', data=json.dumps(body).encode(), headers={'content-type': 'application/json'})
    try: return json.load(urllib.request.urlopen(r))
    except urllib.error.HTTPError as e: return json.load(e)
with sync_playwright() as p:
    br = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    errs = []
    def ctx(**kw):
        pg = br.new_context(accept_downloads=True, **kw).new_page(); pg.on('pageerror', lambda e: errs.append(str(e))); return pg
    host = ctx(viewport={'width': 1366, 'height': 800})
    budi = ctx(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True, device_scale_factor=2)
    host.goto(B); host.fill('#name', 'Afiq'); host.click('[data-tab=create]'); host.click('#btn-create'); host.wait_for_selector('#game:not(.hidden)')
    code = host.inner_text('#room-code').strip()
    budi.goto(f'{B}/?room={code}'); budi.fill('#name', 'Budi'); budi.click('#btn-join'); budi.wait_for_selector('#game:not(.hidden)')
    citra = api({'op': 'join', 'code': code, 'name': 'Citra'})['token']
    tok = lambda pg: json.loads(pg.evaluate("localStorage.getItem('holdem.session.v1')"))['token']
    time.sleep(1.4)
    host.click('[data-act=start]'); time.sleep(1.0)
    toks = [tok(host), tok(budi), citra]
    def play_hand(shove=False):
        for _ in range(40):
            v = api({'op': 'state', 'code': code, 'token': toks[0]})['view']
            if v['phase'] != 'playing' or v['hand']['street'] in ('showdown', 'done'): return
            for t in toks:
                vv = api({'op': 'state', 'code': code, 'token': t})['view']
                if vv['actions']:
                    a = vv['actions']
                    body = {'action': 'raise', 'amount': a['maxRaiseTo']} if shove and a['canRaise'] else {'action': 'call' if not a['canCheck'] else 'check'}
                    api({'op': 'act', 'code': code, 'token': t, **body}); break
    play_hand(shove=True); time.sleep(7.5)
    for pl in api({'op': 'state', 'code': code, 'token': toks[0]})['view']['players']:
        if pl['chips'] == 0: api({'op': 'rebuy', 'code': code, 'token': {'Afiq': toks[0], 'Budi': toks[1], 'Citra': toks[2]}[pl['name']]})
    time.sleep(1.5)
    if api({'op': 'state', 'code': code, 'token': toks[0]})['view']['phase'] == 'lobby':
        host.click('[data-act=start]'); time.sleep(1.5)   # busted players rebought → start again
    # host hands over the room to Budi
    budi_id = api({'op': 'state', 'code': code, 'token': toks[1]})['view']['meId']
    host.click('#btn-menu'); host.click(f'[data-act=make-host][data-id="{budi_id}"]'); time.sleep(1.6)
    assert '👑' in budi.inner_text('#toast') or api({'op': 'state', 'code': code, 'token': toks[1]})['view']['hostId'] == budi_id
    # Budi (new host) ends the game mid-hand: needs a confirming second tap
    budi.click('#btn-menu'); budi.click('[data-act=end-game]'); budi.click('[data-act=end-game]'); time.sleep(1.4)
    assert '🏁 Hand terakhir' in budi.inner_text('#hand-info'), budi.inner_text('#hand-info')
    play_hand(); time.sleep(7.5)
    budi.wait_for_selector('#final:not(.hidden)'); time.sleep(0.6)
    budi.screenshot(path=f'{OUT}/26-final-mobile.png'); host.screenshot(path=f'{OUT}/27-final-desktop.png')
    v = api({'op': 'state', 'code': code, 'token': citra})['view']
    nets = [x['net'] for x in v['final']['standings']]
    print('final:', [(x['name'], x['net'], x['buyIn']) for x in v['final']['standings']], 'awards:', [a['title'] for a in v['final']['awards']])
    assert sum(nets) == 0 and len(nets) == 3
    # share → download fallback on desktop headless
    with host.expect_download() as d: host.click('[data-act=share-final]')
    path = d.value.path(); size = os.path.getsize(path); print('share image bytes:', size); assert size > 10000
    os.replace(path, f'{OUT}/28-share-image.png')
    assert host.query_selector('#final [data-act=restart]') is None, 'old host has no host buttons'
    budi.click('[data-act=restart]'); time.sleep(1.5)
    assert host.is_hidden('#final') and 'Lobby' in host.inner_text('#hand-info')
    budi.click('#btn-menu'); budi.click('[data-act=end-game]'); time.sleep(1.2)   # lobby: ends at once
    budi.wait_for_selector('#final:not(.hidden)')
    budi.click('[data-act=close-table]'); budi.click('[data-act=close-table]'); time.sleep(2.0)
    assert host.is_visible('#home'), 'others are sent home when the table closes'
    print('errors', errs); assert not errs
    print('ENDGAME E2E OK')
    br.close()
