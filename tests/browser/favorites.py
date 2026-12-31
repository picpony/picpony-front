"""Full-page regressions for live favourites and untrusted tag names.

Run: bun run test:favorites (or node tests/browser/run.mjs --favorites).
"""
import json
import re
import sys
import urllib.parse

from playwright.sync_api import expect, sync_playwright

from fixtures import FixtureProxy, create_context, image_record, unwrap
from runtime import launch_browser, parse_runner_args

FAV_USER = {
    'id': 1,
    'username': 'fixture',
    'token': 'favorites-regression',
    'csrfToken': 'favorites-csrf',
    'role': 'user',
}


def _me_fixture():
    return {
        'id': 1,
        'username': 'fixture',
        'email': None,
        'email_verified': False,
        'role': 'user',
        'coins': 0,
        'experience': 0,
        'avatar': None,
        'banner': None,
        'bio': '',
        'gender': '',
        'race': '',
        'birthday': None,
        'created_at': '2024-01-01T00:00:00Z',
        'profile_revision': 1,
        'settings_revision': 1,
        'upstream_identity': None,
        'developer_access': {
            'user_id': 1,
            'revision': 1,
            'enabled': False,
            'active': False,
            'banned': False,
            'source': None,
            'maintenance_generation': 0,
            'maintenance_expires_at': None,
            'inactive_reason': None,
            'attempts': 0,
        },
    }


class FavoritesFixtures:
    def __init__(self, base, fixtures_url):
        self.base = base.rstrip('/')
        self.proxy = FixtureProxy(self.base, fixtures_url)
        self.favorites = [2000 + i for i in range(120)]
        self.mutations = 0
        self.fail_refresh = True
        self.translated_tags = set()

    @staticmethod
    def _json(route, value, status=200):
        route.fulfill(status=status, content_type='application/json', body=json.dumps(value))

    def _folder_row(self):
        return {
            'id': 1,
            'name': '主收藏夹',
            'is_main': True,
            'created_at': '2024-01-01T00:00:00Z',
            'image_count': len(self.favorites),
            'latest_image_id': 2000,
        }

    def __call__(self, route):
        request = route.request
        parsed = urllib.parse.urlparse(request.url)
        method = request.method

        picpony = None
        if re.match(r'/api/v1(/|$)', parsed.path) and not parsed.path.startswith('/api/v1/json'):
            picpony = parsed.path[len('/api/v1'):]

        if picpony == '/me' and method == 'GET':
            self._json(route, {'user': {**_me_fixture(), 'settings': {}}})
            return

        if picpony == '/me/favorite-folders' and method == 'GET':
            self._json(
                route,
                {
                    'folders': [
                        self._folder_row(),
                        {
                            'id': 2,
                            'name': '插图（场景）',
                            'is_main': False,
                            'created_at': '2024-01-01T00:00:00Z',
                            'image_count': 28,
                            'latest_image_id': 2001,
                        },
                        {
                            'id': 3,
                            'name': '参考（正剧相关，设定图、分镜与场景配色汇总）',
                            'is_main': False,
                            'created_at': '2024-01-01T00:00:00Z',
                            'image_count': 1,
                            'latest_image_id': 2002,
                        },
                        {
                            'id': 4,
                            'name': '单体，非场景插图',
                            'is_main': False,
                            'created_at': '2024-01-01T00:00:00Z',
                            'image_count': 14,
                            'latest_image_id': 2003,
                        },
                    ],
                    'privacy_space': {
                        'owner_id': 1,
                        'has_password': False,
                        'unlock_seconds': 0,
                        'active': False,
                        'unlocked': False,
                        'expires_at': None,
                        'visible': False,
                        'image_count': None,
                    },
                },
            )
            return

        if picpony == '/me/favorites' and method == 'GET':
            params = urllib.parse.parse_qs(parsed.query)
            page_num = int(params.get('page', ['1'])[0]) or 1
            per_page = int(params.get('per_page', ['100'])[0]) or 100
            items = [
                {'image_id': image_id, 'created_at': '2024-01-01T00:00:00Z', 'folder_ids': [1]}
                for image_id in self.favorites
            ]
            start = (page_num - 1) * per_page
            page_items = items[start:start + per_page]
            self._json(
                route,
                {
                    'image_ids': [item['image_id'] for item in page_items],
                    'items': page_items,
                    'total': len(items),
                    'page': page_num,
                    'per_page': per_page,
                },
            )
            return

        toggle = picpony and re.fullmatch(r'/me/favorites/(\d+)', picpony)
        if toggle and method == 'PUT':
            image_id = int(toggle.group(1))
            saved = bool(json.loads(request.post_data or '{}').get('saved'))
            self.mutations += 1
            if saved:
                self.favorites = [image_id, *[v for v in self.favorites if v != image_id]]
            else:
                self.favorites = [v for v in self.favorites if v != image_id]
            self._json(route, {'image_id': image_id, 'folder_ids': [1] if saved else [], 'favorited': saved})
            return

        if picpony == '/dictionary/translations' and method == 'POST':
            for tag in json.loads(request.post_data or '{}').get('tags', []):
                self.translated_tags.add(tag)
            self._json(route, {'translations': {}, 'categories': {}})
            return

        target = unwrap(request.url, self.base)
        if target.path.endswith('/search/images'):
            query = urllib.parse.parse_qs(target.query).get('q', [''])[0]
            # Positive `id:` terms only: ignore `-id:N` public blacklist exclusions.
            ids = [int(match.group(1)) for match in re.finditer(r'(?<![-\w])id:(\d+)', query)]
            if self.mutations == 1 and 2100 in ids and self.fail_refresh:
                self.fail_refresh = False
                # A timeout allows manual retry; a rate limit must hide it during the hold.
                self._json(route, {'error': 'Retry this refresh'}, status=408)
                return
            if ids:
                self._json(route, {'images': [image_record(image_id) for image_id in ids], 'total': len(ids)})
                return

        if target.path.endswith('/images/2010'):
            self._json(
                route,
                {'image': {**image_record(2010), 'tags': ['safe', 'species:__proto__', 'species:constructor']}},
            )
            return

        self.proxy(route)


