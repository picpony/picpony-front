"""Editor menus, dialog commands, selection and motion on real production routes."""
import io
import json
import sys
import traceback

from PIL import Image
from playwright.sync_api import expect, sync_playwright

from fixtures import USER, GalleryFixtures, create_context
from runtime import launch_browser, output_dir, parse_runner_args

MOTION_RECORDER = """(() => {
  window.__editorMotion = [];
  const animate = Element.prototype.animate;
  Element.prototype.animate = function(frames, options) {
    const animation = animate.call(this, frames, options);
    if (this.matches('[role=dialog], [role=menu]')) {
      window.__editorMotion.push({role:this.getAttribute('role'),
        label:this.getAttribute('aria-label') || document.getElementById(this.getAttribute('aria-labelledby'))?.textContent,
        frames, duration: typeof options === 'number' ? options : options?.duration});
    }
    return animation;
  };
})()"""


def settle(panel):
    panel.evaluate(
        '(el)=>Promise.allSettled(el.getAnimations({subtree:true}).filter(a=>!(a.timeline&&"source" in a.timeline)).map(a=>a.finished))'
    )


def check_editor_focus(editor):
    # A portalled tool keeps the whole writing surface active. No geometry change.
    settle(editor)
    active, ring, radius = editor.evaluate("""el => {
        const indicator = getComputedStyle(el, '::after');
        return [indicator.opacity, indicator.boxShadow, indicator.borderRadius];
    }""")
    assert active == '1' and '0px 0px 0px 2px' in ring and radius == '8px', (active, ring, radius)


def check_toolbar(page, editor, text, width, motion):
    toolbar = editor.get_by_role('toolbar', name='格式')
    bold = toolbar.get_by_role('button', name='加粗', exact=True)
    more = toolbar.get_by_role('button', name='更多格式', exact=True)
    size = 48 if width < 500 else 32
    expect(toolbar).to_have_css('height', f'{size}px')
    expect(text).to_have_css('padding-left', '12px' if width < 640 else '16px')
    expect(bold).to_have_attribute('aria-pressed', 'false')
    expect(bold).to_have_css('border-top-left-radius', '50%')
    expect(bold.locator('svg')).to_have_css('width', '20px')
    if width >= 500:
        bold.hover()
        page.mouse.down()
        expect(bold.locator('[data-ripple-host] .ripple')).to_have_count(1)
        expect(bold).to_have_css('border-top-left-radius', '8px')
        page.mouse.up()
    else:
        bold.tap()
    expect(bold).to_have_attribute('aria-pressed', 'true')
    expect(bold).to_have_css('border-top-left-radius', '12px')
    expect(text).to_be_focused()
    bold.click()
    expect(bold).to_have_attribute('aria-pressed', 'false')

    positions = '''bar => [...bar.querySelectorAll('button')].filter(b => !b.closest('[inert]'))
        .map(b => [b.getAttribute("aria-label"), b.offsetLeft, b.offsetTop, b.offsetWidth, b.offsetHeight])'''
    first = toolbar.evaluate(positions)
    assert all(button[-2:] == [size, size] for button in first), first
    if more.count():
        expect(more).to_have_attribute('aria-expanded', 'false')
        expect(toolbar.get_by_role('button', name='重做', exact=True)).to_have_count(0)
        toolbar.evaluate('''bar => {
            window.__toolbarTransitions = [];
            bar.addEventListener('transitionrun', e => window.__toolbarTransitions.push(e.propertyName));
        }''')
        if width < 500:
            more.tap()
        else:
            more.click()
        expect(more).to_have_attribute('aria-expanded', 'true')
        expect(text).to_be_focused()
        settle(toolbar)
        expanded = toolbar.evaluate(positions)
        assert expanded[:len(first)] == first and len(expanded) == 20, expanded
        expect(more.locator('svg')).to_have_css('rotate', '180deg')
        tracks = page.evaluate('window.__toolbarTransitions')
        if motion == 'off':
            assert not tracks, tracks
        else:
            assert 'grid-template-rows' in tracks and 'rotate' in tracks, tracks
    else:
        assert len(first) == 19, first
    assert toolbar.evaluate('bar => bar.scrollWidth <= bar.clientWidth')


