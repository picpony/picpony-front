// Blink 109 invalidates var(--empty,) when --empty is registered without an initial value,
// and WebKit 16.4–18.x discards uninitialized @property rules entirely (WebKit Bug #276223)
// while bypassing Tailwind's own Safari < 16.4 fallback (not (margin-trim: inline)).
// Keep Tailwind's registrations on newer engines; reset the unregistered properties in
// Tailwind's lowest layer for both Blink 109 and WebKit so inheritance still matches
// inherits:false.
module.exports = () => ({
  postcssPlugin: 'picpony-chrome109',
  OnceExit(root, { postcss }) {
    const properties = [];
    root.walkAtRules('property', (rule) => {
      if (rule.params.startsWith('--tw-') && !rule.nodes.some((node) => node.prop === 'initial-value')) {
        properties.push(rule);
      }
    });
    if (!properties.length) return;

    const condition = '(color: color-mix(in srgb, currentColor, transparent))';
    const modern = postcss.atRule({ name: 'supports', params: condition });
    const legacy = postcss.atRule({ name: 'supports', params: `not ${condition}` });
    const safari = postcss.atRule({ name: 'supports', params: '(-webkit-hyphens: none)' });
    const defaults = postcss.rule({ selector: '*, ::before, ::after, ::backdrop' });
    for (const property of properties) {
      defaults.append({ prop: property.params, value: 'initial' });
      modern.append(property.clone());
      property.remove();
    }
    legacy.append(defaults);
    safari.append(defaults.clone());
    root.prepend(postcss.atRule({ name: 'layer', params: 'properties' }));
    root.append(modern, postcss.atRule({ name: 'layer', params: 'properties' }).append(legacy, safari));
  },
});
module.exports.postcss = true;
