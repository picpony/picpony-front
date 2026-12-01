"""Playwright DOM & WangEditor roundtrip verification for `tests/browser/security.mjs`."""
import json
import sys

from playwright.sync_api import sync_playwright

from runtime import launch_browser


def run():
    data = json.load(sys.stdin)
    with sync_playwright() as playwright:
        with launch_browser(playwright) as browser:
            page = browser.new_page()
            page.route('**/*', lambda route: route.abort())
            result = page.evaluate(
                """(data) => {
                  const allowed = new Set('P BR STRONG EM U S SPAN DIV H1 H2 H3 H4 H5 H6 A IMG PRE CODE BLOCKQUOTE CITE UL OL LI TABLE TBODY TR TD TH BUTTON'.split(' '));
                  for (const {input, html, editorHtml} of data.outputs) {
                    for (const rendered of [html, editorHtml]) {
                      const template = document.createElement('template');
                      template.innerHTML = rendered;
                      for (const el of template.content.querySelectorAll('*')) {
                        if (!allowed.has(el.tagName)) throw new Error('Unexpected element: ' + input);
                        for (const attr of el.attributes) {
                          if (!['src', 'href', 'alt', 'loading', 'decoding', 'style', 'class', 'target', 'rel', 'data-loading', 'data-ink', 'data-highlight', 'data-rt-zoom', 'type', 'aria-label'].includes(attr.name)) {
                            throw new Error('Injected attribute ' + attr.name + ': ' + input);
                          }
                          if (attr.name === 'href' || attr.name === 'src') {
                            const protocol = new URL(attr.value, 'https://picpony.test/').protocol;
                            if (!['https:', 'http:'].includes(protocol)) throw new Error('Unsafe URL: ' + input);
                          }
                        }
                        for (const property of el.style) {
                          if (!['color', 'background-color', 'text-align', '--rt-ink', '--rt-highlight', '--rt-highlight-fallback'].includes(property)) {
                            throw new Error('Injected style: ' + input);
                          }
                        }
                      }
                    }
                  }
                  const convert = (0, eval)('(' + data.converter + ')');
                  return {
                    samples: data.samples.map((input) => ({input: input.input, roundtrip: convert(input.html)})),
                    conversions: data.conversions.map(([html, expected]) => ({html, expected, actual: convert(html)})),
                  };
                }""",
                data,
            )
            page.set_content('<div id="editor"></div>')
            page.add_script_tag(path=data['editorPath'])
            editor = page.evaluate(
                """async (data) => {
                  const convert = (0, eval)('(' + data.converter + ')');
                  const cases = [];
                  for (const {input, html} of data.editorSources) {
                    const host = document.createElement('div');
                    document.body.append(host);
                    const ed = window.wangEditor.createEditor({selector: host, config: {autoFocus: false}, mode: 'simple'});
                    ed.setHtml(html);
                    await new Promise((resolve) => setTimeout(resolve, 20));
                    const normalizedHtml = ed.getHtml();
                    ed.destroy();
                    host.remove();
                    cases.push({input, normalizedHtml, bbcode: convert(normalizedHtml)});
                  }
                  return cases;
                }""",
                data,
            )
            print(json.dumps({'roundtrips': result['samples'], 'conversions': result['conversions'], 'editor': editor}))


if __name__ == '__main__':
    run()
