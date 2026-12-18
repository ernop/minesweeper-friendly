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
  `<textarea><script src="${src('textarea')}"></script></textarea>`,
  `<title><script src="${src('title')}"></script></title>`,
  `<style><script src="${src('style')}"></script></style>`,
  `<script>var s = '<script src="${src('inline-text')}">';</script>`,
  `<script src="${src('self-closed')}"/><script src="${src('swallowed')}"></script>`,
  // A script still open at the end of the page never runs, nor what follows it.
  `<script src="${src('open-at-end')}"><script src="${src('after-open-at-end')}">`,
];

module.exports = {
  html: parts.join('\n'),
  nameOf,
  running: [
    'none', 'defer', 'defer-in-src', 'empty', 'empty-single', 'bare', 'padded-upper', 'js15',
    'data-type', 'language-empty', 'language-js', 'type-over-language', 'unquoted-equals',
    'quoted-gt', 'after-attribute-comment', 'after-abrupt-comment', 'self-closed',
  ],
};
