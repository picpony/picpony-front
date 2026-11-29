"""Shared browser fixtures, route interception, context setup, media synthesis, and axe audits.

This module intentionally has zero import-time side effects: it never reads `sys.argv`, never
touches the filesystem on import, and never opens network connections until invoked.
"""
import base64
import io
import json
import os
import re
import tempfile
import urllib.parse
import urllib.request

from runtime import REPO_ROOT

HEIGHTS = [1200, 1600, 900, 2000, 1400]
THUMB = '.image-card [data-image-hero-role="thumbnail"]'
STAMP = 'Mon 2024-01-01 8:00 AM CST (UTC+08:00)'

USER = {
    'id': 1,
    'username': 'fixture',
    'role': 'user',
    'token': 'review-fixture-token',
    'email': 'review@example.test',
    'email_verified': True,
    'avatar': '',
    'experience': 1350,
}

ADMIN_USER = {
    'id': 1,
    'username': 'Review Admin',
    'role': 'super_admin',
    'token': 'review-fixture-token',
    'api_key': 'review-fixture-key',
    'email': 'review@example.test',
    'email_verified': True,
    'avatar': '',
    'experience': 1350,
    'coins': 100,
}

# The Rust backend's folder rows (`GET /api/v1/users/{owner_id}/favorite-folders`).
FOLDERS = [
    {'id': 1, 'name': '主收藏夹', 'is_main': True, 'created_at': STAMP, 'image_count': 1139, 'latest_image_id': 3004},
    {'id': 8, 'name': '测试合并', 'is_main': False, 'created_at': STAMP, 'image_count': 10, 'latest_image_id': 3005},
    {'id': 61, 'name': 'panel', 'is_main': False, 'created_at': STAMP, 'image_count': 0, 'latest_image_id': None},
]

DEFAULT_STORAGE = {
    'picpony_dev_banner_dismissed': 'true',
    'trixie_use_cdn': 'false',
    'picpony_use_proxy': 'false',
    'picpony_hk_relay': 'false',
}

_LOCAL_PASSTHROUGH_BLOCKED = ('/api/v1', '/relay', '/search-api', '/_next/image')
_VP8_CLIP_CACHE = []
_AXE_SOURCE_CACHE = []


def image_record(image_id):
    """Synthetic Derpibooru/Philomena image DTO with deterministic aspect ratios."""
    stem = f'https://derpicdn.net/img/2024/1/1/{image_id}'
    height = HEIGHTS[image_id % len(HEIGHTS)]
    return {
        'id': image_id,
        'name': f'fixture_{image_id}',
        'width': 1600,
        'height': height,
        'view_url': stem + '/view.png',
        'representations': {
            key: f'{stem}/{key}.png'
            for key in ('full', 'large', 'medium', 'small', 'tall', 'thumb', 'thumb_small', 'thumb_tiny')
        },
        'aspect_ratio': 1600 / height,
        'format': 'png',
        'source_url': None,
        'uploader': 'fixture',
        'uploader_id': 1,
        'created_at': '2024-01-01T00:00:00Z',
        'size': 1024,
        'score': 42,
        'comment_count': 3,
        'tags': ['pony', 'safe', 'solo'],
        'description': '',
        'upvotes': 40,
        'downvotes': 2,
    }


def unwrap(raw, base='http://127.0.0.1'):
    """Unwrap nested `?url=` relay/proxy parameters to the underlying target URL."""
    for _ in range(5):
        parsed = urllib.parse.urlparse(raw)
        inner = urllib.parse.parse_qs(parsed.query).get('url', [None])[0]
        if not inner:
            return parsed
        raw = urllib.parse.urljoin(base, inner)
    return urllib.parse.urlparse(raw)


def _origin_of(raw):
    parsed = urllib.parse.urlparse(raw)
    return parsed.scheme, parsed.netloc


