"""E2E: quick chat between 3 players (presets, emoji, free text + filter). Run with dev server on :3000."""
import os, time
from playwright.sync_api import sync_playwright
BASE = os.environ.get('BASE', 'http://localhost:3000')
OUT = os.path.join(os.path.dirname(__file__), '..', 'production', 'qa', 'evidence')
CHROME = os.environ.get('CHROME', '/usr/bin/google-chrome')
with sync_playwright() as p:
    br = p.chromium.launch(executable_path=CHROME, args=['--no-sandbox', '--autoplay-policy=no-user-gesture-required'])
    errors = []
    def ctx(**kw):
        pg = br.new_context(**kw).new_page()
        pg.on('pageerror', lambda e: errors.append(str(e)))
        return pg
    host = ctx(viewport={'width': 1440, 'height': 900})
    phone = ctx(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True, device_scale_factor=2)
    droid = ctx(viewport={'width': 412, 'height': 915}, is_mobile=True, has_touch=True, device_scale_factor=2)
    host.goto(BASE); host.fill('#name', 'Afiq Ilyasa Akmal'); host.click('[data-tab=create]'); host.click('#btn-create')
    host.wait_for_selector('#game:not(.hidden)'); code = host.inner_text('#room-code').strip()
    for pg, n in ((phone, 'Budi'), (droid, 'Citra')):
        pg.goto(f'{BASE}/?room={code}'); pg.fill('#name', n); pg.click('#btn-join'); pg.wait_for_selector('#game:not(.hidden)')
    time.sleep(1.5)
    host.click('[data-act=start]'); time.sleep(1.5)

    # phone: open chat, screenshot each tab, send a bluff preset
    phone.click('#btn-chat'); time.sleep(0.3); phone.screenshot(path=f'{OUT}/13-chat-presets-mobile.png')
    phone.click('[data-chat-tab=emoji]'); time.sleep(0.2); phone.screenshot(path=f'{OUT}/14-chat-emoji-mobile.png')
    phone.click('[data-chat-tab=preset]')
    phone.click('[data-chat-text="All-in nih, berani?"]')
    # droid: emoji
    droid.click('#btn-chat'); droid.click('[data-chat-tab=emoji]'); droid.click('[data-chat-emoji="🐔"]')
    # host: free text with a bad word via keyboard shortcut T
    host.keyboard.press('t'); host.click('[data-chat-tab=type]')
    host.fill('#chat-input', 'santai bro, anjing lo wkwk'); host.keyboard.press('Enter')
    time.sleep(1.6)
    phone.screenshot(path=f'{OUT}/15-chat-bubbles-mobile.png')
    host.screenshot(path=f'{OUT}/16-chat-bubbles-desktop.png')
    texts = phone.eval_on_selector_all('.bubble', 'els => els.map(e => e.textContent)')
    print('bubbles on phone:', texts)
    assert 'All-in nih, berani?' in texts and '🐔' in texts, texts
    assert 'santai bro, anjing lo wkwk' in texts, texts  # filter is off by default
    # cooldown on the client
    phone.click('#btn-chat'); phone.click('[data-chat-text="GG"]')
    phone.click('#btn-chat'); phone.click('[data-chat-text="GG"]')
    assert 'Tunggu' in phone.inner_text('#toast')
    # mute chat
    droid.click('#btn-menu'); droid.click('[data-act=toggle-chat]'); time.sleep(2.5)
    host.keyboard.press('t'); host.click('[data-chat-text="Takut ya?"]'); time.sleep(1.6)
    assert droid.eval_on_selector_all('.bubble', 'els => els.length') == 0
    log = host.inner_text('#log-list'); assert '💬 Budi: All-in nih, berani?' in log, log
    print('errors', errors); assert not errors
    print('CHAT E2E OK')
    br.close()
