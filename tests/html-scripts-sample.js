'use strict';
// One page of script forms with which of them a browser runs, shared by
// tests/html-scripts-test.js (the reader agrees with `running`) and
// tests/html-scripts-browser-check.js (Chromium and Firefox agree with it).
// Each script's src is a data: URL that records its name in window.ran.

const src = (name) => 'data:text/javascript,ran.push(%22' + name + '%22)';
const nameOf = (script) => /%22([^%]+)%22/.exec(script.src)[1];

const parts = [
  '<!doctype html><html><head><script>window.ran = []</script>',
  `<script src="${src('none')}"></script>`,
  `<script defer src="${src('defer')}"></script>`,
  `<script src="${src('defer-in-src')}"></script>`,
  `<script type="" src="${src('empty')}"></script>`,
  `<script type='' src='${src('empty-single')}'></script>`,
  `<script type src="${src('bare')}"></script>`,
  `<script type="  " src="${src('whitespace')}"></script>`,
  `<script type=" TEXT/JAVASCRIPT " src="${src('padded-upper')}"></script>`,
  `<script type="text/javascript1.5" src="${src('js15')}"></script>`,
  `<script type="text/javascript; charset=utf-8" src="${src('charset')}"></script>`,
  `<script type="text/plain" src="${src('plain')}"></script>`,
  `<script type='text/plain' src='${src('plain-single')}'></script>`,
  `<script type=text/plain src=${src('plain-unquoted')}></script>`,
  `<script type="text/plain" type="text/javascript" src="${src('duplicate')}"></script>`,
  `<script data-type="text/plain" src="${src('data-type')}"></script>`,
  `<script language="" src="${src('language-empty')}"></script>`,
  `<script language="javascript" src="${src('language-js')}"></script>`,
  `<script language="vbscript" src="${src('language-vb')}"></script>`,
  `<script type="" language="vbscript" src="${src('type-over-language')}"></script>`,
  `<script nomodule src="${src('nomodule')}"></script>`,
  // An unquoted value runs to whitespace or ">", "=" included.
  `<script src=data:text/javascript,var%20a=ran.push(%22unquoted-equals%22)></script>`,
  `<script data-x="a>b" src="${src('quoted-gt')}"></script>`,
  '</head><body>',
  // "<!--" inside another tag's attribute value starts no comment.
  `<div title="<!--"></div><script src="${src('after-attribute-comment')}"></script>`,
  `<!-- <script src="${src('commented')}"></script> -->`,
  `<!--><script src="${src('after-abrupt-comment')}"></script>`,
  `<noscript><script src="${src('noscript')}"></script></noscript>`,
  `<template><script src="${src('template')}"></script></template>`,
  `<template><!-- </template> --><script src="${src('template-comment')}"></script></template>`,
  `<template><div title="</template>"></div><script src="${src('template-attr')}"></script></template>`,
  `<template><style></template></style><script src="${src('template-style')}"></script></template>`,
  `<template><noscript></template></noscript><script src="${src('template-noscript')}"></script></template>`,
  `<template><script>"</template>"</script><script src="${src('template-script')}"></script></template>`,
  `<template><template></template><script src="${src('template-nested')}"></script></template>`,
  `<textarea><script src="${src('textarea')}"></script></textarea>`,
  `<title><script src="${src('title')}"></script></title>`,
  `<style><script src="${src('style')}"></script></style>`,
  // A quote opens a value only after "=", and a quoted ">" in an end tag does
  // not end it.
  `<div a"b="c" d='>'><script src="${src('quote-in-name')}"></script>`,
  `<script x"type="text/plain" src="${src('quote-before-type')}"></script>`,
  `<script ="x" src="${src('equals-first')}"></script>`,
  `<script src="${src('end-tag-attributes')}"></script x=">">`,
  // Outside foreign content "<![CDATA[" and "<!x" are bogus comments ending
  // at the first ">".
  `<![CDATA[ <script src="${src('html-cdata')}"></script> ]]>`,
  `<!x <script src="${src('bogus-comment')}"></script> >`,
  `<svg><rect/></svg><math><mi>x</mi></math><script src="${src('after-foreign')}"></script>`,
  `<TEXTAREA><script src="${src('textarea-upper')}"></script></TEXTAREA >`,
  `<script>var s = '<script src="${src('inline-text')}">';</script>`,
  `<script src="${src('self-closed')}"/><script src="${src('swallowed')}"></script>`,
  // A script still open at the end of the page never runs, nor what follows it.
  `<script src="${src('open-at-end')}"><script src="${src('after-open-at-end')}">`,
];

// Forms browsers execute (verified in html-scripts-browser-check.js) that the
// reader explicitly rejects instead of guessing at.
const unmodeled = [
  {
    why: 'a numeric character reference in script type',
    html: `<!doctype html><script>window.ran = []</script><script type="text&#47;javascript" src="${src('dec-charref')}"></script>`,
    running: ['dec-charref'],
  },
  {
    why: 'a hex character reference in script type',
    html: `<!doctype html><script>window.ran = []</script><script type="text&#x2f;javascript" src="${src('hex-charref')}"></script>`,
    running: ['hex-charref'],
  },
  {
    why: 'a named character reference in script type',
    html: `<!doctype html><script>window.ran = []</script><script type="text&sol;javascript" src="${src('named-charref')}"></script>`,
    running: ['named-charref'],
  },
  {
    why: 'a script holding "<!--"',
    html: `<!doctype html><script>window.ran = []</script><script>var s = "<!-- <script></script><script src='${src('inside-script-comment')}'></script> -->";</script><script src="${src('after-script-comment')}"></script>`,
    running: ['after-script-comment'],
  },
  {
    why: 'a foreign end tag that is not the innermost open one',
    html: `<!doctype html><script>window.ran = []</script><svg></math><script src="${src('svg-mismatched')}"></script></svg>`,
    running: [],
  },
  {
    why: 'a script inside foreign SVG title',
    html: `<!doctype html><script>window.ran = []</script><svg><title><script src="${src('svg-title')}"></script></title></svg>`,
    running: ['svg-title'],
  },
];

// Forms the reader models that need a page of their own.
const separatePages = [
  {
    why: 'everything after <plaintext> is text',
    html: `<!doctype html><script>window.ran = []</script><script src="${src('before-plaintext')}"></script><plaintext><script src="${src('after-plaintext')}"></script>`,
    running: ['before-plaintext'],
  },
];

module.exports = {
  html: parts.join('\n'),
  separatePages,
  nameOf,
  running: [
    'none', 'defer', 'defer-in-src', 'empty', 'empty-single', 'bare', 'padded-upper', 'js15',
    'data-type', 'language-empty', 'language-js', 'type-over-language', 'unquoted-equals',
    'quoted-gt', 'after-attribute-comment', 'after-abrupt-comment', 'quote-in-name', 'quote-before-type',
    'equals-first', 'end-tag-attributes',
    'after-foreign', 'self-closed',
  ],
  unmodeled,
};
