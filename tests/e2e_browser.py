"""E2E smoke test: 3 real browser players (laptop + 2 phones) play through the UI.
Run: npm run dev (port 3000) then  python3 tests/e2e_browser.py
Screenshots land in production/qa/evidence/ (studio rule: visual stories need evidence).
"""
import os, sys, time
from playwright.sync_api import sync_playwright

BASE = os.environ.get('BASE', 'http://localhost:3000')
OUT = os.path.join(os.path.dirname(__file__), '..', 'production', 'qa', 'evidence')
os.makedirs(OUT, exist_ok=True)
CHROME = os.environ.get('CHROME', '/usr/bin/google-chrome')


def shot(page, name):
    page.screenshot(path=os.path.join(OUT, name + '.png'))


with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=CHROME, args=['--no-sandbox', '--autoplay-policy=no-user-gesture-required'])
    errors = []

    def ctx(**kw):
        c = browser.new_context(**kw)
        # count synthesised sounds so the test can assert SFX actually fire
        c.add_init_script("""(() => { const AC = window.AudioContext; if (!AC) return; window.__sfx = 0;
          const o = AC.prototype.createOscillator; AC.prototype.createOscillator = function () { window.__sfx++; return o.apply(this, arguments); }; })()""")
        pg = c.new_page()
        pg.on('pageerror', lambda e: errors.append(str(e)))
        pg.on('console', lambda m: m.type == 'error' and 'status of 404' not in m.text and errors.append(m.text))  # 404 = optional soundboard MP3 not added yet
        return pg

    host = ctx(viewport={'width': 1366, 'height': 768})
    phone = ctx(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True, device_scale_factor=2)
    droid = ctx(viewport={'width': 412, 'height': 915}, is_mobile=True, has_touch=True, device_scale_factor=2)

    host.goto(BASE)
    shot(host, '01-home-desktop')
    host.fill('#name', 'Afiq')
    host.click('[data-tab=create]')
    host.click('#btn-create')
    host.wait_for_selector('#game:not(.hidden)')
    code = host.inner_text('#room-code').strip()
    assert len(code) == 4, code
    print('room code', code)

    phone.goto(f'{BASE}/?room={code}')
    assert phone.input_value('#code') == code, 'invite link prefills code'
    shot(phone, '02-home-mobile-invite')
    phone.fill('#name', 'Budi')
    phone.click('#btn-join')
    phone.wait_for_selector('#game:not(.hidden)')

    droid.goto(BASE)
    droid.fill('#name', 'Citra')
    droid.fill('#code', code.lower())
    droid.click('#btn-join')
    droid.wait_for_selector('#game:not(.hidden)')

    time.sleep(1.6)
    shot(host, '03-lobby-desktop')
    shot(phone, '04-lobby-mobile')
    host.click('[data-act=start]')
    time.sleep(1.8)
    shot(host, '05-preflop-desktop')
    shot(phone, '06-preflop-mobile')
    shot(droid, '07-preflop-android')

    pages = [host, phone, droid]
    raised = False
    showdown = False
    for step in range(80):
        acted = False
        for pg in pages:
            if pg.query_selector('.act-row [data-act=fold]'):
                if not raised and pg.query_selector('[data-act=open-raise]:not([disabled])'):
                    pg.click('[data-act=open-raise]')
                    time.sleep(0.3)
                    shot(pg, '08-raise-panel-' + ('desktop' if pg is host else 'mobile'))
                    pg.click('[data-preset]')  # 1/2 pot
                    pg.click('[data-act=raise]')
                    raised = True
                else:
                    sel = '[data-act=check]' if pg.query_selector('[data-act=check]') else '[data-act=call]'
                    pg.click(sel)
                acted = True
                time.sleep(0.4)
                break
        info = host.inner_text('#hand-info')
        if 'Showdown' in info or 'Selesai' in info:
            showdown = True
            break
        if not acted:
            time.sleep(0.6)
    assert showdown, 'reached end of hand'
    time.sleep(1.4)
    shot(host, '09-showdown-desktop')
    shot(phone, '10-showdown-mobile')

    # chip conservation as seen by the UI
    chips = host.eval_on_selector_all('.seat .pchips', 'els => els.map(e => +e.textContent.replace(/\\./g, ""))')
    print('chips after hand', chips, sum(chips))
    assert sum(chips) == 3000, chips

    # next hand auto-starts
    time.sleep(7)
    assert 'Hand #2' in host.inner_text('#hand-info'), host.inner_text('#hand-info')

    # landscape phone
    land = ctx(viewport={'width': 844, 'height': 390}, is_mobile=True, has_touch=True, device_scale_factor=2)
    land.goto(BASE)
    # reuse phone's session in landscape to prove refresh/reconnect works
    sess = phone.evaluate("() => localStorage.getItem('holdem.session.v1')")
    land.evaluate(f"(s) => localStorage.setItem('holdem.session.v1', s)", sess)
    land.reload()
    land.wait_for_selector('#game:not(.hidden)')
    time.sleep(1.5)
    shot(land, '11-landscape-phone-reconnect')

    # menu sheet + leave
    phone.click('#btn-menu')
    time.sleep(0.3)
    shot(phone, '12-menu-mobile')
    phone.click('[data-act=close-sheet]')

    sfx = [pg.evaluate('window.__sfx || 0') for pg in (host, phone, droid)]
    print('sound nodes created per player:', sfx)
    assert all(n > 50 for n in sfx), sfx
    # mute toggle persists
    phone.click('#btn-sound')
    assert phone.inner_text('#btn-sound') == '🔇'
    phone.reload(); phone.wait_for_selector('#game:not(.hidden)')
    assert phone.inner_text('#btn-sound') == '🔇'
    print('JS errors:', errors)
    assert not errors, errors
    print('E2E OK')
    browser.close()
