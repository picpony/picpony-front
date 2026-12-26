"""Playwright assertions for `tests/browser/uiForms.mjs`."""
import json
import sys

from playwright.sync_api import expect, sync_playwright

from runtime import launch_browser


def run(origin):
    with sync_playwright() as playwright:
        with launch_browser(playwright) as browser:
            page = browser.new_page()
            errors = []
            page.on('pageerror', lambda error: errors.append(str(error) + '\n' + (error.stack or '')))
            page.on('console', lambda message: print(message.text) if message.type == 'error' else None)
            page.goto(origin, wait_until='networkidle')
            assert not errors, errors

            editor = page.locator('[role=textbox]')
            expect(editor).to_have_attribute('contenteditable', 'false')
            expect(editor).to_have_attribute('role', 'textbox')
            expect(editor).to_have_attribute('aria-multiline', 'true')
            expect(editor).to_have_attribute('aria-label', 'Fixture editor')
            assert page.locator('#editor-fixture button[data-tooltip]:not([aria-label])').count() == 0
            assert page.locator("#editor-fixture button[data-menu-key='group-image']:not([aria-label])").count() == 0
            page.evaluate("window.updateEditor({disabled:false,callback:'second'})")
            expect(editor).to_have_attribute('contenteditable', 'true')
            editor.fill('Changed content')
            page.wait_for_function(
                "window.editorChanges.some(x=>x.value==='Changed content'&&x.callback==='second')"
            )
            page.evaluate("window.updateEditor({value:''})")
            expect(editor).to_have_text('')
            for _ in range(3):
                page.evaluate('window.updateEditor({show:false})')
                page.evaluate('window.updateEditor({show:true})')
                expect(page.locator('[role=textbox]')).to_have_count(1)

            field = page.get_by_role('textbox', name='Fixture field', exact=True)
            assert (
                field.evaluate(
                    "el=>el.getAttribute('aria-describedby').split(' ').map(id=>document.getElementById(id).textContent).join(' ')"
                )
                == 'Additional hint Required format'
            )
            area = page.get_by_role('textbox', name='Fixture textarea', exact=True)
            assert 'Fixture validation error' in area.evaluate(
                "el=>document.getElementById(el.getAttribute('aria-describedby')).textContent"
            )
            invalid = page.get_by_role('combobox', name='Form selection')
            expect(invalid).to_have_attribute('aria-invalid', 'true')
            expect(invalid).to_have_accessible_description('Please choose a model')
            expect(page.get_by_role('combobox', name='Duplicate names')).to_have_text('B · Daily')
            assert page.get_by_role('progressbar', name='Unknown progress').get_attribute('aria-valuenow') is None
            expect(page.get_by_role('progressbar', name='Bounded progress')).to_have_attribute('aria-valuenow', '100')

            select = page.get_by_role('combobox', name='Fixture selection')
            select.click()
            assert (
                select.evaluate("el=>document.getElementById(el.getAttribute('aria-activedescendant')).textContent").strip()
                == 'Available middle'
            )
            for key in ('End', 'Home'):
                page.keyboard.press(key)
                assert (
                    select.evaluate(
                        "el=>document.getElementById(el.getAttribute('aria-activedescendant')).getAttribute('aria-disabled')"
                    )
                    != 'true'
                )
            page.evaluate('window.updateSelection({disabled:true})')
            expect(page.get_by_role('listbox')).not_to_be_visible()

            def open_login(name='Fixture'):
                page.evaluate("window.__loginInput=document.querySelector('#auth-login-f1')")
                page.evaluate("window.auth.openAuth('login')")
                page.wait_for_function(
                    "(()=>{const f=document.querySelector('#auth-login-f1');return !!f&&f!==window.__loginInput})()"
                )
                dialog = page.get_by_role('dialog', name='登录', exact=True)
                dialog.locator('#auth-login-f1').fill(name)
                dialog.locator('#auth-login-f2').fill('Password123')
                dialog.get_by_role('button', name='登录', exact=True).click()
                challenge = page.get_by_role('button', name='Pass captcha')
                expect(challenge).to_have_attribute('data-mode', 'auto')
                challenge.click()
                return dialog

            def response(index, token):
                page.evaluate(
                    '([i,t])=>window.respond(i,{token:t,csrf_token:"csrf-"+t,expires_in:3600})',
                    [index, token],
                )

            # A phone's CSS-hidden illustration must not mount; crossing the breakpoint shows it cleanly.
            auth_renders = page.evaluate('window.authConsumerRenders')
            page.set_viewport_size({'width': 390, 'height': 900})
            page.evaluate("window.auth.openAuth('login')")
            login = page.get_by_role('dialog', name='登录', exact=True)
            expect(login).to_be_visible()
            expect(login.get_by_role('checkbox')).to_have_count(0)
            expect(login.locator('input[autocomplete=one-time-code]')).to_have_count(0)
            expect(login.get_by_role('button', name='忘记密码？', exact=True)).to_be_visible()
            expect(page.locator('[data-auth-artwork]')).to_have_count(0)
            assert page.evaluate('window.authArtworkMounts') == 0
            login.locator('#auth-login-f1').fill('Preserved through resize')
            page.set_viewport_size({'width': 1440, 'height': 900})
            expect(page.locator('[data-auth-artwork]')).to_have_count(1)
            expect(login.locator('#auth-login-f1')).to_have_value('Preserved through resize')
            page.set_viewport_size({'width': 390, 'height': 900})
            expect(page.locator('[data-auth-artwork]')).to_have_count(0)
            page.evaluate('window.auth.closeAuth()')
            expect(login).not_to_be_visible()
            page.set_viewport_size({'width': 1440, 'height': 900})

            # Closing invalidates synchronously, even before the exit animation unmounts.
            open_login()
            page.wait_for_function('window.requests.length===1')
            page.evaluate('window.auth.closeAuth()')
            response(0, 'cancelled-token')
            page.wait_for_timeout(50)
            assert page.evaluate("localStorage.getItem('user_info')") is None
            assert page.evaluate('window.toasts.length') == 0

            # A cached reopen must yield deferred auto-focus to an already focused field.
            focus = page.evaluate(
                """async () => {
                  const request=window.requestAnimationFrame,cancel=window.cancelAnimationFrame;
                  const frames=new Map();let next=-1;
                  window.requestAnimationFrame=callback=>{const id=next--;frames.set(id,callback);return id;};
                  window.cancelAnimationFrame=id=>{if(!frames.delete(id))cancel(id);};
                  try {
                    window.openAuthNow();
                    document.querySelector('#auth-login-f2').focus();
                  } finally {
                    window.requestAnimationFrame=request;window.cancelAnimationFrame=cancel;
                  }
                  await new Promise(resolve=>{for(const callback of frames.values())request(callback);request(resolve);});
                  return {held:frames.size,active:document.activeElement?.id};
                }"""
            )
            assert focus['held'] > 0, focus
            assert focus['active'] == 'auth-login-f2', focus
            page.evaluate('window.auth.closeAuth()')

            # The newer attempt owns the session even if the cancelled one returns later.
            open_login('Older')
            page.wait_for_function('window.requests.length===2')
            page.evaluate('window.auth.closeAuth()')
            open_login('Newer')
            page.wait_for_function('window.requests.length===3')
            response(2, 'newer-token')
            page.wait_for_function("JSON.parse(localStorage.getItem('user_info'))?.token==='newer-token'")
            response(1, 'older-token')
            page.wait_for_timeout(50)
            assert page.evaluate("JSON.parse(localStorage.getItem('user_info')).token") == 'newer-token'

            # Token A -> B -> A is still a different session and cannot revive the attempt.
            page.evaluate('window.changeSession(null)')
            open_login()
            page.wait_for_function('window.requests.length===4')
            page.evaluate("window.changeSession('other-token');window.changeSession(null)")
            response(3, 'aba-token')
            page.wait_for_timeout(50)
            assert page.evaluate("localStorage.getItem('user_info')") is None
            page.evaluate('window.auth.closeAuth()')

            # Switching forms invalidates a delayed response and does not switch back.
            open_login()
            page.wait_for_function('window.requests.length===5')
            page.evaluate("window.auth.switchView('reset')")
            response(4, 'replaced-token')
            page.wait_for_timeout(50)
            expect(page.get_by_role('dialog', name='找回密码', exact=True)).to_be_visible()
            assert page.evaluate("localStorage.getItem('user_info')") is None
            page.evaluate('window.auth.closeAuth()')

            # Register, then cancel while email verification is pending.
            page.evaluate("window.auth.openAuth('register')")
            dialog = page.get_by_role('dialog', name='注册', exact=True)
            dialog.locator('#auth-register-f1').fill('NewMember')
            dialog.locator('#auth-register-f2').fill('member@example.test')
            dialog.locator('#auth-register-f3').fill('Password123')
            dialog.get_by_role('button', name='注册', exact=True).click()
            page.get_by_role('button', name='Pass captcha').click()
            page.wait_for_function('window.requests.length===6')
            page.evaluate('window.respond(5,{verification:"fixture-verification",expires_in:600,retry_after:60})')
            code = page.get_by_role('group', name='邮箱验证码').locator('input')
            for i, char in enumerate('123456'):
                code.nth(i).fill(char)
            expect(page.get_by_role('dialog', name='验证邮箱', exact=True)).to_be_visible()
            page.wait_for_function('window.requests.length===7')
            page.evaluate('window.auth.closeAuth()')
            response(6, 'cancelled-verification')
            page.wait_for_timeout(50)
            assert page.evaluate("localStorage.getItem('user_info')") is None
            assert page.evaluate('window.authConsumerRenders') == auth_renders

            # Image-search results cannot navigate after its dialog has been dismissed.
            page.evaluate('window.setSearchOpen(true)')
            search = page.get_by_role('dialog', name='以图搜图', exact=True)
            search.locator('input[type=file]').set_input_files(
                {'name': 'fixture.png', 'mimeType': 'image/png', 'buffer': b'fixture-image'}
            )
            search.get_by_role('button', name='开始搜索', exact=True).click()
            page.wait_for_function('window.requests.length===8')
            search.get_by_role('button', name='取消', exact=True).click()
            page.evaluate('window.requests[7].resolve({searchQuery:"should-not-navigate"})')
            page.wait_for_timeout(50)
            assert page.evaluate('window.navigations.length') == 0

            page.evaluate('window.openBrokenCrop()')
            crop = page.get_by_role('dialog', name='调整图片', exact=True)
            expect(crop).to_contain_text('图片加载失败')
            expect(crop).to_contain_text('无法读取此图片')
            expect(crop.get_by_role('button', name='确认', exact=True)).to_be_disabled()
            crop.get_by_role('button', name='重新选择', exact=True).click()
            expect(crop).not_to_be_visible()

            page.evaluate('void window.askConfirm();void window.askPrompt()')
            page.evaluate('window.hideQuestions()')
            page.wait_for_function('window.confirmResult===false&&window.promptResult===null')
            # Only the original submit may request automatic verification. A refused proof
            # reopens an ordinary slider; it cannot trigger a background login loop.
            before = page.evaluate('window.requests.length')
            open_login('Returning')
            page.wait_for_function("n=>window.requests.length===n+1", arg=before)
            page.evaluate('window.requests.at(-1).reject({kind:"http",status:400,code:"CAPTCHA_REQUIRED"})')
            challenge = page.get_by_role('button', name='Pass captcha')
            expect(challenge).to_have_attribute('data-mode', 'slider')
            assert page.evaluate('window.requests.length') == before + 1
            page.evaluate('window.auth.closeAuth()')

            assert not errors, errors
            print(
                json.dumps(
                    {
                        'ok': True,
                        'checks': [
                            'auth-stable-actions',
                            'auth-artwork-visibility',
                            'auth-no-device-prompt',
                            'auth-refused-proof-requires-slider',
                            'auth-close',
                            'auth-focus-after-reopen',
                            'auth-replacement',
                            'auth-session-aba',
                            'auth-email-cancel',
                            'editor-initial-disabled',
                            'editor-controlled-clear',
                            'editor-current-callback',
                            'editor-remount',
                            'editor-accessible-dom',
                            'field-descriptions',
                            'select-disabled-options',
                            'select-disabled-while-open',
                            'progress-nonfinite',
                            'image-search-cancel',
                            'image-cropper-corrupt-file',
                            'confirm-prompt-unmount',
                        ],
                    },
                    ensure_ascii=False,
                )
            )


if __name__ == '__main__':
    run(sys.argv[1])