class FixtureProxy:
    """Routes Playwright browser requests through the local Node fixture server.

    Always bypasses system HTTP proxies (`ProxyHandler({})`), forwards the HTTP method and
    response status code, strips volatile `_t` cache-busters, and aborts unmocked external hosts.
    """

    def __init__(self, base, fixtures, *, strip_cache_buster=True, timeout=10):
        self.base = base.rstrip('/')
        self.fixtures = fixtures.rstrip('/')
        self._base_origin = _origin_of(self.base)
        self.strip_cache_buster = strip_cache_buster
        self.timeout = timeout
        self.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        self.cache = {}
        self.errors = []

    def is_local_passthrough(self, url):
        parsed = urllib.parse.urlparse(url)
        return _origin_of(url) == self._base_origin and not parsed.path.startswith(_LOCAL_PASSTHROUGH_BLOCKED)

    def lookup(self, raw_url, method='GET'):
        parsed = urllib.parse.urlparse(raw_url)
        if self.strip_cache_buster and parsed.query:
            pairs = [(k, v) for k, v in urllib.parse.parse_qsl(parsed.query) if k != '_t']
            normalized = parsed._replace(query=urllib.parse.urlencode(pairs)).geturl()
        else:
            normalized = raw_url
        key = (normalized, method)
        if key not in self.cache:
            target = (
                self.fixtures
                + '/__review_fixture?'
                + urllib.parse.urlencode({'url': normalized, 'method': method})
            )
            try:
                with self.opener.open(target, timeout=self.timeout) as response:
                    self.cache[key] = json.load(response)
            except Exception as error:
                self.errors.append(str(error))
                return None
        return self.cache[key]

    def fulfill_fixture(self, route):
        request = route.request
        answer = self.lookup(request.url, request.method)
        if answer is None:
            route.abort()
            return
        body = base64.b64decode(answer['body']) if answer.get('binary') else answer['body']
        route.fulfill(
            status=answer.get('status', 200),
            content_type=answer['contentType'],
            body=body,
        )

    def __call__(self, route):
        if self.is_local_passthrough(route.request.url):
            try:
                route.continue_()
            except Exception:
                pass  # Page or context closed mid-request.
            return
        self.fulfill_fixture(route)


