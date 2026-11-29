"""Shared Python browser test runtime: browser launch, repo paths, artifacts, and CLI args."""
import contextlib
import os
import pathlib
import sys
import urllib.parse
from typing import NamedTuple

REPO_ROOT = pathlib.Path(__file__).resolve().parents[3]


class RunnerArgs(NamedTuple):
    base: str
    fixtures: str
    rest: list[str]


def browser_options(**overrides):
    """Build Playwright `chromium.launch(...)` keyword arguments from environment settings.

    Precedence:
      1. `PICPONY_BROWSER` — absolute path to a browser executable.
      2. `HERO_BROWSER_CHANNEL` — Playwright channel name (`msedge` default, `chromium` for bundled).
    """
    executable = os.environ.get('PICPONY_BROWSER')
    if executable:
        options = {'executable_path': executable}
    else:
        channel = os.environ.get('HERO_BROWSER_CHANNEL', 'msedge')
        options = {} if channel == 'chromium' else {'channel': channel}
    options.update(overrides)
    return options


@contextlib.contextmanager
def launch_browser(playwright, *, headless=True, **overrides):
    """Launch a Chromium-family browser via `browser_options()` and always close it on exit."""
    browser = playwright.chromium.launch(**browser_options(headless=headless, **overrides))
    try:
        yield browser
    finally:
        browser.close()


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
