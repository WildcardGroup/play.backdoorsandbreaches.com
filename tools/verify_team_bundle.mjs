#!/usr/bin/env node
// Wildcard Group, 1 December 2026. Checks of the team bundle before and after a deploy. Prints counts only, never text.
//
//   node tools/verify_team_bundle.mjs --site <folder> [--library ../bnb-scenarios]
//        No clear text of a team scenario may be in any file of the folder that will be deployed: not one string of the
//        master layer of any scenario, and nothing at all of a scenario that is not in the public index.
//   node tools/verify_team_bundle.mjs --url https://host/play.backdoorsandbreaches.com-Engine-V1/App [--phrase-stdin]
//        The deployed bundle opens with the team phrase (from 1Password, or stdin) and not with a wrong one.
//        With --library it also checks that the bundle holds every scenario of the library.

import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, resolve, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decryptBundle, readLibrary, phraseFrom1Password, loadDenylist, clientReasons } from './build_team_bundle.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const MASTER_KEYS = ['injects', 'artifacts', 'debrief', 'facilitator', 'human_indicators', 'attack'];
const MIN_LEN = 30;

// Running text only: card references (decks/...png) and card names are in the deck files by design, so a needle needs
// at least four spaces (a sentence), not just length.
function isProse(t) { return t.length >= MIN_LEN && (t.match(/ /g) || []).length >= 4 && !/^decks\//.test(t); }

function strings(v, out = []) {
  if (typeof v === 'string') { if (isProse(v)) out.push(v); }
  else if (Array.isArray(v)) v.forEach((x) => strings(x, out));
  else if (v && typeof v === 'object') {
    if (typeof v.ref === 'string' && 'name' in v) return out;   // a card reference: its name is in the deck files by design
    Object.values(v).forEach((x) => strings(x, out));
  }
  return out;
}

function walk(dir, out = []) {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
}

// Returns [{file, id, what}] for every clear-text hit. Empty means clean.
export function scanSite(siteDir, library) {
  const items = readLibrary(library);
  const publicIds = new Set();
  for (const f of walk(siteDir)) {
    if (basename(f) === 'index.json' && f.includes(join('App', 'scenarios'))) {
      try { (JSON.parse(readFileSync(f, 'utf8')).scenarios || []).forEach((s) => publicIds.add(s.id)); } catch (e) { /* not an index */ }
    }
  }
  const needles = [];
  for (const it of items) {
    const j = it.json;
    MASTER_KEYS.forEach((k) => { if (j[k] !== undefined) strings(j[k]).forEach((s) => needles.push({ id: it.id, what: 'master ' + k, s })); });
    if (j.procedures && j.procedures.rationale) strings(j.procedures.rationale).forEach((s) => needles.push({ id: it.id, what: 'master rationale', s }));
    if (!publicIds.has(it.id)) strings(j).forEach((s) => needles.push({ id: it.id, what: 'non-public scenario', s }));
  }
  // a sentence that two or more scenarios share (the standard rules line, say) is boilerplate, not the text of one scenario
  const count = new Map();
  for (const it of items) strings(it.json).forEach((t) => count.set(t, new Set([...(count.get(t) || []), it.id])));
  const unique = needles.filter((n) => count.get(n.s).size === 1);
  const hits = [];
  for (const f of walk(siteDir)) {
    const rel = f.slice(siteDir.length + 1);
    if (/\.(png|jpe?g|webp|gif|ico|woff2?|ttf|mp4|pdf)$/i.test(f)) continue;
    const text = readFileSync(f, 'utf8');
    for (const n of unique) {
      if (text.includes(n.s)) hits.push({ file: rel, id: n.id, what: n.what });
      // the same text as JSON-escaped string (a quote or newline inside it)
      else if (text.includes(JSON.stringify(n.s).slice(1, -1))) hits.push({ file: rel, id: n.id, what: n.what });
    }
    // also: the whole scenario ids of non-public scenarios must not be named
    for (const it of items) if (!publicIds.has(it.id) && text.includes('"' + it.id + '"')) hits.push({ file: rel, id: it.id, what: 'id of a non-public scenario' });
  }
  return hits;
}

export async function verifyDeployed(url, phrase, library) {
  const r = await fetch(url.replace(/\/$/, '') + '/team/bundle.json', { cache: 'no-store' });
  if (!r.ok) throw new Error('bundle not served: HTTP ' + r.status);
  const text = await r.text();
  const env = JSON.parse(text);
  const out = { bytes: text.length, iter: env.iter };
  const data = await decryptBundle(env, phrase);
  out.scenarios = data.scenarios.length;
  let refused = false;
  try { await decryptBundle(env, phrase + ' '); await decryptBundle(env, 'x' + phrase); } catch (e) { refused = true; }
  out.wrongPhraseRefused = refused;
  if (library) {
    const ids = new Set(data.scenarios.map((s) => s.id));
    const lib = readLibrary(library);
    out.missing = lib.filter((s) => !ids.has(s.id)).map((s) => s.id);
    // a scenario in the bundle that the library does not have (withdrawn, or from somewhere else): a count, not a name
    const libIds = new Set(lib.map((s) => s.id));
    out.notInLibrary = data.scenarios.filter((s) => !libIds.has(s.id)).length;
    // client data never goes in the bundle: the same rules as the build, on what is really deployed
    const deny = loadDenylist(library);
    out.clientData = data.scenarios.filter((s) => clientReasons(s, deny).length).length;
  }
  // the encrypted file must not show anything of the scenarios
  const leak = data.scenarios.some((s) => text.includes(s.id) || strings(s.json).slice(0, 20).some((x) => text.includes(x)));
  out.clearTextInBundle = leak;
  return out;
}

async function main() {
  const a = process.argv.slice(2);
  const opt = (n, d) => { const i = a.indexOf(n); return i >= 0 ? a[i + 1] : d; };
  const library = resolve(opt('--library', join(HERE, '..', '..', 'bnb-scenarios')));
  let bad = 0;
  if (opt('--site')) {
    const hits = scanSite(resolve(opt('--site')), library);
    console.log('site scan: ' + hits.length + ' clear-text hits');
    hits.slice(0, 20).forEach((h) => console.log('  ' + h.file + ' <- ' + h.id + ' (' + h.what + ')'));
    if (hits.length) bad++;
  }
  if (opt('--url')) {
    const phrase = a.includes('--phrase-stdin') ? readFileSync(0, 'utf8').replace(/\r?\n$/, '') : phraseFrom1Password();
    const v = await verifyDeployed(opt('--url'), phrase, existsSync(library) ? library : null);
    console.log('deployed bundle: ' + JSON.stringify(v));
    if (!v.wrongPhraseRefused || v.clearTextInBundle || (v.missing && v.missing.length) || v.notInLibrary || v.clientData) bad++;
  }
  process.exit(bad ? 1 : 0);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error('ERROR: ' + (e && e.message || e)); process.exit(1); });
}