def open_color(page, editor, name='文字颜色'):
    if not editor.get_by_role('button', name=name, exact=True).count():
        editor.get_by_role('button', name='更多格式', exact=True).click()
    editor.get_by_role('button', name=name, exact=True).click()
    panel = page.get_by_role('dialog', name=name, exact=True)
    expect(panel).to_be_visible()
    return panel


def edit_link_address(page, text, url):
    menu = page.get_by_role('menu', name='链接操作', exact=True)
    expect(menu).to_be_visible()
    menu.get_by_role('menuitem', name='修改链接', exact=True).click()
    edit = page.get_by_role('dialog', name='修改链接', exact=True)
    expect(edit).to_be_visible()
    edit.get_by_label('链接地址', exact=False).fill(url)
    edit.get_by_role('button', name='保存', exact=True).click()
    expect(text.locator('a')).to_have_attribute('href', url)


def check_link_selection(page, editor, text):
    # Change only the selected words. A literal label is not HTML, and a single undo
    # restores the original text rather than leaving an unlinked replacement behind.
    text.fill('阅读小马故事。')
    text.press('End')
    text.press('ArrowLeft')
    for _ in range(4):
        text.press('Shift+ArrowLeft')
    text.press('ControlOrMeta+k')
    form = page.get_by_role('dialog', name='插入链接', exact=True)
    label = form.get_by_label('链接文本', exact=False)
    expect(label).to_have_value('小马故事')
    label.fill('<b>社区</b>')
    form.get_by_label('链接地址', exact=False).fill('https://example.test/read')
    form.get_by_role('button', name='插入', exact=True).click()
    expect(text).to_have_text('阅读<b>社区</b>。')
    expect(text.locator('a')).to_have_text('<b>社区</b>')

    # A mixed text/link selection opens a menu. The same trigger then owns the edit dialog.
    text.press('ControlOrMeta+A')
    link = page.get_by_role('toolbar', name='格式').get_by_role('button', name='插入链接')
    expect(link).to_have_attribute('aria-haspopup', 'menu')
    link.press('ArrowDown')
    edit = page.get_by_role('menuitem', name='修改链接')
    expect(edit).to_be_focused()
    edit.press('Enter')
    expect(link).to_have_attribute('aria-haspopup', 'dialog')
    expect(page.get_by_role('dialog', name='修改链接').get_by_role('textbox')).to_be_focused()
    link.click()
    expect(link).to_have_attribute('aria-expanded', 'false')
    expect(text).to_be_focused()
    assert page.evaluate('getSelection().toString()') == '阅读<b>社区</b>。'
    text.press('ControlOrMeta+z')
    expect(text).to_have_text('阅读小马故事。')
    expect(text.locator('a')).to_have_count(0)

    # An unchanged label must not flatten inline formatting.
    text.press('ControlOrMeta+A')
    text.press('ControlOrMeta+b')
    expect(text.locator('strong')).to_have_text('阅读小马故事。')
    text.press('ControlOrMeta+k')
    expect(label).to_have_value('阅读小马故事。')
    form.get_by_label('链接地址', exact=False).fill('https://example.test/read')
    form.get_by_role('button', name='插入', exact=True).click()
    expect(text.locator('a strong, strong a')).to_have_text('阅读小马故事。')

    # The toolbar edits the same link from the keyboard without replacing its label.
    text.press('ControlOrMeta+k')
    edit_link_address(page, text, 'https://example.test/edit')
    expect(text.locator('a strong, strong a')).to_have_text('阅读小马故事。')

    # When the link tool folds away, its shortcut anchors to the overflow toggle.
    editor.evaluate("el => el.style.width = '120px'")
    expect(link).to_have_count(0)
    text.press('ControlOrMeta+A')
    text.press('ControlOrMeta+k')
    expect(edit).to_be_focused()
    editor.evaluate("el => el.style.removeProperty('width')")
    expect(edit).not_to_be_visible()
    expect(text).to_be_focused()


