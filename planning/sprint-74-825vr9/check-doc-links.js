#!/usr/bin/env node
/**
 * Sprint 74 (BL-017; copied unchanged from Sprint 73 apart from this header): verify that relative Markdown links in the given files resolve, including
 * #anchors (GitHub heading slugs). External (http/https/mailto) links are not checked.
 *
 * Usage: node planning/sprint-74-825vr9/check-doc-links.js [--allow <file>=<target>]... <file.md>...
 * --allow marks a link that was already broken before this sprint (or a forward link to a file added in the same commit) (reported as a warning, not a failure).
 * Exit code 1 when any non-allowed link is broken.
 */
'use strict';
const fs = require('fs');
const path = require('path');

/** GitHub-style heading slug: lowercase, drop punctuation except - and _, spaces to hyphens. */
function slug(heading) {
  return heading
    .trim()
    .toLowerCase()
    .replace(/`/g, '')
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-');
}

function anchorsOf(file) {
  const text = fs.readFileSync(file, 'utf8');
  const anchors = new Set();
  const counts = new Map();
  let inFence = false;
  for (const line of text.split('\n')) {
    if (/^\s*```/.test(line)) { inFence = !inFence; continue; }
    if (inFence) continue;
    const m = /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
    if (!m) continue;
    const base = slug(m[1]);
    const n = counts.get(base) ?? 0;
    anchors.add(n === 0 ? base : `${base}-${n}`);
    counts.set(base, n + 1);
  }
  return anchors;
}

const args = process.argv.slice(2);
const allowed = new Set();
const files = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--allow') allowed.add(args[++i]);
  else files.push(args[i]);
}

let broken = 0;
let known = 0;
let checked = 0;
const report = (file, target, why) => {
  if (allowed.has(`${file}=${target}`)) {
    console.warn(`KNOWN  ${file}: ${target} (${why}; allowed: broken before this sprint or a forward link)`);
    known++;
  } else {
    console.error(`BROKEN ${file}: ${target} (${why})`);
    broken++;
  }
};
for (const file of files) {
  const text = fs.readFileSync(file, 'utf8').replace(/```[\s\S]*?```/g, '');
  const re = /\[[^\]]*\]\(([^)\s]+)\)/g;
  let m;
  while ((m = re.exec(text))) {
    const target = m[1];
    if (/^(https?:|mailto:)/.test(target)) continue;
    checked++;
    const [rel, anchor] = target.split('#');
    const resolved = rel ? path.resolve(path.dirname(file), rel) : path.resolve(file);
    if (!fs.existsSync(resolved)) {
      report(file, target, `missing file ${path.relative(process.cwd(), resolved)}`);
      continue;
    }
    if (anchor && resolved.endsWith('.md') && !anchorsOf(resolved).has(anchor)) {
      report(file, target, `no heading for #${anchor}`);
    }
  }
}
console.log(`doc links: ${checked} checked, ${broken} broken, ${known} known pre-existing`);
process.exit(broken > 0 ? 1 : 0);
