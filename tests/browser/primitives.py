"""Playwright assertions for `tests/browser/primitives.mjs`."""
import json
import sys

from playwright.sync_api import expect, sync_playwright

from runtime import launch_browser


def run(origin, avatar_url):
    checks = []

    def ok(name):
        checks.append(name)

    with sync_playwright() as playwright:
        with launch_browser(playwright) as browser:
            page = browser.new_page()
            errors = []
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.goto(origin, wait_until='networkidle')
            log = lambda: page.evaluate('window.log')

            # 1. busy keeps focus and blocks activation, including implicit submission
            page.locator('#field').focus()
            page.keyboard.press('Tab')
            busy = page.locator('#busy')
            expect(busy).to_be_focused()
            page.evaluate('window.fx.setBusy(true)')
            expect(busy).to_be_focused()
            expect(busy).to_have_attribute('aria-busy', 'true')
            expect(busy).to_have_attribute('aria-disabled', 'true')
            assert busy.evaluate('b=>!b.disabled')
            page.keyboard.press('Enter')
            page.locator('#field').focus()
            page.keyboard.press('Enter')
            assert 'submit' not in log() and 'busy-click' not in log(), log()
            expect(page.locator('#more button')).to_have_attribute('aria-busy', 'true')
            assert page.locator('#more button').evaluate('b=>!b.disabled')
            page.evaluate('window.fx.setBusy(false)')
            busy.focus()
            page.keyboard.press('Enter')
            assert log()[-2:] == ['busy-click', 'submit'], log()
            ok('busy-keeps-focus-and-blocks')

            # 2. toggle semantics
            expect(page.locator('#fave')).to_have_attribute('aria-pressed', 'false')
            page.locator('#fave').click()
            expect(page.locator('#fave')).to_have_attribute('aria-pressed', 'true')
            assert page.locator('#plain').get_attribute('aria-pressed') is None
            ok('icon-toggle-semantics')

            # 3. chips
            assert page.get_by_role('button', name='just a tag').count() == 0
            page.get_by_role('button', name='移除 twilight', exact=True).click()
            assert log()[-1] == 'removed'
            ok('chip-label-and-remove-name')

            # 4. labelled select
            combo = page.get_by_role('combobox', name='性别', exact=True)
            expect(combo).to_be_visible()
            combo.click()
            listbox = page.get_by_role('listbox', name='性别', exact=True)
            expect(listbox).to_be_visible()
            page.keyboard.press('ArrowDown')
            page.keyboard.press('Enter')
            expect(combo).to_have_text('女', use_inner_text=True)
            assert combo.evaluate('b=>b.labels.length === 1 && !b.contains(b.labels[0])')
            ok('labelled-select')

            # 5. menu returns focus itself
            # Check the first transformed box, not just its matrix: transform-origin changes the former.
            offset = page.locator('#menu-anchor').evaluate(
                """anchor=>{
                  window.tier='standard';
                  const a=anchor.getBoundingClientRect();
                  window.fx.setMenu(true);
                  const menu=document.querySelector('[role=menu]');
                  const box=menu.getBoundingClientRect();
                  const dy=menu.style.top==='auto' ? box.bottom-a.top : box.top-a.bottom;
                  window.tier='off';
                  window.fx.setMenu(false);
                  return [box.left-a.left,dy,box.width-a.width,box.height-a.height];
                }"""
            )
            assert all(abs(d) < 1 for d in offset), offset
            ok('menu-morph-starts-at-anchor')
            page.locator('#menu-anchor').click()
            first = page.get_by_role('menuitem', name='复制链接')
            expect(first).to_be_focused()
            page.keyboard.press('Escape')
            expect(page.locator('#menu-anchor')).to_be_focused()
            page.locator('#menu-anchor').click()
            expect(first).to_be_focused()
            page.keyboard.press('Enter')
            expect(page.locator('#menu-anchor')).to_be_focused()
            assert log()[-1] == 'menu:copy', log()
            ok('menu-focus-return')

            # 6. tabs: automatic selects on arrow, manual only moves focus
            one = page.get_by_role('tab', name='一', exact=True)
            one.focus()
            page.keyboard.press('ArrowRight')
            two = page.get_by_role('tab', name='二', exact=True)
            expect(two).to_be_focused()
            expect(two).to_have_attribute('aria-selected', 'true')
            expect(page.get_by_role('tabpanel', name='二', exact=True)).to_be_visible()
            expect(page.get_by_role('tab', name='三 2 条未读', exact=True)).to_have_count(1)
            tab_a = page.get_by_role('tab', name='甲', exact=True)
            tab_a.focus()
            page.keyboard.press('ArrowRight')
            tab_b = page.get_by_role('tab', name='乙', exact=True)
            expect(tab_b).to_be_focused()
            expect(tab_b).to_have_attribute('aria-selected', 'false')
            assert not any(x.startswith('manual:') for x in log())
            page.keyboard.press('Enter')
            expect(tab_b).to_have_attribute('aria-selected', 'true')
            assert log()[-1] == 'manual:m2'
            ok('tabs-activation')

            # 7. one-time code: a whole code in one box, and no typing past the first empty box
            boxes = page.locator('#code1 input')
            boxes.nth(0).focus()
            page.keyboard.insert_text('123456')
            values = [boxes.nth(i).input_value() for i in range(6)]
            assert values == list('123456'), values
            boxes2 = page.locator('#code2 input')
            code_group = page.get_by_role('group', name='验证码乙')
            expect(code_group).to_have_accessible_description('验证码不正确')
            expect(code_group.locator('input[aria-invalid=true]')).to_have_count(6)
            boxes2.nth(4).click()
            expect(boxes2.nth(2)).to_be_focused()
            ok('code-input-autofill-and-focus')

            # 8. drop zone: its target is a layer, content controls are their own, drops are checked
            zone = page.get_by_role('button', name='拖放区', exact=True)
            inner = page.get_by_role('button', name='内部', exact=True)
            assert not zone.evaluate('(z)=>z.contains(document.getElementById("inner-btn"))')
            inner.click()
            assert log()[-1] == 'inner'
            page.evaluate(
                """()=>{
                  const target=document.getElementById('inner-btn').closest('[data-dropzone-content]').parentElement;
                  for (const [name,type] of [['a.txt','text/plain'],['b.png','image/png']]) {
                    const dt=new DataTransfer(); dt.items.add(new File(['x'],name,{type}));
                    target.dispatchEvent(new DragEvent('drop',{dataTransfer:dt,bubbles:true,cancelable:true}));
                  }
                }"""
            )
            assert log()[-2:] == ['reject:a.txt', 'file:b.png'], log()
            ok('drop-zone-structure-and-accept')

            # 9. count badge and checkbox: no entrance on mount, one on arrival
            cls = lambda sel: page.locator(sel).evaluate('e=>e.className')
            assert 'animate-control-pop' not in cls('#count > span')
            expect(page.locator('#count .sr-only')).to_have_text('3 条未读')
            page.evaluate('window.fx.setCount(0)')
            page.evaluate('window.fx.setCount(5)')
            assert 'animate-control-pop' in cls('#count > span')
            box = page.locator('#checkbox label > span > span').nth(1)
            assert 'animate-control-pop' not in box.evaluate('e=>e.className')
            page.evaluate('window.fx.setChecked(false)')
            page.evaluate('window.fx.setChecked(true)')
            assert 'animate-control-pop' in box.evaluate('e=>e.className')
            ok('entrance-only-on-change')

            # 10. cursor pager offers only pages that exist
            pages = lambda sel: page.locator(sel + ' button[aria-label^="第 "]').evaluate_all(
                'bs=>bs.map(b=>b.getAttribute("aria-label"))'
            )
            assert pages('#pager-a') == ['第 1 页'], pages('#pager-a')
            assert pages('#pager-b') == ['第 1 页', '第 2 页', '第 3 页', '第 4 页'], pages('#pager-b')
            ok('cursor-pager-window')

            page.locator('#pager-b [aria-current=page]').click()
            expect(page.locator('#pager-b input')).to_have_count(0)
            expect(page.locator('#pager-b [aria-current=page]')).to_have_text('3')
            pager = page.locator('#pager-jump')
            current = pager.locator('[aria-current=page]')
            field = pager.get_by_role('textbox')
            jump = pager.get_by_role('button', name='跳转', exact=True)
            current.click()
            expect(field).to_be_focused()
            for value in ('', '0', '-2', '1.5', '1e2', '1000'):
                field.fill(value)
                field.press('Enter')
                expect(jump).to_be_disabled()
            field.press('Escape')
            expect(current).to_be_focused()
            current.click()
            field.press('Enter')
            assert 'guard' not in log()
            current.click()
            field.fill('999')
            field.press('Enter')
            expect(current).to_have_text('999')
            expect(current).to_be_focused()
            current.click()
            field.fill('1')
            jump.click()
            expect(current).to_have_text('1')
            assert log().count('guard') == 2
            ok('page-jump-bounds-keyboard-and-guard')

            # A rejected discard prompt must not leave a focus request for a later page turn.
            page.evaluate('window.blockTurn = true')
            current.click()
            field.fill('2')
            field.press('Enter')
            expect(field).to_be_focused()
            expect(field).to_have_value('2')
            field.press('Escape')
            page.evaluate('window.blockTurn = false')
            following = pager.get_by_role('button', name='下一页', exact=True)
            following.click()
            expect(current).to_have_text('2')
            expect(following).to_be_focused()
            ok('page-jump-rejected-guard-keeps-focus')

            # The outgoing copy must show the actual draft, but cannot take focus or
            # become the next draft if the pager is reopened before it has faded out.
            page.evaluate("window.tier='standard'")
            current.hover()
            expect(current).to_have_accessible_description('跳转到指定页，共 999 页')
            current.click()
            page.mouse.move(0, 0)
            expect(field).to_be_focused()
            expect(pager.locator('[inert]')).to_have_count(0)
            field.fill('42')
            result = pager.evaluate(
                """async pager => {
                  pager.querySelector('[aria-label="取消跳转"]').click();
                  await Promise.resolve();
                  const button = pager.querySelector('[aria-current=page]');
                  const old = pager.querySelector('[inert][aria-hidden=true] input');
                  const exit = old.closest('[inert]').getAnimations()[0];
                  exit.pause();
                  exit.currentTime = exit.effect.getTiming().duration / 4;
                  const opacity = +getComputedStyle(old.closest('[inert]')).opacity;
                  const restored = document.activeElement === button;
                  button.click();
                  await Promise.resolve();
                  const input = pager.querySelector('input');
                  const fade = pager.getAnimations({subtree:true}).find(a =>
                    a.effect.target.contains(input) && a.effect.getKeyframes()[0].opacity != null);
                  return {restored, draft:old.value === "42", fresh:input.value === "2",
                    selected:document.activeElement === input && input.selectionStart === 0 && input.selectionEnd === 1,
                    inert:!!pager.querySelector('[inert][aria-hidden=true] [aria-current=page]'),
                    reversed:fade.effect.getTiming().delay === 0 && opacity > 0 && opacity < 1 &&
                      Math.abs(+fade.effect.getKeyframes()[0].opacity - opacity) < 0.001};
                }"""
            )
            assert all(result.values()), result
            page.evaluate("window.tier='off'")
            field.press('Escape')
            expect(current).to_be_focused()
            expect(pager.locator('input')).to_have_count(0)
            assert current.get_attribute('aria-describedby') is None
            page.keyboard.press('Tab')
            page.keyboard.press('Shift+Tab')
            expect(current).to_have_accessible_description('跳转到指定页，共 999 页')
            ok('page-jump-inert-draft-and-interrupted-return')

            # 11. switch: the label names it, the supporting line describes it
            sw = page.get_by_role('switch', name='开关', exact=True)
            expect(sw).to_have_accessible_description('说明文字')
            sw.click()
            expect(sw).to_be_checked()
            ok('switch-name-and-description')

            # 12. a fill status is the page heading
            expect(page.locator('#fill h1')).to_have_text('页面不存在')
            ok('fill-title-is-h1')

            # 13. avatar: a failed URL does not poison the next one
            page.locator('#avatar').scroll_into_view_if_needed()
            page.wait_for_function('!document.querySelector("#avatar img")')
            page.evaluate('(src)=>window.fx.setAvatar(src)', avatar_url)
            expect(page.locator('#avatar img')).to_have_count(1)
            page.wait_for_function(
                '()=>{const i=document.querySelector("#avatar img");return Boolean(i&&i.complete&&i.naturalWidth>0);}'
            )
            ok('avatar-retry-per-url')

            # 14. sign-in state opens nothing by itself, and opens the dialog on demand
            assert not any(x.startswith('auth:') for x in log())
            expect(page.locator('#signin')).to_contain_text('需要登录')
            page.locator('#signin').get_by_role('button', name='登录', exact=True).click()
            assert log()[-1] == 'auth:login'
            ok('sign-in-required')

            # 15. clearable search keeps the caret in the field
            search = page.get_by_role('searchbox', name='筛选')
            search.fill('abc')
            page.get_by_role('button', name='清除', exact=True).click()
            expect(search).to_have_value('')
            expect(search).to_be_focused()
            ok('search-clear')

            # 16. password toggle, and the field keeps focus
            pwd = page.get_by_label('密码', exact=True)
            pwd.fill('secret')
            pwd.focus()
            page.get_by_role('button', name='显示密码', exact=True).click()
            expect(pwd).to_have_attribute('type', 'text')
            expect(pwd).to_be_focused()
            expect(page.get_by_role('button', name='隐藏密码', exact=True)).to_have_count(1)
            ok('password-toggle')

            # 17. Only draft completion opts into forward Tab; commands need explicit confirmation.
            combo_input = page.locator('#combo')
            combo_input.focus()
            page.keyboard.type('ap')
            expect(page.get_by_role('listbox', name='建议')).to_be_visible()
            assert combo_input.get_attribute('aria-activedescendant') is None
            page.keyboard.press('Enter')
            assert log()[-1] == 'enter:ap' and not any(x.startswith('pick:') for x in log()), log()
            combo_input.fill('')
            page.keyboard.type('ap')
            page.keyboard.press('ArrowDown')
            active = combo_input.get_attribute('aria-activedescendant')
            assert active and page.locator(f'[id="{active}"]').inner_text() == 'apple'
            page.keyboard.press('Enter')
            assert log()[-1] == 'pick:apple', log()
            combo_input.fill('')
            page.keyboard.type('ap')
            page.keyboard.press('ArrowDown')
            page.keyboard.press('ArrowDown')
            page.keyboard.press('Tab')
            assert log()[-1] == 'pick:apricot', log()
            expect(page.locator('#after-combo')).to_be_focused()
            for key, draft in [("Shift+Tab", "ap"), ("Tab", "b")]:
                combo_input.focus()
                combo_input.fill("")
                page.keyboard.type(draft)
                page.keyboard.press("ArrowUp")
                previous_log = log()
                page.keyboard.press(key)
                expect(combo_input).not_to_be_focused()
                expect(combo_input).to_have_value(draft)
                assert log() == previous_log, log()
            combo_input.focus()
            combo_input.fill('')
            page.keyboard.type('b')
            expect(page.get_by_role('listbox', name='建议')).to_be_visible()
            page.keyboard.press('Escape')
            expect(page.get_by_role('listbox', name='建议')).to_have_count(0)
            page.keyboard.press('ArrowDown')
            expect(combo_input).to_have_attribute('aria-expanded', 'true')
            page.evaluate('window.lockCombo(true)')
            expect(combo_input).to_have_attribute('aria-expanded', 'false')
            expect(page.get_by_role('listbox', name='建议')).to_have_count(0)
            assert combo_input.get_attribute('aria-activedescendant') is None
            previous_log = log()
            for key in ('ArrowDown', 'Enter', 'Tab'):
                page.keyboard.press(key)
            assert log() == previous_log, log()
            page.evaluate('window.lockCombo(false)')
            expect(combo_input).to_have_attribute('aria-expanded', 'false')
            ok('combobox-contract')

            # Committing clears the query and options in the same render. The inert list keeps its
            # current DOM through that commit, but a reversal must expose only the new answers.
            combo_input.focus()
            page.evaluate("window.tier='standard';window.editCombo('ap')")
            result = combo_input.evaluate(
                """async input=>{
                  const panel=()=>document.getElementById(input.getAttribute('aria-controls'));
                  const list=panel();
                  // Only the panel fade; the scrollbar subtree can have a non-ending scroll timeline.
                  await Promise.allSettled(list.getAnimations().map(a=>a.finished));
                  const rows=[...list.querySelectorAll('[role=option]')];
                  const height=list.offsetHeight;
                  rows[0].click();
                  await Promise.resolve();
                  const held=list.inert && !input.value && !input.hasAttribute('aria-controls') &&
                    rows.length===2 && rows.every(row=>list.contains(row)) && list.offsetHeight===height;
                  const fold=list.querySelector('[data-list-surface]').getAnimations()[0];
                  fold.pause();
                  fold.currentTime=fold.effect.getTiming().duration*0.2;
                  window.editCombo('b');
                  const reversed=panel()===list && !list.inert && list.offsetHeight===height;
                  const fresh=rows.every(row=>!row.isConnected) && list.textContent==='banana';
                  const content=list.querySelector('[role=presentation]');
                  await Promise.allSettled([...list.getAnimations(),...content.getAnimations()].map(a=>a.finished));
                  return {held,reversed,fresh,focused:document.activeElement===input,
                    settled:panel()===list && !list.inert && list.offsetHeight<height};
                }"""
            )
            assert all(result.values()), result
            combo_input.press('ArrowDown')
            combo_input.press('Enter')
            assert log()[-1] == 'pick:banana', log()
            expect(combo_input).to_be_focused()
            expect(page.locator('[role=listbox][aria-label=建议]')).to_have_count(0)
            page.evaluate("window.tier='off'")
            ok('combobox-pick-holds-rows-until-reopen-or-unmount')

            # Navigation actions keep native link semantics, accessible labels and their caller's event.
            action = page.get_by_role('link', name='查看目标', exact=True)
            expect(action).to_have_attribute('href', '/destination')
            expect(action).to_have_attribute('target', '_blank')
            expect(action).to_have_attribute('rel', 'noopener noreferrer')
            expect(action).to_have_attribute('data-scroll', 'false')
            assert action.locator('button').count() == 0
            action.focus()
            page.keyboard.press('Enter')
            assert log()[-1] == 'action-link:false'
            action.click(modifiers=['Control'])
            assert log()[-1] == 'action-link:true'
            ok('navigation-actions-preserve-link-semantics')

            # Collapsing always removes interaction; an open panel still honors an enclosing lock.
            fold = page.locator('#fold')
            assert fold.evaluate('e=>e.inert')
            expect(fold).to_have_attribute('aria-hidden', 'true')
            page.evaluate('window.fx.setFold(true)')
            assert not fold.evaluate('e=>e.inert')
            page.locator('#fold-action').focus()
            expect(page.locator('#fold-action')).to_be_focused()
            page.evaluate('window.fx.setFold(true,true)')
            assert fold.evaluate('e=>e.inert')
            page.evaluate('window.fx.setFold(false)')
            assert fold.evaluate('e=>e.inert')
            ok('collapse-preserves-interaction-gates')

            # A second press cannot replay the action or dismiss the identical notice it raises.
            page.evaluate("window.tier='standard';window.fx.toast();window.fx.toast()")
            undo = page.get_by_role('button', name='撤销', exact=True)
            old = undo.get_attribute('aria-describedby')
            assert undo.evaluate(
                'async b=>{b.click();b.click();await new Promise(requestAnimationFrame);return !!b.closest("[inert]")}'
            )
            assert log().count('undo') == 1, log()
            expect(page.locator(f'#{old}')).to_have_count(0)
            expect(undo).to_have_accessible_description('已删除')
            # A previously raised page action must not open a dialog behind a viewer.
            page.evaluate("window.fx.enterViewer()")
            expect(undo).to_have_count(0)
            expect(page.get_by_role('status').filter(has_text='已删除')).to_have_count(1)
            page.evaluate("window.fx.exitViewer()")
            expect(undo).to_have_accessible_description('已删除')
            ok('toast-background-action-isolated-in-viewer')
            page.evaluate("window.tier='off'")
            ok('toast-action-and-repeat-during-exit')

            # Floating panels follow only their anchor's scroll chain. Scrolling their own
            # options or an unrelated list must not measure the anchor or undo its edge clamp.
            page.evaluate('window.fx.positioning()')
            panel = page.get_by_role('listbox', name='定位选项')
            expect(panel).to_be_visible()
            tip = page.get_by_role('tooltip', name='定位提示')
            expect(tip).to_be_visible()
            page.wait_for_timeout(100)
            page.evaluate(
                """()=>{
                  const a=document.getElementById('position-anchor');
                  const rect=a.getBoundingClientRect.bind(a);
                  window.anchorReads=0;
                  a.getBoundingClientRect=()=>{window.anchorReads++;return rect();};
                }"""
            )
            before = panel.bounding_box()
            assert before['x'] + before['width'] <= page.viewport_size['width'] - 11
            scroller = panel.locator('[data-popover-scroller]')
            assert scroller.evaluate('e=>{e.scrollTop=80;return e.scrollTop}') == 80
            page.locator('#unrelated-scroll').evaluate('e=>{e.scrollTop=80;}')
            page.wait_for_timeout(100)
            assert page.evaluate('window.anchorReads') == 0, page.evaluate('window.anchorReads')
            assert panel.bounding_box() == before
            tip_before = tip.bounding_box()
            page.locator('#anchor-scroll').evaluate('e=>{e.scrollTop=20;}')
            page.wait_for_function('window.anchorReads>0')
            page.wait_for_timeout(100)
            assert abs(panel.bounding_box()['y'] - (before['y'] - 20)) < 1
            assert abs(tip.bounding_box()['y'] - (tip_before['y'] - 20)) < 1
            page.locator('#anchor-scroll').evaluate('e=>{e.style.top="480px";window.dispatchEvent(new Event("resize"));}')
            page.wait_for_timeout(100)
            anchor_top = page.locator('#position-anchor').bounding_box()['y']
            upper = panel.bounding_box()
            assert abs(upper['y'] + upper['height'] - (anchor_top - 8)) < 1
            page.set_viewport_size({'width': 1280, 'height': 740})
            page.wait_for_timeout(100)
            resized = panel.bounding_box()
            assert abs(resized['y'] + resized['height'] - (anchor_top - 8)) < 1, (upper, resized)
            page.locator('#anchor-scroll').evaluate('e=>{e.scrollTop=200;}')
            expect(panel).to_have_count(0)
            ok('floating-panels-ignore-unrelated-scroll-and-follow-anchor')

            assert not errors, errors
            print(json.dumps({'ok': True, 'checks': checks}, ensure_ascii=False))


if __name__ == '__main__':
    run(sys.argv[1], sys.argv[2])
