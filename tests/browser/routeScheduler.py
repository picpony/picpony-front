"""Exercise the production scheduler with the repository's local-only fixtures."""
from urllib.parse import urlparse
from playwright.sync_api import expect, sync_playwright
from fixtures import ADMIN_USER, FixtureProxy, GalleryFixtures, create_context
from runtime import launch_browser, output_dir, parse_runner_args


def exercise(browser, base, fixtures, width):
    proxy = FixtureProxy(base, fixtures)
    state = dict(revision=0, plan=None, events=[], history=[], counts=[], clients=0, challenges=0, protected=[])
    state['relay_health'] = dict(active=7, concurrency=30, waiting=0, blocked_for=0)
    state['counts'] = [dict(node='relay', operation='search', outcome=result, prev='', final=True,
                            hits=hits, elapsed=250, total_ms=hits*180)
                       for result, hits in [('ok', 18), ('relay_busy', 2), ('relay_client', 1)]]
    old = dict(global_api_route_policy='auto', global_api_third_party_urls=[], global_api_third_party_url='',
               global_api_third_party_pass_api_key=False, global_api_third_party_history=[],
               relay_origin_previous_policy=None, global_force_media_acceleration=False, revision=1,
               media_control=dict(method=None, usedBytes=0, limitBytes=100_000_000_000, untilMs=1811779200000, version=0,
                                  taiwan=dict(usedBytes=0, limitBytes=20_000_000_000, untilMs=1814371200000, version=0)))
    calls, errors = [], []
    challenge = False
    challenged = []
    def handle(route):
        req = route.request
        path = urlparse(req.url).path
        if path == '/api/v1/admin/relay/error-logs':
            return GalleryFixtures.json(route,dict(logs=[], total=0, page=1, dates=[],available=True))
        if path == '/api/v1/admin/route-scheduler':
            if req.method == 'PUT':
                payload = req.post_data_json
                assert payload['revision'] == state['revision']
                assert req.headers.get('idempotency-key') and req.headers.get('x-csrf-token')
                state.update(plan=payload['plan'], revision=state['revision']+1)
                state['history'].insert(0,dict(revision=state['revision'],actor=1,created='2026-12-27T00:00:00Z',plan=payload['plan']))
            return GalleryFixtures.json(route,state)
        if path == '/api/v1/routing-state':
            return GalleryFixtures.json(route,dict(**state, now=1000, until=0))
        if path == '/api/v1/admin/api-route-policy':
            if req.method == 'PUT':
                patch = req.post_data_json
                assert patch['media_control'] == dict(method=None, untilMs=1811779200000, version=0)
                urls = patch['third_party_urls']
                assert urls == ['https://gallery.example.org']
                old.update(global_api_route_policy=patch['policy'], global_api_third_party_urls=urls,
                           global_api_third_party_url=urls[0] if patch['policy']=='third_party' else '', revision=old['revision']+1,
                           global_api_third_party_pass_api_key=patch['third_party_pass_api_key'])
            return GalleryFixtures.json(route,old)
        if path == '/api/v1/routing-reports':
            return GalleryFixtures.json(route,{'accepted':1})
        if challenge and (path == '/api/relay' or path.startswith('/api/v1/json/')):
            challenged.append(path)
            return GalleryFixtures.json(route,{'error':{'code':'GALLERY_LIMIT','message':'fixture'}},status=501)
        if path.startswith('/api/v1/json/') or path=='/api/relay':
            calls.append(path)
        return proxy(route)
    ctx = create_context(browser,base,width=width,height=950,user={**ADMIN_USER,'csrfToken':'fixture'},
                         scheme='light' if width>600 else 'dark',motion='off',route_handler=handle)
    page=ctx.new_page()
    page.on('pageerror',lambda error:errors.append(str(error)))
    page.set_default_timeout(12000)
    button=lambda name:page.get_by_role('button',name=name,exact=True)
    out=output_dir('route-scheduler')
    try:
        page.goto(base+'/admin?tab=routes',wait_until='networkidle')
        expect(page.get_by_text('线路调度中心',exact=True)).to_be_visible()
        print(width,'panel loaded',flush=True)
        relay = button('PicPony API · 线路详情')
        direct = button('原站直连 · 线路详情')
        names = page.get_by_role('textbox', name='线路名称', exact=True)
        expect(relay).to_have_attribute('aria-expanded', 'false')
        expect(names).to_have_count(0)
        relay.click()
        expect(names).to_have_value('PicPony API')
        expect(page.get_by_text('中转快照 · 可用', exact=True)).to_be_visible()
        expect(page.get_by_text('并发 7/30 · 排队 0', exact=True)).to_be_visible()
        expect(page.get_by_text('中转繁忙 × 2',exact=False)).to_be_visible()
        expect(page.get_by_text('有效成功率 90.0%',exact=False)).to_be_visible()
        expect(page.get_by_role('link',name='中转服务管理', exact=True)).to_have_attribute('href','/admin?tab=relay')
        link = page.get_by_role('link',name='查看错误日志',exact=True)
        expect(link).to_have_attribute('href','/admin?tab=relay&view=errors')
        if width > 600:
            with ctx.expect_page() as opened:
                link.click()
            log_page = opened.value
            try:
                expect(log_page.get_by_role('tab',name='错误日志',exact=True)).to_have_attribute('aria-selected','true')
                expect(log_page.get_by_role('button',name='刷新日志')).to_be_visible()
                print('PASS Edge relay error log deep link',flush=True)
            finally:
                log_page.close()
        busy = page.get_by_role('spinbutton', name='中转繁忙（秒）')
        expect(busy).to_have_value('3')
        busy.fill('2')
        expect(button('保存调度策略')).to_be_disabled()
        busy.fill('7')
        page.get_by_text('中转专用冷却',exact=True).scroll_into_view_if_needed()
        page.screenshot(path=out/f'relay-{width}.png')
        state['relay_health'] = dict(active=30, concurrency=30, waiting=2, blocked_for=0)
        button('刷新统计').click()
        expect(page.get_by_text('中转快照 · 繁忙', exact=True)).to_be_visible()
        state['relay_health']['blocked_for'] = 460
        button('刷新统计').click()
        expect(page.get_by_text('中转快照 · 原站冷却 460 秒', exact=True)).to_be_visible()
        state['relay_health'] = None
        button('刷新统计').click()
        expect(page.get_by_text('中转快照 · 状态暂不可用', exact=True)).to_be_visible()
        expect(busy).to_have_value('7')
        direct.click()
        expect(busy).to_have_count(0)
        expect(relay).to_have_attribute('aria-expanded', 'false')
        expect(names).to_have_value('原站直连')
        direct.click()
        expect(names).to_have_count(0)
        status = page.get_by_text('第三方 API Key 透传 · 已关闭', exact=True)
        expect(status).to_be_visible()
        button('冷却时间设置').scroll_into_view_if_needed()
        page.screenshot(path=out/f'compact-{width}.png')
        for title, field in [('调度参数与恢复', '最大尝试数'), ('冷却时间设置', 'HTTP 500')]:
            control = page.get_by_role('spinbutton', name=field)
            expect(control).to_have_count(0)
            button(title).click()
            expect(control).to_be_visible()
            button(title).click()
            expect(control).to_have_count(0)
        first=len(calls)
        page.get_by_text('沿用现有 API 策略',exact=True).first.click()
        page.get_by_role('option',name='主线路优先 · 备用均衡',exact=True).click()
        button('添加线路').click()
        custom = button('备用线路 · 线路详情')
        expect(custom).to_have_attribute('aria-expanded', 'true')
        url = page.get_by_placeholder('https://gallery.example.org')
        url.fill('https://test.example.org')
        custom.click()
        expect(names).to_have_count(0)
        custom.click()
        expect(url).to_have_value('https://test.example.org')
        custom.click()
        page.get_by_text('分配模拟 · 1,000 次',exact=True).scroll_into_view_if_needed()
        expect(page.get_by_text('100.0%',exact=True)).to_be_visible()
        page.get_by_role('switch',name='PicPony API',exact=True).click()
        expect(page.get_by_text('50.0%',exact=True)).to_have_count(2)
        assert len(calls)==first
        page.screenshot(path=out/f'simulation-{width}.png')
        button('保存调度策略').click()
        button('应用').click()
        expect(page.get_by_text('运行概览 · v1',exact=True)).to_be_visible()
        assert state['plan']['nodes'][0]['rules']['relay_busy']==7
        assert 'relay_busy' not in state['plan']['nodes'][1]['rules']
        print('PASS',width,'relay snapshots, error breakdown, draft retention, relay-only cooldown',flush=True)
        assert state['plan']['mode']=='primary' and state['plan']['nodes'][2]['url']=='https://test.example.org'
        page.get_by_text('线路调度中心',exact=True).scroll_into_view_if_needed()
        page.screenshot(path=out/f'overview-{width}.png')
        button('管理透传').click()
        heading = page.get_by_text('基础线路与 API Key 透传', exact=True)
        expect(heading).to_be_in_viewport()
        policy = page.get_by_text('按用户设置', exact=True).first
        key = page.get_by_role('switch', name='向第三方线路透传用户的 API Key')
        expect(key).to_have_count(0)
        policy.click()
        page.get_by_role('option',name='第三方线路',exact=True).click()
        expect(key).not_to_be_checked()
        page.get_by_role('textbox',name='第三方候选地址').fill('https://gallery.example.org')
        key.click()
        expect(key).to_be_checked()
        page.screenshot(path=out/f'key-settings-{width}.png')
        button('保存线路设置').click()
        dialog = page.get_by_role('dialog').or_(page.get_by_role('alertdialog'))
        expect(dialog).to_contain_text('https://gallery.example.org')
        dialog.get_by_role('button',name='确认',exact=True).click()
        expect(page.get_by_text('第三方 API Key 透传 · 已开启',exact=True)).to_be_visible()
        expect(page.get_by_text('当前接收方：https://gallery.example.org',exact=True)).to_be_visible()
        assert old['global_api_third_party_pass_api_key'] is True
        page.get_by_text('第三方线路',exact=True).first.click()
        page.get_by_role('option',name='按用户设置',exact=True).click()
        button('保存线路设置').click()
        dialog.get_by_role('button',name='确认',exact=True).click()
        expect(status).to_be_visible()
        assert old['global_api_third_party_pass_api_key'] is False
        print('PASS',width,'accordion, preserved draft, mock Key opt-in, recipient, policy reset',flush=True)
        if width > 600:
            observer=ctx.new_page()
            observer.goto(base+'/settings',wait_until='networkidle')
            expect(observer.get_by_text('性能与加速',exact=True).first).to_be_visible()
            challenge = True
            page.goto(base+'/search?q=route%20fixture',wait_until='networkidle')
            notice=observer.get_by_text('图库请求已暂停 · 501',exact=False)
            expect(notice).to_be_visible()
            assert challenged
            previous=len(challenged)
            observer.reload(wait_until='networkidle')
            expect(notice).to_be_visible()
            notice.scroll_into_view_if_needed()
            observer.screenshot(path=out/'cooldown.png')
            page.goto(base+'/search?q=second%20fixture',wait_until='networkidle')
            assert len(challenged)==previous,challenged
            print('PASS R05 Edge two tabs: 501, reload, second search blocked; additional attempts=0',flush=True)
        assert not errors,errors
        print('PASS',width,'admin load, primary, URL, 100% -> 50/50, no upstream, save v1',flush=True)
    except Exception:
        print('errors:',errors,'page:',page.locator('main').inner_text()[:750],flush=True)
        page.screenshot(path=out/f'failure-{width}.png')
        raise
    finally:
        ctx.close()


with sync_playwright() as engine, launch_browser(engine) as browser:
    base, upstream, _ = parse_runner_args()
    print('Browser',browser.version,flush=True)
    for width in (1280,390):
        exercise(browser,base,upstream,width)
