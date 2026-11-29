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
                r"""({outputs, inputs, article, browserSanitizerCode}) => {
                  const mod = {exports: {}};
                  new Function('exports', 'module', browserSanitizerCode)(mod.exports, mod);
                  const browserSanitize = mod.exports.sanitizeHtml;
                  const browserOutputs = inputs.map(input => ({input, html: browserSanitize(input)}));
                  const checkList = (list, label) => {
                    const root = document.createElement('div');
                    document.body.append(root);
                    for (const {input, html} of list) {
                      root.innerHTML = html;
                      if (root.querySelector('script,style,svg,math,iframe,object,embed,form,input,template,noscript')) {
                        throw new Error(label + ' Active element survived: ' + input);
                      }
                      for (const el of root.querySelectorAll('*')) {
                        for (const attr of el.attributes) {
                          if (/^on/i.test(attr.name) || ['style', 'srcdoc'].includes(attr.name)) {
                            throw new Error(label + ' Active attribute survived: ' + input);
                          }
                          if (attr.name === 'href') {
                            if (/^(\/\/|\\|\/\\)/.test(attr.value)) {
                              throw new Error(label + ' Protocol-relative href survived: ' + input);
                            }
                            const parsed = new URL(attr.value, 'https://picpony.test/');
                            if (!['https:', 'http:', 'mailto:'].includes(parsed.protocol) || parsed.hostname === 'evil.test') {
                              throw new Error(label + ' Active href protocol survived: ' + input);
                            }
                            if (el.tagName === 'A' && el.getAttribute('rel') !== 'noopener noreferrer') {
                              throw new Error(label + ' Missing rel on link: ' + input);
                            }
                          }
                          if (attr.name === 'src') {
                            if (/^(\/\/|\\|\/\\)/.test(attr.value)) {
                              throw new Error(label + ' Protocol-relative src survived: ' + input);
                            }
                            const parsed = new URL(attr.value, 'https://picpony.test/');
                            if (!['https:', 'http:'].includes(parsed.protocol) || parsed.hostname === 'evil.test') {
                              throw new Error(label + ' Active src protocol survived: ' + input);
                            }
                          }
                          if (['id', 'name'].includes(attr.name)) {
                            throw new Error(label + ' Clobbering name survived: ' + input);
                          }
                        }
                      }
                      if (/secret-(?:title|textarea|xmp)/.test(root.textContent || '')) {
                        throw new Error(label + ' Stripped tag text survived: ' + input);
                      }
                    }
                    root.remove();
                  };
                  checkList(outputs, 'node');
                  checkList(browserOutputs, 'browser');
                  const cleanArticle = browserSanitize(article);
                  if (
                    !/<h2>公告<\/h2>/.test(cleanArticle) ||
                    !/<strong>重点<\/strong>/.test(cleanArticle) ||
                    !/<table>/.test(cleanArticle) ||
                    !/rel="noopener noreferrer"/.test(cleanArticle) ||
                    !/href="mailto:hi@picpony\.top\?subject=Hello World"/.test(cleanArticle) ||
                    !/colspan="2"/.test(cleanArticle) ||
                    /\+2/.test(cleanArticle)
                  ) {
                    throw new Error('Browser sanitizer dropped valid article markup: ' + cleanArticle);
                  }
                  if (browserSanitize('<script>bad()</script><p>visible</p>') !== '<p>visible</p>') {
                    throw new Error('Browser sanitizer kept script text');
                  }
                  if (browserSanitize(cleanArticle) !== cleanArticle) {
                    throw new Error('Browser sanitizer is not idempotent');
                  }
                  return {
                    executed: globalThis.__reviewExecuted === 1,
                    cases: outputs.length,
                    browserCases: browserOutputs.length,
                  };
                }""",
                payload,
            )
            assert not result['executed'], result
            print(json.dumps({'ok': True, **result}))


if __name__ == '__main__':
    run()
