"""Playwright assertions for `tests/browser/overlays.mjs`."""
import sys

from playwright.sync_api import expect, sync_playwright

from runtime import launch_browser


def run(origin):
    with sync_playwright() as playwright:
        with launch_browser(playwright) as browser:
            page = browser.new_page()
            errors = []
            page.on('pageerror', lambda error: errors.append(str(error) + '\n' + (error.stack or '')))
            page.goto(origin, wait_until='networkidle')

            # A fast lookup replaces the placeholder while the dialog is still scaled.
            sizes = page.evaluate(
                """async () => {
                  window.overlayTier=window.listTier='standard';
                  window.showSizedModal(100.25);
                  const content=document.querySelector('#sized-content'), box=content.parentElement;
                  const panel=box.closest('[role=dialog]');
                  const scaled=content.getBoundingClientRect().height;
                  window.showSizedModal(320.75);
                  await Promise.resolve(); // FollowHeight batches sibling height reads.
                  const [run]=box.getAnimations();
                  const start=parseFloat(getComputedStyle(box).height);
                  for(const a of panel.getAnimations()) a.finish();
                  run.finish();
                  const last=panel.getBoundingClientRect().height;
                  await run.finished;
                  const rest=panel.getBoundingClientRect().height;
                  window.overlayTier=window.listTier='off';
                  return {scaled,start,last,rest};
                }"""
            )
            assert sizes['scaled'] < 100 and sizes['start'] == 100.25, sizes
            assert abs(sizes['last'] - sizes['rest']) < 0.1, sizes
            page.keyboard.press('Escape')
            expect(page.get_by_role('dialog', name='Sized')).not_to_be_visible()

            page.get_by_role('button', name='Open modal', exact=True).click()
            outer = page.get_by_role('dialog', name='Outer', exact=True)
            expect(outer).to_be_focused()
            page.keyboard.press('Shift+Tab')
            expect(page.get_by_role('button', name='Last', exact=True)).to_be_focused()
            page.keyboard.press('Tab')
            expect(page.get_by_role('button', name='First', exact=True)).to_be_focused()
            page.locator('#outside').evaluate('(el)=>el.focus()')
            expect(outer).to_be_focused()

            page.evaluate(
                "window.realEditor=window.createRealEditor('#real-editor','<ul><li><p>First item</p></li><li><p>Second item</p></li></ul>')"
            )
            editor = page.locator('[role=textbox]')
            assert editor.evaluate('(el)=>el.tabIndex') == 0
            editor.get_by_text('Second item').click()
            page.keyboard.press('Tab')
            expect(editor).to_be_focused()
            assert editor.locator('li ul li').count() == 1, 'The editor must receive Tab as list indentation'
            page.evaluate("window.realEditor.commands.setContent('<p>Plain paragraph</p>')")
            editor.get_by_text('Plain paragraph').click()
            page.keyboard.press('Tab')
            expect(page.get_by_role('button', name='Last', exact=True)).to_be_focused()
            page.get_by_role('combobox').focus()
            page.evaluate('window.realEditor.destroy()')

            page.get_by_role('combobox').click()
            expect(page.get_by_role('listbox')).to_be_visible()
            page.evaluate('window.rerender()')
            page.keyboard.press('Escape')
            expect(page.get_by_role('listbox')).not_to_be_visible()
            expect(outer).to_be_visible()

            # No microtask between the opening commit, its first upward pose and a reversal.
            result = page.get_by_role('button', name='Menu', exact=True).evaluate(
                """anchor=>{
                  anchor.style.cssText='position:fixed;bottom:0;right:0';
                  const rect=anchor.getBoundingClientRect.bind(anchor);
                  let reads=0;
                  anchor.getBoundingClientRect=()=>{reads++;return rect()};
                  window.overlayTier='standard';
                  window.setMenu(true);
                  const menu=document.querySelector('[role=menu]');
                  delete anchor.getBoundingClientRect;
                  anchor.removeAttribute('style');
                  if(!menu) return null;
                  const up=!!menu.style.bottom && new DOMMatrix(getComputedStyle(menu).transform).f>0;
                  window.setMenu(false);
                  const held=menu.isConnected && menu.inert;
                  window.setMenu(true);
                  window.overlayTier='off';
                  return {reads,up,held,reopened:menu.isConnected && !menu.inert};
                }"""
            )
            assert result == {'reads': 1, 'up': True, 'held': True, 'reopened': True}, result
            expect(page.get_by_role('menuitem', name='Menu action')).to_be_focused()
            page.keyboard.press('Tab')
            expect(page.get_by_role('menuitem', name='Menu action')).not_to_be_visible()
            expect(page.get_by_role('button', name='Open inner', exact=True)).to_be_focused()
            page.get_by_role('button', name='Menu', exact=True).click()
            expect(page.get_by_role('menuitem', name='Menu action')).to_be_focused()
            page.keyboard.press('Shift+Tab')
            expect(page.get_by_role('menuitem', name='Menu action')).not_to_be_visible()
            expect(page.get_by_role('combobox')).to_be_focused()
            page.get_by_role('button', name='Menu', exact=True).click()
            expect(page.get_by_role('menuitem', name='Menu action')).to_be_focused()
            page.keyboard.press('Escape')
            expect(outer).to_be_visible()

            page.get_by_role('button', name='Open inner', exact=True).click()
            inner = page.get_by_role('dialog', name='Inner', exact=True)
            expect(inner).to_be_focused()
            page.evaluate('window.setInnerEscape(false);window.rerender()')
            page.keyboard.press('Escape')
            expect(inner).to_be_visible()
            expect(outer).to_be_visible()
            page.evaluate('window.setInnerEscape(true)')
            page.keyboard.press('Escape')
            expect(inner).not_to_be_visible()
            expect(page.get_by_role('button', name='Open inner', exact=True)).to_be_focused()
            page.keyboard.press('Escape')
            expect(outer).not_to_be_visible()
            expect(page.get_by_role('button', name='Open modal', exact=True)).to_be_focused()

            expect(page.locator('[role=dialog]')).to_have_count(0)
            assert page.evaluate('window.outerExits') == 1
            assert page.evaluate("()=>{window.openBoth();return document.querySelectorAll('[role=dialog]').length}") == 2
            expect(inner).to_be_focused()
            assert inner.evaluate('(el)=>Number(getComputedStyle(el.parentElement).zIndex)') > outer.evaluate(
                '(el)=>Number(getComputedStyle(el.parentElement).zIndex)'
            )
            page.keyboard.press('Escape')
            expect(inner).not_to_be_visible()
            expect(outer).to_be_visible()
            expect(outer).to_be_focused()
            page.keyboard.press('Escape')
            expect(outer).not_to_be_visible()

            for label, last in [('Drawer', 'Drawer close'), ('Detail', 'Detail back')]:
                page.get_by_role('button', name='Open ' + label.lower(), exact=True).click()
                panel = page.get_by_role('dialog', name=label, exact=True)
                expect(panel).to_be_focused()
                assert page.locator('main').evaluate('(el)=>el.inert')
                page.keyboard.press('Shift+Tab')
                expect(page.get_by_role('button', name=last, exact=True)).to_be_focused()
                page.keyboard.press('Escape')
                expect(panel).not_to_be_visible()
                expect(page.get_by_role('button', name='Open ' + label.lower(), exact=True)).to_be_focused()
                assert not page.locator('main').evaluate('(el)=>el.inert')

            # Uncontained modal layer beside live chrome.
            page.get_by_role('button', name='Open loose', exact=True).click()
            loose = page.get_by_role('dialog', name='Loose', exact=True)
            expect(loose).to_be_focused()
            page.keyboard.press('Shift+Tab')
            chrome = page.get_by_role('button', name='Chrome login', exact=True)
            expect(chrome).to_be_focused()
            page.wait_for_timeout(100)
            expect(chrome).to_be_focused()
            page.keyboard.press('Enter')
            login = page.get_by_role('dialog', name='Login', exact=True)
            expect(login).to_be_visible()
            page.keyboard.press('Escape')
            expect(login).not_to_be_visible()
            expect(chrome).to_be_focused()
            expect(loose).to_be_visible()
            page.keyboard.press('Escape')
            expect(loose).not_to_be_visible()
            expect(chrome).to_be_focused()

            page.get_by_role('button', name='Open loose', exact=True).click()
            expect(loose).to_be_focused()
            page.keyboard.press('Tab')
            page.keyboard.press('Tab')
            expect(page.get_by_role('button', name='Loose close', exact=True)).to_be_focused()
            page.keyboard.press('Escape')
            expect(loose).not_to_be_visible()
            expect(page.get_by_role('button', name='Open loose', exact=True)).to_be_focused()

            # Captcha failure, retry, drag protocol, reset completion/watchdog/cancel, touch protocol.
            open_guard = page.get_by_role('button', name='Open captcha', exact=True)
            captcha = page.get_by_role('dialog', name='安全验证')
            cancel = captcha.get_by_role('button', name='取消', exact=True)
            manual = captcha.get_by_role('button', name='改用滑块', exact=True)
            retry = captcha.get_by_role('button', name='重新获取验证码', exact=True)
            slider = captcha.locator('.cursor-grab:not(.pointer-events-none)')
            open_guard.click()
            expect(captcha).to_contain_text('验证码加载失败')
            expect(captcha).to_contain_text('请求失败，请稍后再试')
            expect(cancel).to_be_visible()
            page.evaluate('window.failGet=false')
            retry.click()
            expect(slider).to_be_visible()
            assert slider.get_attribute('tabindex') is None
            assert captcha.get_by_role('slider').count() == 0
            assert captcha.get_by_role('link').count() == 0
            assert '方向键' not in captcha.inner_text()
            slider.dispatch_event('keydown', {'key': 'End'})
            slider.dispatch_event('keydown', {'key': 'Enter'})
            assert page.evaluate('window.calls.length') == 0

            def drag_captcha():
                expect(captcha.locator('img[alt="验证码背景"]')).to_be_visible()
                expect(slider).to_be_visible()
                box = slider.bounding_box()
                assert box
                page.mouse.move(box['x'] + box['width'] / 2, box['y'] + box['height'] / 2)
                page.mouse.down()
                page.mouse.move(box['x'] + box['width'] / 2 + 80, box['y'] + box['height'] / 2 + 3, steps=10)
                page.mouse.up()

            drag_captcha()
            page.wait_for_function('window.verified === "fixture-token"')
            calls = page.evaluate('window.calls')
            assert len(calls) == 1 and calls[0]['x'] > 0 and calls[0]['id'].startswith('fixture-challenge-')
            track = [[point['x'], point['y'], point['t']] for point in calls[0]['trace']]
            assert track[0] == [0, 0, 0] and track[-1][0] == round(calls[0]['x']) and len(track) <= 150
            assert track[-1][1] == 3
            assert all(a[2] <= b[2] for a, b in zip(track, track[1:]))
            expect(captcha).not_to_be_visible()

            page.wait_for_timeout(300)
            page.evaluate('window.verifySuccess=false;window.verified=null')
            open_guard.click()
            expect(captcha.locator('img[alt="验证码背景"]')).to_be_visible()
            gets = page.evaluate('window.getCalls')
            drag_captcha()
            expect(captcha).to_contain_text('校验未通过')
            assert page.evaluate('window.verified') is None
            page.wait_for_function(f'window.getCalls > {gets}')
            assert page.evaluate('window.getCalls') == gets + 1
            expect(captcha.locator('img[alt="验证码背景"]')).to_be_visible()
            expect(slider).to_have_css('transform', 'matrix(1, 0, 0, 1, 0, 0)')
            expect(captcha).to_contain_text('校验未通过')

            page.evaluate('window.feedbackTier="standard"')
            gets = page.evaluate('window.getCalls')
            drag_captcha()
            page.wait_for_function('window.resetRuns.length===1')
            assert page.evaluate('window.getCalls') == gets
            page.evaluate('window.resetRuns[0].complete();window.resetRuns[0].complete()')
            page.wait_for_function(f'window.getCalls==={gets + 1}')
            page.wait_for_timeout(650)
            assert page.evaluate('window.getCalls') == gets + 1

            gets = page.evaluate('window.getCalls')
            drag_captcha()
            page.wait_for_function('window.resetRuns.length===2')
            page.wait_for_function(f'window.getCalls==={gets + 1}')
            assert page.evaluate('window.resetRuns[1].killed')
            page.evaluate('window.resetRuns[1].complete()')
            assert page.evaluate('window.getCalls') == gets + 1

            gets = page.evaluate('window.getCalls')
            drag_captcha()
            page.wait_for_function('window.resetRuns.length===3')
            cancel.click()
            expect(captcha).not_to_be_visible()
            assert page.evaluate('window.resetRuns[2].killed')
            page.evaluate('window.resetRuns[2].complete();window.feedbackTier="off"')
            page.wait_for_timeout(650)
            assert page.evaluate('window.getCalls') == gets

            # A pending get must release the cookie before a same-task reopen, even mid-exit.
            page.evaluate('window.overlayTier="standard";window.pendingGet=true;window.verifySuccess=true')
            open_guard.click()
            page.wait_for_function('!!window.resolveGet')
            expect(captcha).to_contain_text('正在加载验证码…')
            assert page.evaluate(
                """()=>{
                  const signal=window.getSignal;
                  if(signal.aborted)return false;
                  window.setCaptcha(false);
                  window.pendingGet=false;
                  window.setCaptcha(true);
                  return signal.aborted;
                }"""
            )
            expect(slider).to_be_visible()
            page.evaluate('window.resolveGet();window.pendingVerify=true')
            drag_captcha()
            page.wait_for_function('!!window.resolveVerify')
            expect(captcha).to_contain_text('正在验证…')
            assert page.evaluate("window.calls.at(-1).id==='fixture-challenge-'+window.getCalls")
            page.evaluate('window.rerender()')
            assert page.evaluate('!window.verifySignal.aborted')
            cancel.click()
            assert page.evaluate('window.verifySignal.aborted')
            page.evaluate('window.resolveVerify();window.pendingVerify=false;window.overlayTier="off"')
            expect(captcha).not_to_be_visible()
            assert page.evaluate('window.verified') is None, 'Cancelled verification must not log in during modal exit'

            # A rate limit or an unknown outcome requires an explicit retry. A broken image is not draggable.
            page.evaluate('window.limitGet=true')
            open_guard.click()
            expect(captcha).to_contain_text('请求过于频繁')
            page.evaluate('window.limitGet=false;window.brokenPiece=true')
            retry.click()
            expect(captcha).to_contain_text('图片无法显示')
            expect(slider).not_to_be_visible()
            page.evaluate('window.brokenPiece=false')
            for flag, message in [('limitVerify', '请求过于频繁'), ('timeoutVerify', '请求超时')]:
                gets = page.evaluate(f'window.{flag}=true;window.getCalls')
                retry.click()
                drag_captcha()
                expect(captcha).to_contain_text(message)
                page.evaluate(f'window.{flag}=false;window.rerender()')
                expect(retry).to_be_visible()
                assert captcha.inner_text().count(message) == 1
                assert page.evaluate('window.getCalls') == gets + 1
                assert page.evaluate('window.verified') is None
            cancel.click()

            open_guard.click()
            expect(slider).to_be_visible()
            slider.evaluate(
                """el=>{
                  const rect=el.getBoundingClientRect(), x=rect.left+rect.width/2, y=rect.top+rect.height/2;
                  const touch=(dx,dy,identifier=1)=>new Touch({identifier,target:el,clientX:x+dx,clientY:y+dy});
                  el.dispatchEvent(new TouchEvent('touchstart',{bubbles:true,cancelable:true,touches:[touch(0,0)],changedTouches:[touch(0,0)]}));
                  // Lifting a different finger must not submit or cancel this gesture.
                  document.dispatchEvent(new TouchEvent('touchend',{bubbles:true,cancelable:true,touches:[touch(0,0)],changedTouches:[touch(100,50,2)]}));
                  for(let step=1;step<=10;step++){
                    const point=touch(step*8,step*0.3);
                    document.dispatchEvent(new TouchEvent('touchmove',{bubbles:true,cancelable:true,touches:[point],changedTouches:[point]}));
                  }
                  document.dispatchEvent(new TouchEvent('touchend',{bubbles:true,cancelable:true,touches:[],changedTouches:[touch(80,3)]}));
                }"""
            )
            page.wait_for_function('window.verified === "fixture-token"')
            pointer = page.evaluate('window.calls.at(-1)')
            pointer_track = [[point['x'], point['y'], point['t']] for point in pointer['trace']]
            assert pointer_track[0] == [0, 0, 0] and pointer_track[-1][0] == round(pointer['x'])
            assert pointer_track[-1][1] == 3 and len(pointer_track) > 2

            # Login may reuse a server-issued slider, rate-limit the request, or verify automatically.
            page.evaluate('window.verified=null;window.loginAccount="trusted"')
            page.evaluate("Object.defineProperty(crypto,'subtle',{value:undefined,configurable:true})")
            open_guard.click()
            expect(slider).to_be_visible()
            expect(captcha).to_contain_text('已改用滑块')
            assert page.evaluate('window.guardStarts') == 0
            cancel.click()

            gets = page.evaluate('delete crypto.subtle;window.loginAccount="slider";window.getCalls')
            open_guard.click()
            expect(slider).to_be_visible()
            assert page.evaluate('window.getCalls') == gets + 1
            cancel.click()
            page.evaluate('window.loginAccount="limited"')
            open_guard.click()
            expect(captcha).to_contain_text('请求过于频繁')
            expect(manual).not_to_be_visible()
            assert page.evaluate('window.getCalls') == gets + 1
            cancel.click()

            # Manual switch during challenge creation aborts it before the slider request starts.
            page.evaluate('window.loginAccount="pending"')
            open_guard.click()
            page.wait_for_function('!!window.resolveGuard')
            expect(captcha).to_contain_text('等待时间较长，可改用滑块')
            page.evaluate("window.guardSignal.addEventListener('abort',()=>window.getsAtAbort=window.getCalls)")
            manual.click()
            expect(captcha).to_be_focused()
            expect(slider).to_be_visible()
            expect(captcha).to_contain_text('已改用滑块')
            assert page.evaluate('window.getsAtAbort===window.getCalls-1')
            page.evaluate('window.resolveGuard();window.rerender()')
            expect(slider).to_be_visible()
            assert page.evaluate('window.guardChecks') == 0
            cancel.click()

            # A verification refusal can step up; HTTP 429 cannot issue another request on rerender.
            for status in (429, 403):
                page.evaluate('window.loginAccount="trusted";window.finishGuard=null')
                open_guard.click()
                page.wait_for_function('!!window.finishGuard')
                starts, gets = page.evaluate('[window.guardStarts,window.getCalls]')
                page.evaluate(f'window.finishGuard({status})')
                if status == 429:
                    expect(captcha).to_contain_text('请求过于频繁')
                    expect(manual).not_to_be_visible()
                    expect(slider).not_to_be_visible()
                else:
                    expect(slider).to_be_visible()
                    expect(captcha).to_contain_text('已改用滑块')
                page.evaluate('window.rerender()')
                assert page.evaluate('window.guardStarts') == starts
                assert page.evaluate('window.getCalls') == gets + (status == 403)
                cancel.click()

            for action in ('switch', 'cancel', 'pass'):
                page.evaluate('window.loginAccount="trusted";window.finishGuard=null')
                open_guard.click()
                page.wait_for_function('!!window.finishGuard')
                expect(manual).to_be_visible()
                if action == 'pass':
                    expect(captcha).not_to_contain_text('等待时间较长')
                    page.evaluate('window.finishGuard()')
                    page.wait_for_function('window.verified==="auto-token"')
                else:
                    (manual if action == 'switch' else cancel).click()
                    assert page.evaluate('window.guardSignal.aborted')
                    page.evaluate('window.finishGuard()')
                    if action == 'switch':
                        expect(slider).to_be_visible()
                        cancel.click()
                    assert page.evaluate('window.verified') is None
                expect(captcha).not_to_be_visible()

            assert not errors, errors
            print(
                'PASS: modal height handoff, Tab boundaries, portal focus, topmost Escape, simultaneous nesting and paint order, '
                'same-task portal open/reopen, upward placement, reversal, real editor Tab, menu Tab exits, '
                'callback updates, disabled Escape, nested restoration, '
                'drawer/detail isolation, uncontained layer beside live chrome, captcha failure/retry/cancel, '
                'reset completion/watchdog/closing, mouse and touch protocol, no keyboard/contact entry, '
                'abort/reopen, image failure, timeout, PonyGuard automatic verification, step-up, '
                'manual switch before and after issue, rate limits without automatic retries'
            )


if __name__ == '__main__':
    run(sys.argv[1])
