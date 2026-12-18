'use strict';
// The <script src> elements a browser runs from an HTML page, in document
// order, for tests that read a page's scripts: HTML comments are removed
// first, since a commented-out tag runs nothing, and each element's
// execution attributes are read, since `type`, `nomodule`, `defer` and
// `async` decide whether and when it runs.
function activeScripts(html) {
  const live = html.replace(/<!--[\s\S]*?-->/g, '');
  return [...live.matchAll(/<script\b([^>]*)>/g)].flatMap((match) => {
    const attrs = match[1];
    const src = /\bsrc="([^"]+)"/.exec(attrs);
    if (src === null) return [];
    const type = /\btype="([^"]*)"/.exec(attrs);
    return [{
      src: src[1],
      path: src[1].split('?')[0],
      attrs: attrs.trim(),
      defer: /\bdefer\b/.test(attrs),
      async: /\basync\b/.test(attrs),
      nomodule: /\bnomodule\b/.test(attrs),
      type: type === null ? null : type[1],
    }];
  });
}

// Whether a classic script runs: no type, or the JavaScript one.
function runsAsClassicScript(script) {
  return !script.nomodule && (script.type === null || script.type === 'text/javascript');
}

module.exports = { activeScripts, runsAsClassicScript };