def check_toolbar_reflow(page, editor, text):
    more = editor.get_by_role('button', name='更多格式', exact=True)
    undo = editor.get_by_role('button', name='撤销', exact=True)
    table = editor.get_by_role('button', name='插入表格', exact=True)
    grid = page.get_by_role('dialog', name='插入表格', exact=True)
    # Resize the container without a window resize or scroll to reposition the popup.
    table.click()
    expect(grid.get_by_role('group')).to_be_focused()
    editor.evaluate("el => el.style.width = '240px'")
    expect(grid).not_to_be_visible()
    expect(text).to_be_focused()
    expect(more).to_have_attribute('aria-expanded', 'false')
    editor.evaluate("el => el.style.removeProperty('width')")
    undo.focus()
    editor.evaluate("el => el.style.width = '240px'")
    expect(more).to_be_focused()
    editor.evaluate("el => el.style.removeProperty('width')")
    expect(text).to_be_focused()


def check_reply_panel_shortcut(page, base):
    page.goto(base + '/forum/1', wait_until='networkidle')
    reply = page.get_by_role('region', name='发表回复')
    text = reply.get_by_role('textbox')
    text.fill('未发送的草稿')
    reply.get_by_role('button', name='插入表格', exact=True).click()
    grid = page.get_by_role('dialog', name='插入表格').get_by_role('group')
    grid.press('ControlOrMeta+Enter')
    expect(text.locator('table')).to_be_visible()
    expect(text).to_contain_text('未发送的草稿')


