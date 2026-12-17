"""Profile galleries and hero return paths against a production build.

Run: bun run build && bun run test:profile-gallery
All business traffic is intercepted, including generated, decodable image bytes.
"""
import json
import re
import sys
import urllib.parse

from playwright.sync_api import expect, sync_playwright

from fixtures import FOLDERS, HEIGHTS, THUMB, USER, GalleryFixtures, create_context
from runtime import launch_browser, output_dir, parse_runner_args

# Observe browser-rendered frames without reaching into the controller's private state.
FRAME_RECORDER = """() => {
  window.__galleryFrames = [];
  window.__galleryRecording = false;
  const rect = node => {
    if (!node) return null;
    const r = node.getBoundingClientRect();
    return {x:r.x,y:r.y,width:r.width,height:r.height};
  };
  const sample = () => {
    if (window.__galleryRecording) {
      const root = document.documentElement;
      window.__galleryFrames.push({
        state:root.dataset.imageHeroState, transition:root.dataset.imageHeroTransition,
        scroll:document.querySelector('[data-image-hero-gallery-scroll]')?.scrollTop,
        stage:!!document.querySelector('[data-image-hero-stage]'),
        flight:rect(document.querySelector('.image-hero-flyer')),
        hiddenSources:[...document.querySelectorAll('[data-image-hero-role="thumbnail"]')]
          .filter(n => n.style.opacity === '0').map(n => ({
            id:n.dataset.imageHeroId, pane:n.closest('[data-tab-pane]')?.dataset.tabPane,
            active:!n.closest('[data-tab-pane]') || n.closest('[data-tab-pane]').hasAttribute('data-tab-pane-active'),
            rect:rect(n)
          }))
      });
    }
    requestAnimationFrame(sample);
  };
  requestAnimationFrame(sample);
}"""


def wait_pending(page, queue, label):
    for _ in range(50):
        if queue:
            return
        page.wait_for_timeout(100)
    raise AssertionError(f'No {label} request arrived')


def gallery_scope(page):
    pane = page.locator('[data-tab-pane-active]')
    return pane if pane.count() else page.locator('main')


def inspect_grid(page, expected_count, baseline=None):
    scope = gallery_scope(page)
    expect(scope.locator(THUMB)).to_have_count(expected_count)
    page.wait_for_timeout(650)
    rows = scope.locator(THUMB).evaluate_all(
        """nodes => nodes.map(n => {
          const card=n.closest('.image-card'), slot=card.closest('.masonry-item') || card, r=slot.getBoundingClientRect();
          const picture=n.querySelector('img'), s=getComputedStyle(n);
          return {id:Number(n.dataset.imageHeroId),width:r.width,height:r.height,x:r.x,y:r.y,
            thumbWidth:n.getBoundingClientRect().width,thumbHeight:n.getBoundingClientRect().height,
            aspect:s.aspectRatio,radius:s.borderRadius,linked:card.querySelector('a')?.pathname,
            inViewport:r.bottom>0 && r.top<innerHeight,
            decoded:!!picture && picture.complete && picture.naturalWidth>0,
            imageRatio:picture?.naturalWidth/picture?.naturalHeight,
            badges:card.querySelector('[data-image-hero-chrome]')?.textContent.trim()};
        })"""
    )
    columns = sorted({round(row['x']) for row in rows})
    first_column = sorted((row for row in rows if round(row['x']) == columns[0]), key=lambda row: row['y'])
    layout = {
        'cols': len(columns),
        'gap': round(columns[1] - columns[0] - rows[0]['width']) if len(columns) > 1 else 0,
        'rowGap': round(first_column[1]['y'] - first_column[0]['y'] - first_column[0]['height'])
        if len(first_column) > 1
        else None,
        'radius': rows[0]['radius'],
    }
    expected_cols = 4 if page.viewport_size['width'] >= 1024 else 2
    assert layout['cols'] == expected_cols, layout
    expected_gap = 16 if page.viewport_size['width'] >= 640 else 8
    assert layout['gap'] == layout['rowGap'] == expected_gap, layout
    assert len({round(row['thumbWidth'] / row['thumbHeight'], 2) for row in rows}) >= 3, 'Previews became square tiles'
    for row in rows:
        w, h = map(float, row['aspect'].split('/'))
        assert abs(row['thumbWidth'] / row['thumbHeight'] - w / h) < 0.01, row
        if row['id'] < 100000:
            assert abs(w / h - 1600 / HEIGHTS[row['id'] % len(HEIGHTS)]) < 0.01, row
        assert row['linked'] == f"/pic/{row['id']}", row
        if row['inViewport']:
            assert row['decoded'], f'Visible preview did not decode: {row}'
    if baseline:
        assert {key: layout[key] for key in baseline} == baseline, (layout, baseline)
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), 'Horizontal overflow'
    return layout