class GalleryFixtures:
    """Rich gallery/profile/hero fixture handler with synthetic PNGs and holdable reads."""

    def __init__(self, base, fixtures, *, hold_uploads=False, hold_details=False):
        self.base = base.rstrip('/')
        self.fixtures = fixtures.rstrip('/')
        self.proxy = FixtureProxy(self.base, self.fixtures)
        self.cache = self.proxy.cache
        self.pngs = {}
        self.pending_uploads = []
        self.pending_details = []
        self.details = []
        self.allowed_details = set()
        self.profile_reads = []
        self.upload_queries = []
        self.folder_reads = []
        self.history = []
        self.hold_uploads = hold_uploads
        self.hold_details = hold_details

    @staticmethod
    def json(route, value, status=200):
        route.fulfill(
            status=status,
            content_type='application/json',
            body=json.dumps(value),
            headers={'access-control-allow-origin': '*'},
        )

    def png(self, image_id):
        if image_id not in self.pngs:
            from PIL import Image, ImageDraw

            # Actual pixels (not a transparent placeholder) are needed by canvas frame capture.
            width, height = 400, HEIGHTS[image_id % len(HEIGHTS)] // 4
            image = Image.new('RGB', (width, height), (65 + image_id % 110, 115, 170))
            draw = ImageDraw.Draw(image)
            draw.rectangle((width // 5, height // 5, width * 4 // 5, height * 4 // 5), fill=(220, 180, 100))
            draw.line((0, 0, width, height), fill=(60, 70, 80), width=6)
            draw.text((20, 20), f'IMAGE {image_id}', fill=(250, 250, 245))
            buf = io.BytesIO()
            image.save(buf, format='PNG')
            self.pngs[image_id] = buf.getvalue()
        return self.pngs[image_id]

    def release_uploads(self):
        self.hold_uploads = False
        for route, value in self.pending_uploads:
            self.json(route, value)
        self.pending_uploads.clear()

    def release_details(self):
        self.hold_details = False
        for route, image_id in self.pending_details:
            self.json(route, {'image': image_record(image_id)})
        self.pending_details.clear()

    def abort_pending(self):
        for route, _ in self.pending_uploads + self.pending_details:
            try:
                route.abort()
            except Exception:
                pass
        self.pending_uploads.clear()
        self.pending_details.clear()

    def __call__(self, route):
        request = route.request
        parsed = urllib.parse.urlparse(request.url)
        target = unwrap(request.url, self.base)
        params = urllib.parse.parse_qs(target.query)
        # PicPony's Rust backend (`/api/v1/...`, never Derpibooru's `/api/v1/json/...`), by route.
        picpony = None
        if re.match(r'/api/v1(/|$)', parsed.path) and not parsed.path.startswith('/api/v1/json'):
            picpony = parsed.path[len('/api/v1'):]
        visit = picpony and re.fullmatch(r'/me/browsing-history/(\d+)', picpony)
        if visit and request.method == 'PUT':
            self.history.append({'image_id': int(visit.group(1)), **json.loads(request.post_data or '{}')})
            self.json(route, {'current_revision': len(self.history)})
            return
        profile = picpony and re.fullmatch(r'/users/([^/]+)', picpony)
        if (profile and request.method == 'GET') or '/profiles/' in target.path:
            self.profile_reads.append({
                'action': 'get_user_profile' if profile else None,
                'userId': profile.group(1) if profile else None,
                'path': target.path,
            })
        folders = picpony and re.fullmatch(r'/users/([^/]+)/favorite-folders', picpony)
        if folders and request.method == 'GET':
            self.folder_reads.append(folders.group(1))
            self.json(route, {'folders': FOLDERS})
            return
        api_path = target.path.replace('/api/v1/json', '')
        detail = re.fullmatch(r'/images/(\d+)', api_path)
        if detail:
            image_id = int(detail.group(1))
            self.details.append(image_id)
            if self.hold_details:
                self.pending_details.append((route, image_id))
            else:
                self.json(route, {'image': image_record(image_id)})
            return
        if api_path == '/search/images':
            query = params.get('q', [''])[0]
            if 'uploader_id:' in query:
                count = int(params.get('per_page', ['12'])[0])
                page = int(params.get('page', ['1'])[0])
                self.upload_queries.append(query)
                value = {'total': 48, 'images': [image_record(3000 + (page - 1) * count + i) for i in range(count)]}
                if self.hold_uploads:
                    self.pending_uploads.append((route, value))
                else:
                    self.json(route, value)
                return
            # Positive `id:` terms only: a list query also carries `-id:N` blacklist exclusions.
            ids = [int(found) for found in re.findall(r'(?<![-\w])id:(\d+)', query)]
            if ids:
                self.json(route, {'total': len(ids), 'images': [image_record(image_id) for image_id in ids]})
                return
        if api_path.startswith('/profiles/'):
            self.json(route, {
                'user': {
                    'id': 1,
                    'name': 'fixture',
                    'slug': 'fixture',
                    'avatar': None,
                    'avatar_url': None,
                    'description': '',
                    'uploads_count': 48,
                    'comments_count': 3,
                    'posts_count': 2,
                    'created_at': '2024-01-01T00:00:00Z',
                    'awards': [],
                },
            })
            return
        if request.resource_type == 'image' and (not request.url.startswith(self.base) or parsed.path == '/_next/image'):
            match = re.search(r'/2024/1/1/(\d+)/', target.path)
            image_id = int(match.group(1)) if match else 3000
            route.fulfill(
                status=200,
                content_type='image/png',
                body=self.png(image_id),
                headers={'access-control-allow-origin': '*'},
            )
            return
        self.proxy(route)


Fixtures = GalleryFixtures


def vp8_fixture_clip():
    """Return bytes of a decodable 2-second 320x240 VP8 WebM clip, cached in memory."""
    if not _VP8_CLIP_CACHE:
        os.environ.setdefault('OPENCV_LOG_LEVEL', 'ERROR')
        import cv2
        import numpy

        with tempfile.TemporaryDirectory(prefix='picpony-vp8-') as tmp:
            clip_path = os.path.join(tmp, 'clip.webm')
            writer = cv2.VideoWriter(clip_path, cv2.VideoWriter_fourcc(*'VP80'), 10, (320, 240))
            for index in range(20):
                writer.write(numpy.full((240, 320, 3), (40 + index * 8, 120, 200), dtype=numpy.uint8))
            writer.release()
            with open(clip_path, 'rb') as handle:
                _VP8_CLIP_CACHE.append(handle.read())
    return _VP8_CLIP_CACHE[0]


def create_context(
    browser,
    base,
    *,
    route_handler=None,
    width=1440,
    height=900,
    scheme='light',
    motion='standard',
    motion_speed='default',
    entrance_motion=None,
    motion_effects=None,
    reduced_motion=None,
    user=None,
    storage=None,
    cookies=None,
    preserve_existing_storage=False,
    init_scripts=(),
    device_scale_factor=None,
    is_mobile=None,
    has_touch=None,
    timezone_id=None,
    service_workers='block',
):
    """Create a Playwright BrowserContext pre-configured with localStorage, cookies, and routes."""
    mobile = (width < 500) if is_mobile is None else is_mobile
    touch = (width < 500) if has_touch is None else has_touch
    context_kwargs = {
        'viewport': {'width': width, 'height': height},
        'color_scheme': scheme,
        'is_mobile': mobile,
        'has_touch': touch,
        'service_workers': service_workers,
    }
    if reduced_motion is not None:
        context_kwargs['reduced_motion'] = reduced_motion
    if device_scale_factor is not None:
        context_kwargs['device_scale_factor'] = device_scale_factor
    if timezone_id is not None:
        context_kwargs['timezone_id'] = timezone_id
    context = browser.new_context(**context_kwargs)
    if route_handler is not None:
        context.route('**/*', route_handler)
    stored = dict(DEFAULT_STORAGE)
    if motion is not None:
        stored['picpony_motion'] = motion
    if motion_speed is not None:
        stored['picpony_motion_speed'] = motion_speed
    if entrance_motion is not None:
        stored['picpony_entrance_motion'] = entrance_motion
    if motion_effects is not None:
        stored['picpony_motion_effects'] = motion_effects
    if user is not None:
        stored['user_info'] = json.dumps(user)
    if storage:
        stored.update(storage)
    if stored:
        if preserve_existing_storage:
            script = (
                'for (const [k, v] of Object.entries('
                + json.dumps(stored)
                + ')) if (localStorage.getItem(k) === null) localStorage.setItem(k, v);'
            )
        else:
            script = (
                'for (const [k, v] of Object.entries('
                + json.dumps(stored)
                + ')) localStorage.setItem(k, v);'
            )
        context.add_init_script(script)
    for script in init_scripts:
        context.add_init_script(script)
    if cookies:
        cookie_url = base.rstrip('/') + '/'
        context.add_cookies([{'name': k, 'value': v, 'url': cookie_url} for k, v in cookies.items()])
    return context


def _axe_source():
    if not _AXE_SOURCE_CACHE:
        _AXE_SOURCE_CACHE.append(
            (REPO_ROOT / 'node_modules' / 'axe-core' / 'axe.min.js').read_text(encoding='utf-8')
        )
    return _AXE_SOURCE_CACHE[0]


def run_axe_audit(page, *, active_pane_overflow=False, nested_scope='document'):
    """Inject axe-core and return WCAG 2.0/2.1 A+AA violations, overflow metrics, and nested controls."""
    page.evaluate(_axe_source())
    return page.evaluate(
        """async ({activePaneOverflow, nestedScope}) => {
          const result = await axe.run(document, {
            runOnly: {type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']},
            // Palette exceptions: docs/design/colour.md#known-contrast-exceptions.
            // The generator checks its role matrix; browser suites check the other WCAG contracts.
            rules: {'color-contrast': {enabled: false}},
          });
          const main = document.querySelector('main');
          const scroller = document.querySelector('[data-app-scroller]') || document.querySelector('main.app-scroller');
          const overflow = {
            document: document.documentElement.scrollWidth - innerWidth,
            main: main ? main.scrollWidth - main.clientWidth : 0,
            scroller: scroller ? scroller.scrollWidth - scroller.clientWidth : 0,
          };
          if (activePaneOverflow && main) {
            const pane = main.querySelector('[role=tabpanel][data-tab-pane-active]');
            overflow.activePane = pane ? pane.scrollWidth - pane.clientWidth : 0;
          }
          const scope = nestedScope === 'main' && main ? main : document;
          return {
            violations: result.violations.map(v => ({
              id: v.id,
              impact: v.impact,
              nodes: v.nodes.map(n => ({target: n.target, html: n.html, summary: n.failureSummary})),
            })),
            textLength: main?.innerText.trim().length ?? 0,
            overflow,
            invalidNestedControls: [...scope.querySelectorAll('button button, a button, button a, a a')]
              .filter(e => e.getClientRects().length)
              .map(e => e.outerHTML.slice(0, 200)),
          };
        }""",
        {'activePaneOverflow': active_pane_overflow, 'nestedScope': nested_scope},
    )
