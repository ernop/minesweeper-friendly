'use strict';
// The <script src> elements a browser runs from an HTML page, in document
// order, for tests that read a page's scripts. One pass in document order
// follows the HTML tokenizer where it decides what is a script: a comment
// runs nothing; text inside a script runs to its first `</script`, so tags
// there are text, and a script left open swallows the rest of the page and
// never runs;
// tags inside raw-text and RCDATA elements (`noscript` with scripting on,
// `style`, `textarea`, `title`, ...) and inside `template` never run; and
// attributes follow HTML quoting rules, first duplicate winning. Each
// element's `type`, `language`, `nomodule`, `defer` and `async` decide
// whether and when it runs (runsAsClassicScript). A form the tokenizer
// treats in ways this reader does not model (`<!--` inside a script, a
// nested template) throws instead of being guessed at.

// JavaScript MIME type essence matches per the WHATWG MIME Sniffing Standard.
const JS_MIME_TYPES = new Set([
  'application/ecmascript',
  'application/javascript',
  'application/x-ecmascript',
  'application/x-javascript',
  'text/ecmascript',
  'text/javascript',
  'text/javascript1.0',
  'text/javascript1.1',
  'text/javascript1.2',
  'text/javascript1.3',
  'text/javascript1.4',
  'text/javascript1.5',
  'text/jscript',
  'text/livescript',
  'text/x-ecmascript',
  'text/x-javascript',
]);

// Elements whose content the tokenizer reads as text up to their own end tag
// (noscript with scripting enabled, as in every browser the app runs in).
const TEXT_CONTENT = new Set(['style', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript', 'title', 'textarea']);

function parseAttributes(raw) {
  const attrs = new Map();
  // An unquoted value ends only at whitespace or `>` (the `>` already ended the tag).
  const pattern = /([^\s"'=<>`/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  for (const match of raw.matchAll(pattern)) {
    const name = match[1].toLowerCase();
    // HTML ignores duplicate attributes after the first.
    if (attrs.has(name)) continue;
    const value = match[2] ?? match[3] ?? match[4] ?? '';
    attrs.set(name, value);
  }
  return attrs;
}

// Where the element whose content starts at `from` ends: just past its end
// tag, or the end of the page when none follows (`closed` false).
function endOfContent(html, from, name) {
  const close = new RegExp('</' + name + '(?=[\\s/>])[^>]*>', 'gi');
  close.lastIndex = from;
  const match = close.exec(html);
  return match === null ? { contentEnd: html.length, next: html.length, closed: false }
    : { contentEnd: match.index, next: close.lastIndex, closed: true };
}

function activeScripts(html) {
  const token = /<!--(?:>|->|[\s\S]*?(?:--!?>|$))|<([a-zA-Z][^\s/>]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/g;
  const scripts = [];
  let match;
  while ((match = token.exec(html)) !== null) {
    if (match[1] === undefined) continue;
    const name = match[1].toLowerCase();
    if (name === 'script') {
      const { contentEnd, next, closed } = endOfContent(html, token.lastIndex, 'script');
      if (html.slice(token.lastIndex, contentEnd).includes('<!--')) {
        throw new Error('a script holds "<!--", which this reader does not model: ' + match[0]);
      }
      token.lastIndex = next;
      // The parser marks a script still open at the end of the page as
      // already started, so it never runs.
      if (!closed) continue;
      const rawAttrs = match[2];
      const attrs = parseAttributes(rawAttrs);
      const src = attrs.get('src');
      if (!src) continue;
      scripts.push({
        index: match.index,
        src,
        path: src.split('?')[0],
        attrs: rawAttrs.trim(),
        defer: attrs.has('defer'),
        async: attrs.has('async'),
        nomodule: attrs.has('nomodule'),
        type: attrs.has('type') ? attrs.get('type') : null,
        language: attrs.has('language') ? attrs.get('language') : null,
      });
    } else if (TEXT_CONTENT.has(name)) {
      token.lastIndex = endOfContent(html, token.lastIndex, name).next;
    } else if (name === 'template') {
      const { contentEnd, next } = endOfContent(html, token.lastIndex, 'template');
      if (/<template(?=[\s/>])/i.test(html.slice(token.lastIndex, contentEnd))) {
        throw new Error('a template holds a template, which this reader does not model');
      }
      token.lastIndex = next;
    }
  }
  return scripts;
}

const ASCII_WHITESPACE = /^[\t\n\f\r ]+|[\t\n\f\r ]+$/g;

// Whether a script runs as a classic script, by the HTML standard's script
// block type string: an empty `type`, or no `type` with an empty or missing
// `language`, is JavaScript; otherwise `type` stripped of ASCII whitespace,
// or "text/" + `language`, must match a JavaScript MIME type essence
// (case-insensitively; a parameter such as `; charset=utf-8` does not match),
// and `nomodule` keeps it from running.
function runsAsClassicScript(script) {
  if (script.nomodule) return false;
  let typeString;
  if (script.type !== null) {
    if (script.type === '') return true;
    typeString = script.type.replace(ASCII_WHITESPACE, '');
  } else {
    if (script.language === null || script.language === '') return true;
    typeString = 'text/' + script.language;
  }
  return JS_MIME_TYPES.has(typeString.toLowerCase());
}

module.exports = { activeScripts, runsAsClassicScript };
