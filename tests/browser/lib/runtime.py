"""Shared Python browser test runtime: browser launch, repo paths, artifacts, and CLI args."""
import contextlib
import os
import pathlib
import sys
import urllib.parse
from typing import NamedTuple

try:
    from playwright._impl._errors import TargetClosedError as _TargetClosedError
except ImportError:
    _TargetClosedError = None

REPO_ROOT = pathlib.Path(__file__).resolve().parents[3]


class RunnerArgs(NamedTuple):
    base: str
    fixtures: str
    rest: list[str]


SUPPORTED_ENGINES = ('chromium', 'firefox', 'webkit')


def browser_engine(engine=None):
    """Resolve the Playwright browser engine from an explicit argument or `PICPONY_ENGINE`."""
    raw = (engine if engine is not None else os.environ.get('PICPONY_ENGINE', 'chromium')).strip().lower()
    if raw not in SUPPORTED_ENGINES:
        raise SystemExit(f'Unsupported PICPONY_ENGINE {raw!r}; expected one of: {", ".join(SUPPORTED_ENGINES)}')
    return raw


def browser_options(*, engine=None, **overrides):
    """Build Playwright `<engine>.launch(...)` keyword arguments from environment settings.

    Precedence:
      1. `PICPONY_ENGINE` — Playwright engine (`chromium` default, `firefox`, or `webkit`).
      2. `PICPONY_BROWSER` — absolute path to a browser executable.
      3. `HERO_BROWSER_CHANNEL` — Chromium channel name (`msedge` default, `chromium` for bundled).
    """
    selected = browser_engine(engine)
    executable = os.environ.get('PICPONY_BROWSER')
    if executable:
        options = {'executable_path': executable}
    elif selected == 'chromium':
        channel = os.environ.get('HERO_BROWSER_CHANNEL', 'msedge')
        options = {} if channel == 'chromium' else {'channel': channel}
    else:
        options = {}
    options.update(overrides)
    return options


def _is_teardown_close_error(exc):
    """True for Edge 158 / Playwright 1.49 `crPage.js:497` `browser.close()` teardown crashes."""
    return (
        (_TargetClosedError is not None and isinstance(exc, _TargetClosedError))
        or type(exc).__name__ == 'TargetClosedError'
        or 'Connection closed while reading from the driver' in str(exc)
    )


@contextlib.contextmanager
def launch_browser(playwright, *, headless=True, engine=None, **overrides):
    """Launch the configured Playwright browser engine via `browser_options()` and close it on exit."""
    selected = browser_engine(engine)
    browser_type = getattr(playwright, selected)
    browser = browser_type.launch(**browser_options(headless=headless, engine=selected, **overrides))
    try:
        yield browser
    finally:
        try:
            browser.close()
        except Exception as exc:
            # Playwright 1.49 `crPage.js:497` can reject teardown with TargetClosedError on
            # Edge 158 when an auxiliary target closes during `browser.close()`, or terminate
            # the Node.js driver with an uncaught TargetClosedError (closing the pipe with
            # plain `Exception: Browser.close: Connection closed while reading from the driver`).
            # Suppress only those teardown errors so suite failures inside `yield` propagate.
            if not _is_teardown_close_error(exc):
                raise


def output_dir(suite, *parts, create=True):
    """Resolve an artifact directory under `PICPONY_ARTIFACT_DIR` or `<repo>/.workbuddy/<suite>`."""
    env_root = os.environ.get('PICPONY_ARTIFACT_DIR')
    base = pathlib.Path(env_root) if env_root else REPO_ROOT / '.workbuddy'
    target = base.joinpath(suite, *parts)
    if create:
        target.mkdir(parents=True, exist_ok=True)
    return target


def _assert_local_origin(raw, label):
    parsed = urllib.parse.urlparse(raw)
    if parsed.scheme not in ('http', 'https') or parsed.hostname not in ('127.0.0.1', 'localhost', '::1'):
        raise SystemExit(f'{label} must be a local loopback origin, got: {raw}')


def parse_runner_args(argv=None):
    """Parse `<base> <fixtures> [extra...]` passed by `tests/browser/run.mjs`."""
    args = list(sys.argv[1:] if argv is None else argv)
    if len(args) < 2:
        raise SystemExit(
            'Expected <base-url> <fixtures-url> arguments. Run via `node tests/browser/run.mjs --<suite>`.'
        )
    base, fixtures = args[0].rstrip('/'), args[1].rstrip('/')
    _assert_local_origin(base, 'BASE')
    _assert_local_origin(fixtures, 'FIXTURES')
    return RunnerArgs(base=base, fixtures=fixtures, rest=args[2:])
