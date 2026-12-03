"""E2E soundboard. Needs test clips public/sounds/faah.mp3 and vine-boom.mp3 present, dev server on :3000."""
import time
from playwright.sync_api import sync_playwright
B='http://localhost:3000'
with sync_playwright() as p:
    br=p.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox','--autoplay-policy=no-user-gesture-required'])
    errs=[]
    def ctx(**kw):
        c=br.new_context(**kw)
        c.add_init_script("""(()=>{const AC=window.AudioContext;window.__clips=0;const d=AC.prototype.decodeAudioData;AC.prototype.decodeAudioData=function(){window.__clips++;return d.apply(this,arguments)}})()""")
        pg=c.new_page(); pg.on('pageerror',lambda e:errs.append(str(e))); return pg
    host=ctx(viewport={'width':1440,'height':900}); phone=ctx(viewport={'width':390,'height':844},is_mobile=True,has_touch=True,device_scale_factor=2)
    host.goto(B); host.fill('#name','Afiq'); host.click('[data-tab=create]'); host.click('#btn-create'); host.wait_for_selector('#game:not(.hidden)')
    code=host.inner_text('#room-code').strip()
    phone.goto(f'{B}/?room={code}'); phone.fill('#name','Budi'); phone.click('#btn-join'); phone.wait_for_selector('#game:not(.hidden)')
    time.sleep(1.5)
    phone.click('#btn-chat'); phone.click('[data-chat-tab=sound]'); time.sleep(0.3)
    labels=phone.eval_on_selector_all('.sound-grid button','els=>els.map(e=>e.innerText.replace(/\\n/g," "))')
    print('buttons:',labels)
    assert any('FAAAH' in l for l in labels) and any('Vine Boom' in l for l in labels)
    assert not any('DUMM' in l for l in labels), 'missing files must be hidden'
    phone.screenshot(path='/tmp/sb-panel.png')
    phone.click('[data-chat-sound=faah]'); time.sleep(1.8)
    bub=host.eval_on_selector_all('.bubble','els=>els.map(e=>e.textContent)'); print('host bubbles:',bub)
    assert '😩 FAAAH' in bub
    host.screenshot(path='/tmp/sb-bubble.png')
    print('decoded clips host/phone:', host.evaluate('window.__clips'), phone.evaluate('window.__clips'))
    assert host.evaluate('window.__clips')>=1
    time.sleep(1); host.keyboard.press('t'); host.click('[data-chat-tab=sound]'); host.click('[data-chat-sound=s-airhorn]'); time.sleep(1.8)
    assert '📯 Airhorn' in phone.eval_on_selector_all('.bubble','els=>els.map(e=>e.textContent)')
    print('errors',errs); assert not errs; print('SOUNDBOARD E2E OK')