def select_page_two(page):
    scope = gallery_scope(page)
    scope.get_by_role('button', name='第 2 页', exact=True).click()
    page.mouse.move(0, 0)
    expect(scope.locator('[aria-current="page"]')).to_have_text('2')
    expect(scope.locator(THUMB + '[data-image-hero-id="3012"]')).to_be_visible()
    # Same URL and tab; Back and Forward must restore the actual list, not only its number.
    page.go_back()
    expect(scope.locator('[aria-current="page"]')).to_have_text('1')
    expect(scope.locator(THUMB + '[data-image-hero-id="3000"]')).to_be_visible()
    page.go_forward()
    expect(scope.locator('[aria-current="page"]')).to_have_text('2')
    expect(scope.locator(THUMB + '[data-image-hero-id="3012"]')).to_be_visible()
    page.wait_for_load_state('networkidle')
    page.wait_for_timeout(600)


def journey(page, base, output, fixtures, label, image_id, animated=True, delayed=False, expected_page=None):
    path = urllib.parse.urlparse(page.url).path
    scope = gallery_scope(page)
    source = scope.locator(THUMB + f'[data-image-hero-id="{image_id}"]')
    source.evaluate(
        """n => {
          const s=document.querySelector('[data-image-hero-gallery-scroll]');
          s.scrollTop += n.getBoundingClientRect().top-s.getBoundingClientRect().top-150;
        }"""
    )
    page.mouse.move(0, 0)
    page.wait_for_timeout(650)
    expect(source.locator('img')).to_be_visible()
    selector = (
        f'[data-tab-pane-active] {THUMB}[data-image-hero-id="{image_id}"]'
        if page.locator('[data-tab-pane-active]').count()
        else THUMB + f'[data-image-hero-id="{image_id}"]'
    )
    page.wait_for_function(
        """selector => {
          const n=document.querySelector(selector), image=n?.querySelector('img');
          return image?.complete && image.naturalWidth>0 && Number(getComputedStyle(image).opacity)>.99;
        }""",
        arg=selector,
    )
    original = source.bounding_box()
    scroll = page.locator('[data-image-hero-gallery-scroll]').evaluate('(n)=>n.scrollTop')
    active_tab = (
        page.locator('[data-tab-pane-active]').get_attribute('data-tab-pane')
        if page.locator('[data-tab-pane-active]').count()
        else None
    )
    assert set(fixtures.details) <= fixtures.allowed_details, f'Unrequested details fetched: {fixtures.details}'
    fixtures.allowed_details.update({image_id - 1, image_id, image_id + 1})
    fixtures.hold_details = delayed
    previous_visits = len(fixtures.history)
    page.evaluate('window.__galleryFrames=[];window.__galleryRecording=true')
    source.locator('..').click()
    page.mouse.move(0, 0)
    if animated:
        expect(page.locator('html')).to_have_attribute('data-image-hero-transition', 'forward')
        expect(page.locator('[data-image-hero-stage]')).to_be_attached()
        expect(page.locator('.image-hero-flight-layer')).to_be_attached()
    if delayed:
        wait_pending(page, fixtures.pending_details, 'image detail')
        page.wait_for_timeout(350)
        if animated:
            stage_text = page.locator('[data-image-detail-host]').inner_text()
            assert 'Invalid Date' not in stage_text and 'NaN' not in stage_text, stage_text
        assert len(fixtures.history) == previous_visits, 'A preview was recorded before its metadata arrived'
        fixtures.release_details()
    expect(page).to_have_url(base + f'/pic/{image_id}', timeout=15000)
    expect(page.locator('html')).to_have_attribute('data-image-hero-state', 'detail-idle', timeout=15000)
    detail = page.locator(f'[data-image-hero-role="detail"][data-image-hero-id="{image_id}"]')
    expect(detail).to_be_visible()
    for _ in range(50):
        if len(fixtures.history) > previous_visits:
            break
        page.wait_for_timeout(100)
    assert len(fixtures.history) == previous_visits + 1, 'Opening detail should record exactly one visit'
    assert fixtures.history[-1]['image_id'] == image_id, fixtures.history[-1]
    page.wait_for_timeout(200)
    opening = page.evaluate('window.__galleryFrames')
    (output / f'{label}-opening.json').write_text(json.dumps(opening, indent=2), encoding='utf-8')
    if animated:
        assert any(frame.get('transition') == 'forward' and frame['stage'] and frame['flight'] for frame in opening), (
            opening
        )
    else:
        assert not any(frame['flight'] for frame in opening), 'Reduced/off motion started a hero flight'
    page.screenshot(path=str(output / f'{label}-detail.png'))
    page.evaluate('window.__galleryFrames=[]')
    page.keyboard.press('Escape')
    expect(page).to_have_url(base + path, timeout=15000)
    expect(page.locator('[data-image-detail-overlay]')).to_have_count(0, timeout=15000)
    page.wait_for_timeout(400)
    closing = page.evaluate('window.__galleryRecording=false;window.__galleryFrames')
    if active_tab:
        expect(page.locator('[data-tab-pane-active]')).to_have_attribute('data-tab-pane', active_tab)
    if expected_page:
        expect(gallery_scope(page).locator('[aria-current="page"]')).to_have_text(str(expected_page))
    returned_scroll = page.locator('[data-image-hero-gallery-scroll]').evaluate('(n)=>n.scrollTop')
    assert abs(scroll - returned_scroll) <= 2, f'Scroll changed: {scroll} -> {returned_scroll}'
    expect(source).to_be_visible()
    assert source.evaluate('(n)=>getComputedStyle(n).opacity') == '1', 'Returned source remains hidden'
    if animated:
        flights = [frame for frame in closing if frame.get('transition') == 'back' and frame['flight']]
        assert flights, 'Escape returned without the gallery hero flight'
        wrong_source = [src for frame in flights for src in frame['hiddenSources'] if not src['active']]
        assert not wrong_source, f'Return flight selected a hidden tab source: {wrong_source[0] if wrong_source else None}'

        def distance(frame):
            rect = frame['flight']
            return max(abs(rect[key] - original[key]) for key in ('x', 'y', 'width', 'height'))

        assert min(map(distance, flights)) < 25, f'Return flight missed its card: {flights[-1]["flight"]} vs {original}'
    else:
        assert not any(frame['flight'] for frame in closing), 'Reduced/off close started a hero flight'
    assert set(fixtures.details) <= fixtures.allowed_details, f'Unrequested details fetched: {fixtures.details}'
    wrong_profile = [read for read in fixtures.profile_reads if read['userId'] not in [None, '1']]
    wrong_profile.extend(
        read for read in fixtures.profile_reads if '/profiles/' in read['path'] and not read['path'].endswith('/profiles/fixture')
    )
    assert not wrong_profile, f'Opening a picture changed the background profile id: {wrong_profile}'
    for item in fixtures.history:
        assert item.get('uploader') == 'fixture', f'History captured preview metadata: {item}'
    page.screenshot(path=str(output / f'{label}-returned.png'))
    return {
        'route': path,
        'tab': active_tab,
        'scrollBefore': scroll,
        'scrollAfter': returned_scroll,
        'openingFrames': len(opening),
        'closingFrames': len(closing),
        'detailRequests': fixtures.details.copy(),
        'profileReads': fixtures.profile_reads.copy(),
        'history': fixtures.history.copy(),
    }


