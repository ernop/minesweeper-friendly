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
// in a script attribute, script/raw-text/template/plaintext/CDATA inside
// foreign `<svg>`/`<math>` content, or a foreign end tag that is not the
// innermost open one) throw instead of being guessed at. Everything after
// `<plaintext>` is text.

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
const FOREIGN_UNMODELED = new Set(['script', 'template', 'plaintext', ...TEXT_CONTENT]);

// HTML lower-cases tag and attribute names in ASCII only.
const asciiLower = (text) => text.replace(/[A-Z]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 32));
const isSpace = (ch) => ch === ' ' || ch === '\t' || ch === '\n' || ch === '\f' || ch === '\r';

// A tag's attributes from just after its name to its closing `>`, by the HTML
// tokenizer's attribute states: a name runs to whitespace, "/", ">" or "="
// and may hold quotes or "<" (a leading "=" is part of it); a quote opens a
// value only after "="; an unquoted value runs to whitespace or ">". Names
// are lower-cased and the first of duplicates wins. Returns the index of the
// `>`, or -1 when the page ends inside the tag (the tag is then dropped), and
// whether a value holds "&" (a character reference this reader does not
// decode) and whether the tag is self-closing.
function scanTag(html, from) {
  const attrs = new Map();
  let charRef = false;
  let i = from;
  let state = 'beforeName';
  let name = '';
  let value = '';
  const finish = () => {
    if (!attrs.has(name)) attrs.set(name, value);
    if (value.includes('&')) charRef = true;
    name = '';
    value = '';
  };
  while (i < html.length) {
    const ch = html[i];
    if (state === 'beforeName') {
      if (isSpace(ch)) i++;
      else if (ch === '/') { state = 'selfClosing'; i++; }
      else if (ch === '>') return { end: i, attrs, charRef, selfClosing: false };
      else { name = asciiLower(ch); state = 'name'; i++; }
    } else if (state === 'name') {
      if (isSpace(ch) || ch === '/' || ch === '>') state = 'afterName';
      else if (ch === '=') { state = 'beforeValue'; i++; }
      else { name += asciiLower(ch); i++; }
    } else if (state === 'afterName') {
      if (isSpace(ch)) i++;
      else if (ch === '=') { state = 'beforeValue'; i++; }
      else { finish(); state = 'beforeName'; }
    } else if (state === 'beforeValue') {
      if (isSpace(ch)) i++;
      else if (ch === '"' || ch === "'") {
        const close = html.indexOf(ch, i + 1);
        if (close === -1) return { end: -1 };
        value = html.slice(i + 1, close);
        finish();
        i = close + 1;
        state = 'afterQuoted';
      } else if (ch === '>') { finish(); state = 'beforeName'; }
      else state = 'unquoted';
    } else if (state === 'unquoted') {
      if (isSpace(ch) || ch === '>') { finish(); state = 'beforeName'; }
      else { value += ch; i++; }
    } else if (state === 'afterQuoted') {
      if (isSpace(ch) || ch === '>') state = 'beforeName';
      else if (ch === '/') { state = 'selfClosing'; i++; }
      else state = 'beforeName';
    } else if (state === 'selfClosing') {
      if (ch === '>') return { end: i, attrs, charRef, selfClosing: true };
      state = 'beforeName';
    }
  }
  return { end: -1 };
}

// Where the element whose content starts at `from` ends: just past its end
// tag, or the end of the page when none follows (`closed` false).
function endOfContent(html, from, name) {
  const close = new RegExp('</' + name + '(?=[\\t\\n\\f\\r />])', 'gi');
  close.lastIndex = from;
  const match = close.exec(html);
  if (match === null) return { contentEnd: html.length, next: html.length, closed: false };
  const gt = scanTag(html, close.lastIndex).end;
  return gt === -1 ? { contentEnd: html.length, next: html.length, closed: false }
    : { contentEnd: match.index, next: gt + 1, closed: true };
}

function activeScripts(html) {
  const scripts = [];
  let templateDepth = 0;
  // Open <svg> and <math> elements, innermost last.
  const foreign = [];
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
      if (foreign.length > 0 && html.slice(lt, lt + 9).toUpperCase() === '<![CDATA[') {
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
    while (nameEnd < len && !isSpace(html[nameEnd]) && html[nameEnd] !== '/' && html[nameEnd] !== '>') nameEnd++;
    const tag = scanTag(html, nameEnd);
    if (tag.end === -1) break;
    const gt = tag.end;
    const name = asciiLower(html.slice(nameStart, nameEnd));
    const rawAttrs = html.slice(nameEnd, gt);
    i = gt + 1;

    if (isClose) {
      if (FOREIGN_ELEMENTS.has(name) && foreign.length > 0) {
        // The parser closes foreign content only by its own innermost name.
        if (foreign[foreign.length - 1] !== name) {
          throw new Error('</' + name + '> inside <' + foreign[foreign.length - 1] + '>, which this reader does not model');
        }
        foreign.pop();
      } else if (name === 'template' && foreign.length === 0 && templateDepth > 0) templateDepth--;
      continue;
    }

    if (foreign.length > 0) {
      if (FOREIGN_UNMODELED.has(name)) {
        throw new Error('foreign content holds <' + name + '>, which this reader does not model');
      }
      if (FOREIGN_ELEMENTS.has(name) && !tag.selfClosing) foreign.push(name);
      continue;
    }
    if (FOREIGN_ELEMENTS.has(name)) {
      if (!tag.selfClosing) foreign.push(name);
      continue;
    }
    // Everything after <plaintext> is text.
    if (name === 'plaintext') break;

    if (name === 'script') {
      const { contentEnd, next, closed } = endOfContent(html, i, 'script');
      if (html.slice(i, contentEnd).includes('<!--')) {
        throw new Error('a script holds "<!--", which this reader does not model: ' + html.slice(lt, gt + 1));
      }
      i = next;
      // The parser marks a script still open at the end of the page as
      // already started, so it never runs.
      if (!closed || templateDepth > 0) continue;
      if (tag.charRef) {
        throw new Error('a script attribute holds "&", which this reader does not model: ' + rawAttrs.trim());
      }
      const attrs = tag.attrs;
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