def run_profile(browser, base, fixtures_url, output, name, width, scheme, motion, results, failures):
    context = create_context(
        browser,
        base,
        route_handler=GalleryFixtures(base, fixtures_url),
        width=width,
        height=900,
        scheme=scheme,
        motion=motion,
        motion_speed=None,
        reduced_motion='reduce' if motion == 'reduced' else 'no-preference',
        user=USER,
        init_scripts=(MOTION_RECORDER,),
    )
    page = context.new_page()
    page.set_default_timeout(10000)
    errors, writes = [], []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.on(
        'request',
        lambda request: writes.append(request.url)
        if request.method not in ('GET', 'HEAD', 'OPTIONS') and '/forum/posts' in request.url
        else None,
    )
    try:
        page.goto(base + '/forum/create', wait_until='networkidle')
        editor = page.locator('.rich-text-editor:not([aria-hidden])')
        text = editor.locator('[role=textbox]')
        expect(text).to_be_visible()
        frame = editor.evaluate("""el => {
            const style = getComputedStyle(el);
            return {corners:[style.borderTopLeftRadius, style.borderTopRightRadius,
                             style.borderBottomLeftRadius, style.borderBottomRightRadius],
                    borders:[style.borderTopWidth, style.borderLeftWidth, style.borderRightWidth, style.borderBottomWidth],
                    fill:style.backgroundColor, active:getComputedStyle(el, '::after').opacity};
        }""")
        assert frame['corners'] == ['8px'] * 4, frame
        assert frame['borders'] == ['0px'] * 4, frame
        assert frame['fill'] != 'rgba(0, 0, 0, 0)' and frame['active'] == '0', frame
        page.get_by_role('textbox', name='标题', exact=False).fill('小马的友谊故事')
        text.evaluate("el => el.closest('form').requestSubmit()")
        expect(text).to_have_attribute('aria-invalid', 'true')
        expect(text).to_be_focused()
        assert text.evaluate("""el => {
            const support = document.getElementById(el.getAttribute('aria-describedby'));
            return support?.textContent === '请输入正文' &&
                support.getBoundingClientRect().top - el.closest('.rich-text-editor').getBoundingClientRect().bottom === 4 &&
                getComputedStyle(support).paddingLeft === getComputedStyle(el).paddingLeft;
        }""")
        check_toolbar(page, editor, text, width, motion)
        undo = editor.get_by_role('button', name='撤销', exact=True)
        redo = editor.get_by_role('button', name='重做', exact=True)
        for command in (undo, redo):
            expect(command).to_be_disabled()
            box = command.bounding_box()
            point = (box['x'] + box['width'] / 2, box['y'] + box['height'] / 2)
            if width < 500:
                page.touchscreen.tap(*point)
            else:
                page.mouse.click(*point)
            expect(text).to_be_focused()
        text.fill('小马的友谊故事')
        expect(text).not_to_have_attribute('aria-invalid', 'true')
        text.press('End')
        expect(undo).to_be_enabled()
        undo.click()
        expect(text).to_have_text('')
        expect(text).to_be_focused()
        expect(undo).to_be_disabled()
        expect(redo).to_be_enabled()
        redo.click()
        expect(text).to_have_text('小马的友谊故事')
        expect(text).to_be_focused()
        expect(redo).to_be_disabled()
        check_editor_focus(editor)
        if name == 'desktop':
            check_toolbar_reflow(page, editor, text)
        image = editor.get_by_role('button', name='插入图片', exact=True)
        expect(image).to_be_enabled()
        expect(image).to_have_attribute('aria-haspopup', 'menu')
        expect(image).to_have_attribute('aria-expanded', 'false')
        menu = page.get_by_role('menu', name='插入图片', exact=True)

        if width >= 500:
            title = page.get_by_role('textbox', name='标题', exact=False)
            title.focus()
            image.hover()
            page.wait_for_timeout(150)
            expect(page.get_by_role('menu', name='插入图片', exact=True)).to_have_count(0)
            expect(title).to_be_focused()
            text.click()
            text.press('End')
            expect(image).to_be_enabled()
            image.hover()
            page.wait_for_timeout(150)
            expect(menu).to_have_count(0)
            expect(text).to_be_focused()
            image.click()
        else:
            image.tap()
        expect(menu).to_be_visible()
        expect(image).to_have_attribute('aria-expanded', 'true')
        expect(image).to_have_css('border-top-left-radius', '12px')
        settle(menu)
        check_editor_focus(editor)
        expect(menu.get_by_role('menuitem', name='上传图片', exact=True)).to_be_focused()
        if width >= 500:
            page.mouse.move(8, 80)
            expect(menu).to_be_visible()
            page.keyboard.press('End')
            expect(menu.get_by_role('menuitem', name='网络图片', exact=True)).to_be_focused()
            image.click()
            expect(menu).not_to_be_visible()
            expect(text).to_be_focused()
            image.hover()
            page.wait_for_timeout(150)
            expect(menu).not_to_be_visible()
            image.focus()
            image.press('ArrowDown')
            expect(menu).to_be_visible()
            expect(menu.get_by_role('menuitem', name='上传图片', exact=True)).to_be_focused()
            page.keyboard.press('Escape')
            expect(menu).not_to_be_visible()
            expect(image).to_be_focused()
            expect(image).to_have_attribute('aria-expanded', 'false')
            text.click()
            text.press('End')
            expect(image).to_be_enabled()
            image.click()
            expect(menu).to_be_visible()
            settle(menu)
            option = menu.get_by_role('menuitem', name='网络图片', exact=True)
            box = option.bounding_box()
            page.mouse.move(box['x'] + box['width'] / 2, box['y'] + box['height'] / 2, steps=12)
            expect(menu).to_be_visible()
            page.mouse.move(8, 80)
            expect(menu).to_be_visible()
            page.keyboard.press('Home')
            expect(menu.get_by_role('menuitem', name='上传图片', exact=True)).to_be_focused()
            page.keyboard.press('ArrowDown')
            expect(menu.get_by_role('menuitem', name='网络图片', exact=True)).to_be_focused()
        else:
            image.tap()
            expect(menu).not_to_be_visible()
            expect(text).to_be_focused()
            image.tap()
            expect(menu).to_be_visible()
            settle(menu)
        menu.screenshot(path=str(output / (name + '-image-menu.png')))
        menu.get_by_role('menuitem', name='网络图片', exact=True).click()
        image_dialog = page.get_by_role('dialog', name='网络图片', exact=True)
        expect(image_dialog).to_be_visible()
        settle(image_dialog)
        check_editor_focus(editor)
        expect(image_dialog.get_by_label('图片地址', exact=False)).to_be_focused()
        image_dialog.screenshot(path=str(output / (name + '-image-dialog.png')))
        page.keyboard.press('Escape')
        expect(image_dialog).not_to_be_visible()
        expect(text).to_have_text('小马的友谊故事')
        expect(text).to_be_focused()

        text.click()
        text.press('ControlOrMeta+A')
        text.press('ControlOrMeta+k')
        link = page.get_by_role('dialog', name='插入链接', exact=True)
        expect(link).to_be_visible()
        settle(link)
        check_editor_focus(editor)
        field = link.get_by_label('链接文本', exact=False)
        expect(field).to_have_value('小马的友谊故事')
        link.get_by_role('button', name='插入', exact=True).click()
        expect(link.get_by_text('请输入链接地址', exact=True)).to_be_visible()
        link.get_by_label('链接地址', exact=False).fill('javascript:alert(1)')
        link.get_by_role('button', name='插入', exact=True).click()
        expect(link.get_by_text('请输入有效的链接地址', exact=True)).to_be_visible()
        field.fill('小马社区')
        link.get_by_label('链接地址', exact=False).fill('https://example.test/pony')
        settle(link)
        link.screenshot(path=str(output / (name + '-link-dialog.png')))
        for _ in range(8):
            page.keyboard.press('Tab')
            assert link.evaluate('el=>el.contains(document.activeElement)'), 'Dialog focus escaped'
        link.get_by_role('button', name='插入', exact=True).click()
        expect(link).not_to_be_visible()
        expect(text.locator('a')).to_have_text('小马社区')
        expect(text.locator('a')).to_have_attribute('href', 'https://example.test/pony')

        text.locator('a').click()
        edit_link_address(page, text, 'https://example.test/updated')
        expect(text.locator('a')).to_have_text('小马社区')

        text.click()
        text.press('ControlOrMeta+A')
        page.evaluate('window.__editorMotion=[]')
        color = open_color(page, editor)
        settle(color)
        if motion == 'standard':
            turn = editor.get_by_role('button', name='文字颜色', exact=True).evaluate(
                """async button => {
                  const panel = document.querySelector('[role=dialog][aria-label="文字颜色"]');
                  button.click();
                  await new Promise(requestAnimationFrame);
                  const leaving = panel.inert;
                  button.click();
                  await new Promise(requestAnimationFrame);
                  return {leaving, same:panel===document.querySelector('[role=dialog][aria-label="文字颜色"]'), open:!panel.inert};
                }"""
            )
            assert turn['leaving'] and turn['same'] and turn['open'], turn
            settle(color)
        color.screenshot(path=str(output / (name + '-color-panel.png')))
        color.get_by_role('button', name='选择颜色 #000000', exact=True).focus()
        page.keyboard.press('ArrowRight')
        assert page.evaluate('document.activeElement.getAttribute("aria-label")') != '选择颜色 #000000'
        page.keyboard.press('Home')
        page.keyboard.press('Enter')
        expect(color).not_to_be_visible()
        expect(text.locator('span[style*="color"]')).not_to_have_count(0)
        tracks = page.evaluate('window.__editorMotion.filter(a=>a.label==="文字颜色")')
        if motion == 'standard':
            assert any('transform' in frame for track in tracks for frame in track['frames']), tracks
            assert any(frame.get('opacity') == '0' for track in tracks for frame in track['frames']), tracks
        elif motion == 'reduced':
            assert tracks and all('transform' not in frame for track in tracks for frame in track['frames']), tracks
        else:
            assert not tracks, tracks
        color = open_color(page, editor)
        selected = color.get_by_role('button', name='选择颜色 #000000', exact=True)
        expect(selected).to_have_attribute('aria-pressed', 'true')
        expect(selected).to_be_focused()
        color.get_by_role('button', name='默认文字颜色', exact=True).click()
        expect(color).not_to_be_visible()
        expect(text.locator('span[style*="color"]')).to_have_count(0)

        more = editor.get_by_role('button', name='更多格式', exact=True)
        if more.count() and more.get_attribute('aria-expanded') != 'true':
            more.click()
        text.press('ControlOrMeta+End')
        text.press('Enter')
        editor.get_by_role('button', name='插入表格', exact=True).click()
        table = page.get_by_role('dialog', name='插入表格', exact=True)
        expect(table).to_be_visible()
        settle(table)
        check_editor_focus(editor)
        table.screenshot(path=str(output / (name + '-table-dialog.png')))
        table.get_by_role('group', name='选择表格大小，方向键调整，回车插入').press('Escape')
        expect(table).not_to_be_visible()
        expect(editor.get_by_role('button', name='插入表格', exact=True)).to_be_focused()
        editor.get_by_role('button', name='插入表格', exact=True).click()
        expect(table).to_be_visible()
        cell = table.locator('[data-table-cell][data-row="1"][data-col="2"]')
        if width >= 500:
            cell.hover()
            page.mouse.down()
            page.mouse.move(1, 1)
            page.mouse.up()
            expect(text.locator('table')).to_have_count(0)
            expect(table).to_be_visible()
        cell.click()
        expect(table).not_to_be_visible()
        expect(text.locator('table tr')).to_have_count(2)
        expect(text.locator('table tr').first.locator('th,td')).to_have_count(3)
        assert text.evaluate(
            "el=>Boolean(el.querySelector('a').compareDocumentPosition(el.querySelector('table')) & Node.DOCUMENT_POSITION_FOLLOWING)"
        ), 'Table was inserted before the saved editing position'
        text.locator('table tr').first.locator('th,td').first.click()
        table_actions = page.get_by_role('menu', name='表格操作', exact=True)
        expect(table_actions).to_be_visible()
        table_actions.get_by_role('menuitem', name='插入行', exact=True).click()
        expect(text.locator('table tr')).to_have_count(3)
        text.locator('table tr').first.locator('th,td').first.click()
        expect(table_actions).to_be_visible()
        settle(table_actions)
        editor.screenshot(path=str(output / (name + '-editor.png')))

        if name == 'desktop':
            check_link_selection(page, editor, text)
            check_reply_panel_shortcut(page, base)

        assert page.evaluate('document.documentElement.scrollWidth<=innerWidth+1')
        assert not writes, writes
        assert not errors, errors
        results.append({'profile': name, 'passed': True, 'colorMotionTracks': len(tracks)})
        print('PASS ' + name, flush=True)
    except Exception as error:
        failures.append({
            'profile': name,
            'error': str(error),
            'pageErrors': errors,
            'traceback': traceback.format_exc(),
            'focus': page.evaluate('document.activeElement?.outerHTML'),
        })
        print('FAIL ' + name + ' ' + traceback.format_exc(), flush=True)
        try:
            page.screenshot(path=str(output / (name + '-failure.png')), timeout=3000)
        except Exception:
            pass
    finally:
        context.close()


