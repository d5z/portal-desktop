const css = require('css-tree');

// A quoted SVG data URL can itself contain paint references such as url(#gradient).
exports.cssResourceUrls = function cssResourceUrls(code) {
  const refs = [];
  css.walk(css.parse(code, { parseCustomProperty: true }), {
    visit: 'Url',
    enter(node) { refs.push(node.value); },
  });
  return refs;
};