def step_journey(page, base, fixtures, from_id, to_id, expected_page):
    """Open `from_id`, step once with the keyboard to `to_id` (on the next page), close."""
    scope = gallery_scope(page)
    source = scope.locator(THUMB + f'[data-image-hero-id="{from_id}"]')
    source.evaluate(
        """n => {
          const s=document.querySelector('[data-image-hero-gallery-scroll]');
          s.scrollTop += n.getBoundingClientRect().top-s.getBoundingClientRect().top-150;
        }"""
    )
    page.mouse.move(0, 0)
    page.wait_for_timeout(650)
    fixtures.allowed_details.update({from_id - 1, from_id, to_id, to_id + 1})
    fixtures.hold_details = False
    source.locator('..').click()
    page.mouse.move(0, 0)
    expect(page).to_have_url(base + f'/pic/{from_id}', timeout=15000)
    expect(page.locator('html')).to_have_attribute('data-image-hero-state', 'detail-idle', timeout=15000)
    page.wait_for_timeout(300)
    page.keyboard.press('ArrowRight')
    expect(page).to_have_url(base + f'/pic/{to_id}', timeout=15000)
    expect(page.locator(f'[data-image-hero-role="detail"][data-image-hero-id="{to_id}"]')).to_be_visible(timeout=15000)
    page.wait_for_timeout(400)
    page.keyboard.press('Escape')
    expect(page).to_have_url(base + '/user/1', timeout=15000)
    expect(page.locator('[data-image-detail-overlay]')).to_have_count(0, timeout=15000)
    page.wait_for_timeout(500)
    expect(gallery_scope(page).locator('[aria-current="page"]')).to_have_text(str(expected_page))
    target = gallery_scope(page).locator(THUMB + f'[data-image-hero-id="{to_id}"]')
    expect(target).to_be_in_viewport()
    assert set(fixtures.details) <= fixtures.allowed_details, f'Unrequested details fetched: {fixtures.details}'
    return {'from': from_id, 'to': to_id, 'page': expected_page}