def check_upload_without_cover(page, editor, gallery, png):
    asset = 'a' * 64
    path = f'/api/v1/media/{asset}'
    upload = {'asset': asset, 'url': path}
    page.route('**/api/v1/me/uploads/forum-images', lambda route: route.fulfill(status=201, json=upload))
    page.route('**' + path, lambda route: route.fulfill(content_type='image/png', body=png))

    posts = gallery.base + '/api/v1/forum/posts'
    detail = json.loads(gallery.proxy.lookup(posts + '/42')['body'])

    def publish(route):
        detail['post'].update(route.request.post_data_json)
        route.fulfill(status=201, json={'id': 42, 'revision': 0})

    page.route(posts, publish)
    page.route(posts + '/42', lambda route: route.fulfill(json=detail))

    page.get_by_role('textbox', name='标题', exact=True).fill('不设置封面的图文帖')
    text = editor.locator('[role=textbox]')
    text.fill('图片说明')
    text.press('End')
    editor.locator('input[type=file]').set_input_files({'name': 'post.png', 'mimeType': 'image/png', 'buffer': png})
    expect(text.locator('img[src^="blob:"]')).to_be_visible()
    page.get_by_role('switch', name='无封面时使用正文首张图片').uncheck()
    with page.expect_request(posts) as request:
        page.locator('main form').get_by_role('button', name='发布帖子').click()
    post = request.value.post_data_json
    assert post['cover_image'] is None, post
    body = post['content']['html']
    assert '图片说明' in body and f'[img]{path}[/img]' in body and 'blob:' not in body, post
    image = page.locator('[data-forum-card="42"] .bbcode-content img')
    expect(image).to_have_attribute('src', path)
    expect(image).to_be_visible()
    expect(image).to_have_js_property('naturalWidth', 120)


