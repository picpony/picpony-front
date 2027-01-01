"""Playwright DOM verification for `tests/browser/sanitizeHtml.mjs`."""
import json
import sys

from playwright.sync_api import sync_playwright

from runtime import launch_browser


def run():
    payload = json.load(sys.stdin)
    with sync_playwright() as playwright:
        with launch_browser(playwright) as browser:
            page = browser.new_page()
            page.route('**/*', lambda route: route.abort())
            result = page.evaluate(
                r"""({outputs}) => {
                  const root = document.createElement('div');
                  document.body.append(root);
                  for (const {input, html} of outputs) {
                    root.innerHTML = html;
                    if (root.querySelector('script,style,svg,math,iframe,object,embed,form,input,template,noscript')) {
                      throw new Error('Active element survived: ' + input);
                    }
                    for (const el of root.querySelectorAll('*')) {
                      for (const attr of el.attributes) {
                        if (/^on/i.test(attr.name) || ['style', 'srcdoc'].includes(attr.name)) {
                          throw new Error('Active attribute survived: ' + input);
                        }
                        if (attr.name === 'href') {
                          if (/^(\/\/|\\|\/\\)/.test(attr.value)) {
                            throw new Error('Protocol-relative href survived: ' + input);
                          }
                          const parsed = new URL(attr.value, 'https://picpony.test/');
                          if (!['https:', 'http:', 'mailto:'].includes(parsed.protocol) || parsed.hostname === 'evil.test') {
                            throw new Error('Active href protocol survived: ' + input);
                          }
                          if (el.tagName === 'A' && el.getAttribute('rel') !== 'noopener noreferrer') {
                            throw new Error('Missing rel on link: ' + input);
                          }
                        }
                        if (attr.name === 'src') {
                          if (/^(\/\/|\\|\/\\)/.test(attr.value)) {
                            throw new Error('Protocol-relative src survived: ' + input);
                          }
                          const parsed = new URL(attr.value, 'https://picpony.test/');
                          if (!['https:', 'http:'].includes(parsed.protocol) || parsed.hostname === 'evil.test') {
                            throw new Error('Active src protocol survived: ' + input);
                          }
                        }
                        if (['id', 'name'].includes(attr.name)) {
                          throw new Error('Clobbering name survived: ' + input);
                        }
                      }
                    }
                  }
                  if (!root.querySelector('h2') || !root.querySelector('strong') || !root.querySelector('table')) {
                    throw new Error('Expected the last fixture to render Markdown headings, emphasis and tables');
                  }
                  root.remove();
                  return {executed: globalThis.__reviewExecuted === 1, cases: outputs.length};
                }""",
                payload,
            )
            assert not result['executed'], result
            print(json.dumps({'ok': True, **result}))


if __name__ == '__main__':
    run()
