'use strict';
// The <script src> elements a browser runs from an HTML page, in document
// order, for tests that read a page's scripts. One pass in document order
// follows the HTML tokenizer where it decides what is a script: comments and
// bogus comments run nothing; text inside a script runs to its first `</script`,
// so tags there are text, and a script left open swallows the rest of the page
// and never runs; tags inside raw-text and RCDATA elements (`noscript` with
// scripting on, `style`, `textarea`, `title`, ...) and inside `template`
// (including nested templates and comments or tags inside templates) never run;
// and attributes follow HTML quoting rules, first duplicate winning. Each
// element's `type`, `language`, `nomodule`, `defer` and `async` decide whether
// and when it runs (runsAsClassicScript). Forms the tokenizer treats in ways
// this reader does not model (`<!--` inside a script, `&` character references
// in a script attribute, or script/raw-text/template/CDATA inside foreign
// `<svg>`/`<math>` content) throw instead of being guessed at.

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
const FOREIGN_ELEMENTS = new Set(['svg', 'math']);
const FOREIGN_UNMODELED = new Set(['script', 'template', ...TEXT_CONTENT]);

function parseAttributes(raw) {
  const attrs = new Map();
  // An unquoted value ends only at whitespace or `>` (the `>` already ended the tag).
  const pattern = /([^\s"'=<>`/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  for (const match of raw.matchAll(pattern)) {
    const name = match[1].toLowerCase();
    // HTML ignores duplicate attributes after the first.
    if (attrs.has(name)) continue;
    const value = match[2] ?? match[3] ?? match[4] ?? '';
    if (value.includes('&')) {
      throw new Error('a script attribute holds "&", which this reader does not model: ' + raw.trim());
    }
    attrs.set(name, value);
  }
  return attrs;
}

// Advances past a tag's attribute list to its closing `>`, following HTML
// quoting rules (quotes open a quoted value only immediately after `=`).
function findTagEnd(html, from) {
  let i = from;
  const len = html.length;
  let state = 'name';
  while (i < len) {
    const ch = html[i];
    if (ch === '>') return i;
    const space = ch === ' ' || ch === '\t' || ch === '\n' || ch === '\f' || ch === '\r';
    if (state === 'afterEq') {
      if (space) {
        i++;
        continue;
      }
      if (ch === '"' || ch === "'") {
        const close = html.indexOf(ch, i + 1);
        if (close === -1) return -1;
        i = close + 1;
        state = 'name';
        continue;
      }
      state = 'unquoted';
    } else if (state === 'unquoted') {
      if (space) state = 'name';
    } else if (ch === '=') {
      state = 'afterEq';
    }
    i++;
  }
  return -1;
}

// Where the element whose content starts at `from` ends: just past its end
// tag, or the end of the page when none follows (`closed` false).
function endOfContent(html, from, name) {
  const close = new RegExp('</' + name + '(?=[\\t\\n\\f\\r />])', 'gi');
  close.lastIndex = from;
  const match = close.exec(html);
  if (match === null) return { contentEnd: html.length, next: html.length, closed: false };
  const gt = findTagEnd(html, close.lastIndex);
  return gt === -1 ? { contentEnd: html.length, next: html.length, closed: false }
    : { contentEnd: match.index, next: gt + 1, closed: true };
}

function activeScripts(html) {
  const scripts = [];
  let templateDepth = 0;
  let foreignDepth = 0;
  let i = 0;
  const len = html.length;
  while (i < len) {
    const lt = html.indexOf('<', i);
    if (lt === -1) break;
    if (html.startsWith('<!--', lt)) {
      if (html.startsWith('<!-->', lt)) { i = lt + 5; continue; }
      if (html.startsWith('<!--->', lt)) { i = lt + 6; continue; }
      const end = /--!?>/g;
      end.lastIndex = lt + 4;
      const match = end.exec(html);
      i = match === null ? len : end.lastIndex;
      continue;
    }
    const nextCh = html[lt + 1];
    if (nextCh === '!' || nextCh === '?') {
      if (foreignDepth > 0 && html.slice(lt, lt + 9).toUpperCase() === '<![CDATA[') {
        throw new Error('foreign content holds CDATA, which this reader does not model');
      }
      const gt = html.indexOf('>', lt + 2);
      i = gt === -1 ? len : gt + 1;
      continue;
    }
    const isClose = nextCh === '/';
    const nameStart = isClose ? lt + 2 : lt + 1;
    const first = html[nameStart];
    if (first === undefined || !((first >= 'a' && first <= 'z') || (first >= 'A' && first <= 'Z'))) {
      if (isClose) {
        const gt = html.indexOf('>', nameStart);
        i = gt === -1 ? len : gt + 1;
      } else {
        i = lt + 1;
      }
      continue;
    }
    let nameEnd = nameStart + 1;
    while (nameEnd < len) {
      const ch = html[nameEnd];
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\f' || ch === '\r' || ch === '/' || ch === '>') break;
      nameEnd++;
    }
    const gt = findTagEnd(html, nameEnd);
    if (gt === -1) break;
    const name = html.slice(nameStart, nameEnd).toLowerCase();
    const rawAttrs = html.slice(nameEnd, gt);
    i = gt + 1;

    if (isClose) {
      if (name === 'template' && templateDepth > 0) templateDepth--;
      else if (FOREIGN_ELEMENTS.has(name) && foreignDepth > 0) foreignDepth--;
      continue;
    }

    if (FOREIGN_ELEMENTS.has(name)) {
      if (!/(?:^|[\t\n\f\r "'`])\/\s*$/.test(rawAttrs)) foreignDepth++;
      continue;
    }
    if (foreignDepth > 0) {
      if (FOREIGN_UNMODELED.has(name)) {
        throw new Error('foreign content holds <' + name + '>, which this reader does not model');
      }
      continue;
    }

    if (name === 'script') {
      const { contentEnd, next, closed } = endOfContent(html, i, 'script');
      if (html.slice(i, contentEnd).includes('<!--')) {
        throw new Error('a script holds "<!--", which this reader does not model: ' + html.slice(lt, gt + 1));
      }
      i = next;
      // The parser marks a script still open at the end of the page as
      // already started, so it never runs.
      if (!closed || templateDepth > 0) continue;
      const attrs = parseAttributes(rawAttrs);
      const src = attrs.get('src');
      if (!src) continue;
      scripts.push({
        index: lt,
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
      i = endOfContent(html, i, name).next;
    } else if (name === 'template') {
      templateDepth++;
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