def picture_commands(browser, base, fixtures_url, results, failures):
    gallery = GalleryFixtures(base, fixtures_url)
    context = create_context(
        browser,
        base,
        route_handler=gallery,
        width=1440,
        height=900,
        motion='off',
        motion_speed=None,
        user=USER,
    )
    buffer = io.BytesIO()
    Image.new('RGB', (120, 80), '#a3b9ce').save(buffer, 'PNG')
    address = 'https://example.test/editor-image.png'
    context.route(address, lambda route: route.fulfill(status=200, content_type='image/png', body=buffer.getvalue()))
    page = context.new_page()
    page.set_default_timeout(10000)
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    try:
        page.goto(base + '/forum/create', wait_until='networkidle')
        editor = page.locator('.rich-text-editor:not([aria-hidden])')
        text = editor.locator('[role=textbox]')
        text.fill('图片说明')
        text.press('End')
        trigger = editor.get_by_role('button', name='插入图片', exact=True)
        expect(trigger).to_be_enabled()
        trigger.click()
        menu = page.get_by_role('menu', name='插入图片', exact=True)
        with page.expect_file_chooser() as chosen:
            menu.get_by_role('menuitem', name='上传图片', exact=True).click()
        chosen.value.set_files([])
        expect(menu).not_to_be_visible()
        text.click()
        trigger.click()
        menu.get_by_role('menuitem', name='网络图片', exact=True).click()
        dialog = page.get_by_role('dialog', name='网络图片', exact=True)
        dialog.get_by_label('图片地址', exact=False).fill(address)
        dialog.get_by_label('图片描述', exact=False).fill('图片预览')
        dialog.get_by_role('button', name='插入', exact=True).click()
        image = text.locator('img')
        expect(image).to_have_attribute('src', address)
        expect(image).to_have_attribute('alt', '图片预览')
        page.wait_for_function(
            '(address)=>{const img=document.querySelector(`[role=textbox] img`);return img?.src===address&&img.complete&&img.naturalWidth>0}',
            arg=address,
        )
        image.click()
        actions = page.get_by_role('menu', name='图片操作', exact=True)
        expect(actions).to_be_visible()
        page.keyboard.press('Escape')
        expect(actions).not_to_be_visible()
        image.click()
        expect(actions).to_be_visible()
        actions.get_by_role('menuitem', name='删除图片', exact=True).click()
        expect(image).to_have_count(0)
        check_upload_without_cover(page, editor, gallery, buffer.getvalue())
        assert not errors, errors
        results.append({'profile': 'image-commands', 'passed': True})
        print('PASS image-commands', flush=True)
    except Exception as error:
        failures.append({'profile': 'image-commands', 'error': str(error), 'pageErrors': errors})
        print('FAIL image-commands ' + str(error), flush=True)
    finally:
        context.close()


def main():
    base, fixtures_url, rest = parse_runner_args()
    output = output_dir('editor-panels')
    results, failures = [], []
    profiles = [
        ('desktop', 1440, 'light', 'standard'),
        ('mobile-dark', 390, 'dark', 'standard'),
        ('reduced', 1440, 'light', 'reduced'),
        ('off', 390, 'light', 'off'),
    ]
    if '--quick' in rest:
        profiles = profiles[:1]
    if '--images-only' in rest:
        profiles = []

    with sync_playwright() as playwright:
        with launch_browser(playwright) as browser:
            for profile in profiles:
                run_profile(browser, base, fixtures_url, output, *profile, results, failures)
            if '--quick' not in rest:
                picture_commands(browser, base, fixtures_url, results, failures)

    report_path = output / 'results.json'
    report_path.write_text(
        json.dumps({'results': results, 'failures': failures}, ensure_ascii=False, indent=2),
        encoding='utf-8',
    )
    print(f'{len(results)} profiles passed, {len(failures)} failed; {report_path}', flush=True)
    return 1 if failures else 0


if __name__ == '__main__':
    sys.exit(main())
