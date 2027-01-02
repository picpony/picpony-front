"""Exercise the production scheduler with the repository's local-only fixtures."""
from urllib.parse import parse_qs, urlparse
from playwright.sync_api import expect, sync_playwright
from fixtures import ADMIN_USER, FixtureProxy, GalleryFixtures, create_context
from runtime import launch_browser, output_dir, parse_runner_args


def exercise(browser, base, fixtures, width):
    proxy = FixtureProxy(base, fixtures)
    state = dict(revision=0, plan=None, events=[], history=[], counts=[], clients=0, challenges=0, protected=[])
    state['key_origins'] = ['relay']
    state['can_trust_aliases'] = True
    state['relay_health'] = dict(active=7, concurrency=30, waiting=0, blocked_for=0)
    state['counts'] = [dict(node='relay', operation='search', outcome=result, prev='', final=True,
                            hits=hits, elapsed=250, total_ms=hits*180)
                       for result, hits in [('ok', 18), ('relay_busy', 2), ('relay_client', 1), ('service_pause', 1)]]
    stored = dict(global_api_route_policy='auto', global_api_third_party_urls=[], global_api_third_party_url='',
                  global_api_third_party_history=[], relay_origin_previous_policy=None,
                  global_force_media_acceleration=False, revision=1,
                  media_control=dict(method=None, usedBytes=0, limitBytes=100_000_000_000, untilMs=1811779200000, version=0,
                                     taiwan=dict(usedBytes=0, limitBytes=20_000_000_000, untilMs=1814371200000, version=0)))
    calls, errors = [], []
    reads, writes, relay_config = [], [], []
    lose_answer = False
    challenge = False
    challenged = []
    def handle(route):
        req = route.request
        path = urlparse(req.url).path
        if path == '/api/v1/admin/relay-config':
            relay_config.append(path)
        if path == '/api/v1/admin/relay/error-logs':
            return GalleryFixtures.json(route,dict(logs=[], total=0, page=1, dates=[],available=True))
        if path == '/api/v1/admin/route-scheduler':
            if req.method == 'PUT':
                payload = req.post_data_json
                assert set(payload) == {'revision', 'plan'}
                writes.append(payload)
                assert req.headers.get('idempotency-key') and req.headers.get('x-csrf-token')
                if payload['revision'] != state['revision']:
                    return GalleryFixtures.json(route, {'error': {'code': 'ROUTE_CONFLICT', 'message': '线路已更新，请刷新后重试'}}, status=409)
                state.update(plan=payload['plan'], revision=state['revision']+1)
                state['history'].insert(0,dict(revision=state['revision'],actor=1,created='2026-12-27T00:00:00Z',plan=payload['plan']))
                return GalleryFixtures.json(route, {} if lose_answer else dict(revision=state['revision'], plan=state['plan']))
            reads.append(parse_qs(urlparse(req.url).query)['minutes'][0])
            return GalleryFixtures.json(route,state)
        if path == '/api/v1/routing-policy':
            return GalleryFixtures.json(route, dict(policy=dict(api_policy='direct', third_party_url=None),
                                                     scheduler=dict(revision=state['revision'], plan=state['plan'])))
        if path == '/api/v1/routing-state':
            return GalleryFixtures.json(route, dict(revision=state['revision'], plan=state['plan'], now=1000, until=0, shared_until=0))
        if path == '/api/v1/admin/api-route-policy':
            if req.method == 'PUT':
                patch = req.post_data_json
                assert set(patch) == {'policy', 'third_party_urls', 'force_media_acceleration', 'media_control'}
                assert patch['media_control'] == dict(method=None, untilMs=1811779200000, version=0)
                urls = patch['third_party_urls']
                assert urls == ['https://gallery.example.org', 'https://backup.example.org']
                stored.update(global_api_route_policy=patch['policy'], global_api_third_party_urls=urls,
                              global_api_third_party_url=urls[0] if patch['policy']=='third_party' else '',
                              revision=stored['revision']+1)
            return GalleryFixtures.json(route, stored)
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
        probes = []

        def check_relay(route):
            req = route.request
            probes.append(req.url)
            assert req.method == 'GET' and urlparse(req.url).netloc == urlparse(base).netloc
            assert parse_qs(urlparse(req.url).query, keep_blank_values=True) == {
                'url': ['https://derpibooru.org/api/v1/json/search/images?q=pony&per_page=1']}
            assert not {'authorization', 'cookie', 'x-csrf-token', 'referer'}.intersection(req.all_headers())
            if len(probes) == 1:
                return route.fulfill(status=200, json={'images': [{'id': 8}], 'total': 1})
            return route.fulfill(status=503, headers={'X-PicPony-Relay': 'RELAY_BUSY', 'Retry-After': '30'}, json={})

        page.route('**/api/relay?*', check_relay)
        probe_results = page.get_by_role('list', name='线路测试结果')
        button('测试链接').click()
        expect(probe_results).to_contain_text('PicPony API：健康 · HTTP 200')
        button('测试链接').click()
        expect(probe_results).to_contain_text('中转繁忙 · 已暂停测试')
        button('测试链接').click()
        expect(probe_results).to_contain_text('测试冷却中')
        assert len(probes) == 2 and not writes and not calls
        page.unroute('**/api/relay?*', check_relay)
        print('PASS PicPony relay: anonymous search, busy, no fallback or replay', width, flush=True)
        expect(page.get_by_text('中转快照 · 可用', exact=True)).to_be_visible()
        expect(page.get_by_text('并发 7/30 · 排队 0', exact=True)).to_be_visible()
        expect(page.get_by_text('中转繁忙 × 2',exact=False)).to_be_visible()
        expect(page.get_by_text('服务暂停 × 1', exact=False)).to_be_visible()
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
                assert not relay_config, 'opening the error log must not fetch the config pane'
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
        expect(button('测试链接')).to_be_disabled()
        state['relay_health'] = None
        button('刷新统计').click()
        expect(page.get_by_text('中转快照 · 状态暂不可用', exact=True)).to_be_visible()
        expect(busy).to_have_value('7')
        cooldown = page.get_by_role('switch',name='禁用冷却规则',exact=True)
        expect(cooldown).not_to_be_checked()
        cooldown.click()
        expect(busy).to_have_count(0)
        cooldown.click()
        expect(busy).to_have_value('7')
        direct.click()
        expect(busy).to_have_count(0)
        expect(relay).to_have_attribute('aria-expanded', 'false')
        expect(names).to_have_value('原站直连')
        expect(cooldown).not_to_be_checked()
        cooldown.click()
        expect(cooldown).to_be_checked()
        direct.click()
        expect(names).to_have_count(0)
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
        mode = page.get_by_role('combobox', name='调度模式', exact=True)
        mode.click()
        page.get_by_role('option',name='主线路优先 · 备用均衡',exact=True).click()
        page.get_by_role('switch', name='按线路分配 API Key 请求').click()
        direct.click()
        key_toggle = page.get_by_role('switch', name='API Key 透传', exact=True)
        receiver = page.get_by_role('combobox', name='有 API Key 时改走')
        expect(key_toggle).to_be_disabled()
        expect(receiver).to_contain_text('PicPony API')
        direct.click()
        button('添加线路').click()
        custom = button('备用线路 · 线路详情')
        expect(custom).to_have_attribute('aria-expanded', 'true')
        url = page.get_by_placeholder('https://gallery.example.org')
        url.fill('https://test.example.org/other')
        expect(button('信任此地址')).to_be_disabled()
        url.fill('')
        url.press_sequentially('https://test.example.org')
        def probe(route):
            assert route.request.url == 'https://test.example.org/api/v1/json/search/images?q=pony&per_page=1'
            return route.fulfill(status=200, headers={'access-control-allow-origin': '*'}, json={'images': [], 'total': 0})

        page.route('https://test.example.org/**', probe)
        button('测试链接').click()
        expect(page.get_by_role('list', name='线路测试结果')).to_contain_text('健康 · HTTP 200')
        assert not writes
        page.unroute('https://test.example.org/**', probe)
        print('PASS custom draft probe', width, flush=True)
        expect(button('保存调度策略')).to_be_disabled()
        expect(key_toggle).to_be_disabled()
        button('信任此地址').click()
        expect(button('撤销信任')).to_be_visible()
        expect(key_toggle).to_be_enabled()
        expect(key_toggle).not_to_be_checked()
        key_toggle.click()
        expect(receiver).to_have_count(0)
        url.fill('https://different.example.org')
        expect(key_toggle).not_to_be_checked()
        expect(key_toggle).to_be_disabled()
        url.fill('https://test.example.org')
        expect(key_toggle).not_to_be_checked()
        expect(key_toggle).to_be_disabled()
        button('信任此地址').click()
        key_toggle.click()
        button('撤销信任').click()
        expect(key_toggle).not_to_be_checked()
        expect(key_toggle).to_be_disabled()
        button('信任此地址').click()
        key_toggle.click()
        button('撤销信任').scroll_into_view_if_needed()
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        page.screenshot(path=out/f'trust-{width}.png')
        relay.click()
        key_toggle.click()
        receiver.click()
        page.get_by_role('option', name='备用线路 · https://test.example.org', exact=True).click()
        expect(button('保存调度策略')).to_be_disabled()
        direct.click()
        receiver.click()
        page.get_by_role('option', name='备用线路 · https://test.example.org', exact=True).click()
        receiver.scroll_into_view_if_needed()
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        page.screenshot(path=out/f'keys-{width}.png')
        direct.click()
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
        dialog = page.get_by_role('alertdialog')
        confirm = dialog.get_by_role('button', name='确认', exact=True)
        button('保存调度策略').click()
        expect(dialog).to_contain_text('https://test.example.org')
        expect(dialog).to_contain_text('新增信任地址')
        expect(dialog).to_contain_text('derpibooru.org')
        assert not writes
        confirm.click()
        expect(page.get_by_text('运行概览 · v1',exact=True)).to_be_visible()
        assert len(writes) == 1 and writes[0]['revision'] == 0
        assert state['plan']['nodes'][1]['disable_cooldown'] is True
        assert not state['plan']['nodes'][0].get('disable_cooldown')
        nodes = writes[0]['plan']['nodes']
        assert nodes[2]['trusted_origin']=='https://test.example.org'
        assert nodes[2]['key_pass'] and all(n['key_target'] == nodes[2]['id'] for n in nodes[:2])
        assert state['plan']['nodes'][0]['rules']['relay_busy']==7
        assert 'relay_busy' not in state['plan']['nodes'][1]['rules']
        print('PASS',width,'relay snapshots, error breakdown, draft retention, relay-only cooldown',flush=True)
        assert state['plan']['mode']=='primary' and state['plan']['nodes'][2]['url']=='https://test.example.org'
        page.get_by_text('线路调度中心',exact=True).scroll_into_view_if_needed()
        page.screenshot(path=out/f'overview-{width}.png')
        if width > 600:
            # Keep a draft when a new window loads, but do not rebase it after a conflicting write.
            shadow = page.get_by_role('switch', name='影子模式：仅计算，不改变请求目的地')
            shadow.click()
            window = page.get_by_role('combobox', name='统计窗口')
            window.click()
            with page.expect_response('**/admin/route-scheduler?minutes=5'):
                page.get_by_role('option', name='5 分钟', exact=True).click()
            expect(shadow).to_be_checked()
            state.update(revision=2, plan={**state['plan'], 'mode': 'ordered'})
            state['history'].insert(0, dict(revision=2, actor=2, created='2026-12-28T00:00:00Z', plan=state['plan']))
            before = len(reads)
            button('保存调度策略').click()
            confirm.click()
            expect(button('载入最新配置')).to_be_visible()
            expect(shadow).to_be_checked()
            expect(button('保存调度策略')).to_be_disabled()
            assert len(writes) == 2 and writes[-1]['revision'] == 1 and reads[before:] == ['5']
            button('载入最新配置').click()
            expect(shadow).not_to_be_checked()
            expect(mode).to_contain_text('顺序接管')
            window.click()
            with page.expect_response('**/admin/route-scheduler?minutes=60'):
                page.get_by_role('option', name='1 小时', exact=True).click()
            expect(page.get_by_text('运行概览 · v2', exact=True)).to_be_visible()

            # Loading v1 is local; an unreadable v3 acknowledgement must never replay the PUT.
            button('载入此版本').last.click()
            expect(mode).to_contain_text('主线路优先 · 备用均衡')
            assert len(writes) == 2 and state['revision'] == 2
            lose_answer = True
            button('保存调度策略').click()
            confirm.click()
            expect(page.get_by_text('操作结果待确认', exact=True)).to_be_visible()
            expect(page.get_by_text('运行概览 · v3', exact=True)).to_be_visible()
            expect(button('保存调度策略')).to_be_disabled()
            button('我已核对记录').click()
            button('载入最新配置').click()
            assert len(writes) == 3 and writes[-1]['revision'] == 2 and state['plan'] == writes[0]['plan']
            lose_answer = False
            print('PASS revisions: window switch, conflict, restore as draft, unconfirmed save without replay', flush=True)
        heading = page.get_by_text('基础线路与媒体加速', exact=True)
        heading.scroll_into_view_if_needed()
        expect(heading).to_be_in_viewport()
        policy = page.get_by_role('combobox', name='API 线路规则')
        policy.click()
        page.get_by_role('option', name='PicPony API', exact=True).click()
        expect(button('测试链接')).to_be_visible()
        policy.click()
        page.get_by_role('option',name='第三方线路',exact=True).click()
        page.get_by_role('textbox',name='第三方候选地址').fill('https://gallery.example.org\nhttps://backup.example.org')
        page.screenshot(path=out/f'base-settings-{width}.png')
        button('保存线路设置').click()
        expect(dialog).to_contain_text('图库 API：第三方线路')
        confirm.click()
        active = page.get_by_text('当前使用的第三方地址：https://gallery.example.org。', exact=True)
        expect(active).to_be_visible()
        assert stored['global_api_route_policy'] == 'third_party'
        policy.click()
        page.get_by_role('option',name='按用户设置',exact=True).click()
        button('保存线路设置').click()
        expect(dialog).to_contain_text('图库 API：按用户设置')
        confirm.click()
        expect(active).to_have_count(0)
        assert stored['global_api_route_policy'] == 'auto'
        print('PASS',width,'accordion, preserved draft, base route candidates, policy reset',flush=True)
        if width > 600:
            observer=ctx.new_page()
            observer.goto(base+'/settings',wait_until='networkidle')
            expect(observer.get_by_text('加载与画质', exact=True)).to_be_visible()
            observer.get_by_role('button', name='重新检测', exact=True).click()
            expect(observer.get_by_text('公开图库：主线路优先 · 备用均衡')).to_be_visible()
            expect(observer.get_by_text('API：直连，已由管理员统一指定')).to_be_visible()
            expect(observer.get_by_role('switch', name='启用 PicPony API', exact=True)).to_have_count(0)
            expect(observer.get_by_role('switch', name='并行加载', exact=True)).to_be_visible()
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