def main():
    base, fixtures_url, _ = parse_runner_args()
    fixtures = FavoritesFixtures(base, fixtures_url)
    with sync_playwright() as playwright:
        with launch_browser(playwright) as browser:
            context = create_context(
                browser,
                base,
                route_handler=fixtures,
                width=1440,
                height=1000,
                motion='off',
                motion_speed=None,
                user=FAV_USER,
            )
            try:
                page = context.new_page()
                errors = []
                page.on('pageerror', lambda error: errors.append(str(error)))
                page.goto(base + '/favorites', wait_until='networkidle')
                # A long folder title must truncate inside its 2-column track rather than widening
                # its card and cover across the grid gap onto the neighbouring folder.
                page.set_viewport_size({'width': 390, 'height': 900})
                expect(page.locator('[data-folder-card]')).to_have_count(4)
                geometry = page.evaluate(
                    """() => {
                      const cards = [...document.querySelectorAll('[data-folder-card]')];
                      const left = cards[2].getBoundingClientRect();
                      const right = cards[3].getBoundingClientRect();
                      const title = cards[2].querySelector('[title]');
                      return {
                        leftWidth: left.width,
                        rightWidth: right.width,
                        leftHeight: left.height,
                        rightHeight: right.height,
                        gap: right.left - left.right,
                        truncated: title ? title.scrollWidth > title.clientWidth : false,
                      };
                    }"""
                )
                assert abs(geometry['leftWidth'] - geometry['rightWidth']) <= 1, geometry
                assert abs(geometry['leftHeight'] - geometry['rightHeight']) <= 1, geometry
                assert geometry['gap'] >= 6, geometry
                assert geometry['truncated'], geometry
                page.set_viewport_size({'width': 1440, 'height': 1000})

                page.locator('a[href="/favorites/folder/1"]').click()
                cards = page.locator('[data-page-content] a[href^="/pic/"]')
                expect(cards).to_have_count(50)

                # Selection is the existing gallery, with sibling keyboard controls; Back peels it.
                page.get_by_role('button', name='选择', exact=True).click()
                selected = page.locator('[data-select-card]')
                expect(selected).to_have_count(50)
                selected.first.focus()
                page.keyboard.press('Space')
                expect(selected.first).to_have_attribute('aria-checked', 'true')
                selected.nth(2).click(modifiers=['Shift'])
                expect(page.get_by_text('已选择 3 张', exact=True)).to_be_visible()
                assert page.locator('a button').count() == 0
                assert page.locator('.image-card[inert]').count() == 50
                page.evaluate('history.back()')
                expect(page.get_by_role('button', name='选择', exact=True)).to_be_focused()
                expect(page).to_have_url(base + '/favorites/folder/1')
                expect(cards).to_have_count(50)

                page.get_by_role('button', name='第 2 页', exact=True).click()
                expect(page).to_have_url(base + '/favorites/folder/1?page=2')
                expect(page.locator('a[href="/pic/2090"]')).to_have_count(1)
                page.go_back()
                expect(page).to_have_url(base + '/favorites/folder/1')
                expect(page.locator('#app-sidebar a[href="/favorites"]')).to_have_attribute('aria-current', 'location')
                current_page = page.locator('[data-pagination] [aria-current=page]')
                expect(current_page).to_have_text('1')
                expect(page.locator('a[href="/pic/2010"]')).to_have_count(1)
                page.go_forward()
                expect(page).to_have_url(base + '/favorites/folder/1?page=2')
                expect(current_page).to_have_text('2')
                page.locator('a[href="/pic/2090"]').first.click()
                expect(page.locator('[data-image-detail-overlay]')).to_be_visible()
                page.get_by_role('button', name='收藏', exact=True, pressed=True).click()
                expect(page.get_by_role('button', name='收藏', exact=True, pressed=False)).to_be_visible()
                page.keyboard.press('Escape')
                expect(page).to_have_url(base + '/favorites/folder/1?page=2')
                expect(page.get_by_role('button', name='重试', exact=True)).to_be_visible()
                expect(cards).to_have_count(49)
                page.get_by_role('button', name='重试', exact=True).click()
                expect(cards).to_have_count(50)
                expect(page.locator('a[href="/pic/2090"]')).to_have_count(0)

                page.locator('a[href="/pic/2099"]').first.click()
                page.get_by_role('button', name='收藏', exact=True, pressed=True).click()
                expect(page.get_by_role('button', name='收藏', exact=True, pressed=False)).to_be_visible()
                page.keyboard.press('Escape')
                expect(page).to_have_url(base + '/favorites/folder/1?page=2')
                expect(cards).to_have_count(50)
                expect(page.locator('a[href="/pic/2099"]')).to_have_count(0)

                page.get_by_role('button', name='第 3 页', exact=True).click()
                expect(cards).to_have_count(18)
                page.get_by_role('button', name='第 1 页', exact=True).click()
                expect(cards).to_have_count(50)
                page.locator('a[href="/pic/2010"]').first.click()
                expect(page.get_by_role('button', name='species:__proto__', exact=True)).to_be_visible()
                expect(page.get_by_role('button', name='species:constructor', exact=True)).to_be_visible()

                page.goto(base + '/search?q=pony&page=2', wait_until='networkidle')
                search = page.locator('[data-page-content] input[role="combobox"]')
                expect(search).to_have_value('pony')
                search.evaluate('(el) => { window.retainedSearchInput = el; }')
                page.locator('[data-page-content] a[href^="/pic/"]').first.click()
                expect(page.locator('[data-image-detail-overlay]')).to_be_visible()
                expect(search).to_have_value('pony')
                page.keyboard.press('Escape')
                expect(page).to_have_url(base + '/search?q=pony&page=2')
                expect(search).to_have_value('pony')
                page.go_forward(wait_until='domcontentloaded')
                expect(page.locator('[data-image-detail-overlay]')).to_be_visible()
                expect(search).to_have_value('pony')
                assert search.evaluate('(el) => el === window.retainedSearchInput'), 'The background search remounted'
                page.go_back(wait_until='domcontentloaded')
                expect(page).to_have_url(base + '/search?q=pony&page=2')
                expect(search).to_have_value('pony')
                assert not errors, errors
            finally:
                context.close()

    assert fixtures.mutations == 2, f'Expected 2 mutations, got {fixtures.mutations}'
    assert '__proto__' in fixtures.translated_tags and 'constructor' in fixtures.translated_tags, (
        'Reserved tag names must also be queried',
        fixtures.translated_tags,
    )
    print('Favourites keep the current folder page after mutation; reserved tag names render safely.', flush=True)
    return 0


if __name__ == '__main__':
    sys.exit(main())
