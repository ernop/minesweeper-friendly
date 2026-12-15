'use strict';
// Classic scripts on one page, and the scripts a worker imports, share one
// global scope. A second top-level function of the same name silently
// replaces the first everywhere, so a new helper can break an unrelated
// caller with no load error. This fails on any top-level name declared twice
// within one page's scripts or one worker's imports.
//
// Usage: node tests/global-names-test.js

const fs = require('fs');
const path = require('path');

const repo = path.join(__dirname, '..');
const DECLARATION = /^(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)|^(?:const|let|var|class)\s+([A-Za-z_$][\w$]*)/gm;

function declaredNames(file) {
  const source = fs.readFileSync(path.join(repo, file), 'utf8');
  return [...source.matchAll(DECLARATION)].map((m) => m[1] || m[2]);
}

function duplicates(files) {
  const seen = new Map();
  const found = [];
  for (const file of files) {
    for (const name of declaredNames(file)) {
      if (seen.has(name)) found.push(name + ' in ' + seen.get(name) + ' and ' + file);
      else seen.set(name, file);
    }
  }
  return found;
}

const scopes = [];
for (const page of fs.readdirSync(repo).filter((file) => file.endsWith('.html'))) {
  const html = fs.readFileSync(path.join(repo, page), 'utf8');
  const files = [...html.matchAll(/<script[^>]*\ssrc="([^"?]+)/g)].map((m) => m[1]);
  if (files.length > 0) scopes.push({ name: page, files });
}
for (const worker of fs.readdirSync(repo).filter((file) => file.endsWith('-worker.js'))) {
  const source = fs.readFileSync(path.join(repo, worker), 'utf8');
  const imports = [];
  for (const call of source.matchAll(/importScripts\(([^)]*)\)/g)) {
    for (const m of call[1].matchAll(/'([^'?]+)(?:\?[^']*)?'/g)) imports.push(m[1]);
  }
  scopes.push({ name: worker, files: [...imports, worker] });
}

let failures = 0;
for (const scope of scopes) {
  for (const file of scope.files) {
    if (!fs.existsSync(path.join(repo, file))) {
      console.log('FAIL  ' + scope.name + ' loads missing ' + file);
      failures++;
    }
  }
  if (failures > 0) continue;
  const found = duplicates(scope.files);
  for (const line of found) console.log('FAIL  ' + scope.name + ': ' + line);
  failures += found.length;
  console.log('  ' + scope.name + ': ' + scope.files.length + ' scripts');
}
if (scopes.length < 8) {
  console.log('FAIL  found only ' + scopes.length + ' pages and workers');
  failures++;
}
if (failures > 0) process.exit(1);
console.log('\nall tests passed');