def inspect_folders(page, fixtures):
    """The 收藏夹 tab: one card per public folder, linking to the shared-folder route."""
    scope = gallery_scope(page)
    cards = scope.locator('a[href^="/favorites/shared/"]')
    expect(cards).to_have_count(len(FOLDERS))
    assert fixtures.folder_reads, 'The folders tab did not read GET /users/:id/favorite-folders'
    hrefs = cards.evaluate_all('ns => ns.map(n => n.getAttribute("href"))')
    for href, folder in zip(hrefs, FOLDERS):
        assert re.fullmatch(r'/favorites/shared/[^/]+/' + str(folder['id']), href), href
    page.wait_for_function(
        """() => [...document.querySelectorAll('[data-tab-pane-active] a[href^="/favorites/shared/"] img')]
          .every(i => i.complete && i.naturalWidth > 0)"""
    )
    covered = cards.evaluate_all('ns => ns.map(n => !!n.querySelector("img"))')
    assert covered == [folder['latest_image_id'] is not None for folder in FOLDERS], covered
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), 'Horizontal overflow'
    return {'folders': hrefs}


def run_profile(browser, base, fixtures_url, output, name, width, motion, results, failures):
    fixtures = GalleryFixtures(base, fixtures_url, hold_uploads=True, hold_details=True)
    context = create_context(
        browser,
        base,
        route_handler=fixtures,
        width=width,
        height=900,
        scheme='light',
        motion=motion,
        motion_speed='default',
        reduced_motion='reduce' if motion == 'system' else 'no-preference',
        user=USER,
        init_scripts=('(' + FRAME_RECORDER + ')()',),
    )
    page = context.new_page()
    page.set_default_timeout(12000)
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    animated = motion == 'standard'
    try:
        baseline = None
        if animated:
            page.goto(base + '/', wait_until='networkidle')
            baseline = inspect_grid(page, 50)
            assert not fixtures.details, 'Home idle fetched image details'
        page.goto(base + '/user/1', wait_until='domcontentloaded')
        wait_pending(page, fixtures.pending_uploads, 'profile uploads')
        assert all('uploader_id:' in query for query in fixtures.upload_queries), fixtures.upload_queries
        expect(page.locator('[data-tab-pane-active] [data-grid-loading]')).to_have_count(1)
        fixtures.release_uploads()
        page.wait_for_load_state('networkidle')
        inspect_grid(page, 12, baseline)
        assert not fixtures.details, 'Profile idle fetched image details'
        if animated:
            select_page_two(page)
        image_id = 3012 if animated else 3000
        result = journey(
            page,
            base,
            output,
            fixtures,
            name + '-uploads',
            image_id,
            animated=animated,
            delayed=True,
            expected_page=2 if animated else 1,
        )
        results.append({'profile': name, 'case': 'uploads', **result})
        print(f'PASS {name} uploads: masonry, open and return', flush=True)
        if animated:
            result = step_journey(page, base, fixtures, 3023, 3024, expected_page=3)
            results.append({'profile': name, 'case': 'uploads-step', **result})
            print(f'PASS {name} uploads: a step crosses the page and the close turns the list', flush=True)
            page.get_by_role('tab', name='收藏夹', exact=True).click()
            page.mouse.move(0, 0)
            page.wait_for_load_state('networkidle')
            page.wait_for_timeout(600)
            result = inspect_folders(page, fixtures)
            results.append({'profile': name, 'case': 'folders', **result})
            print(f'PASS {name} public folders: one card per folder, covers inside the filters', flush=True)
            page.goto(base + '/derpi/user/fixture', wait_until='networkidle')
            inspect_grid(page, 24, baseline)
            result = journey(page, base, output, fixtures, name + '-derpi', 3000)
            results.append({'profile': name, 'case': 'derpi', **result})
            print(f'PASS {name} Derpi uploads: masonry, open and return', flush=True)
        assert not errors, errors
    except Exception as error:
        failure = {
            'profile': name,
            'error': str(error),
            'pageErrors': errors,
            'url': page.url,
            'details': fixtures.details,
            'profileReads': fixtures.profile_reads,
            'text': page.locator('main').inner_text()[:2000],
        }
        try:
            failure['frames'] = page.evaluate('window.__galleryFrames')
            page.screenshot(path=str(output / f'{name}-failure.png'))
        except Exception:
            pass
        failures.append(failure)
        print(f'FAIL {name}: {error}', flush=True)
    finally:
        fixtures.abort_pending()
        context.close()


def main():
    base, fixtures_url, rest = parse_runner_args()
    output = output_dir('profile-gallery')
    results, failures = [], []
    profiles = [
        ('desktop', 1440, 'standard'),
        ('mobile', 390, 'standard'),
        ('reduced', 1440, 'system'),
        ('off', 390, 'off'),
    ]
    if '--quick' in rest:
        profiles = profiles[:1]
    with sync_playwright() as playwright:
        with launch_browser(playwright) as browser:
            for profile in profiles:
                run_profile(browser, base, fixtures_url, output, *profile, results, failures)
    report_path = output / 'results.json'
    report_path.write_text(
        json.dumps({'results': results, 'failures': failures}, ensure_ascii=False, indent=2),
        encoding='utf-8',
    )
    print(f'{len(results)} gallery journeys passed, {len(failures)} profiles failed; {report_path}', flush=True)
    return 1 if failures else 0


if __name__ == '__main__':
    sys.exit(main())
