#!/usr/bin/env node
// Wildcard Group, 1 December 2026; hardened 10 December 2026. Checks of the team bundle before and after a deploy.
// Prints counts and file names only, never text. Run by tools/deploy.sh; without an argument it fails.
//
//   node tools/verify_team_bundle.mjs --site <folder> [--library ../bnb-scenarios]
//        No clear text of a team scenario may be in any file of the folder that will be deployed: not a piece of the
//        master layer of any scenario, and nothing at all of a scenario that is not public and approved. Which scenarios
//        are public is read from the LIBRARY (classification public and status approved), never from the folder itself.
//        The folder must hold exactly one file under App/team/: a bundle that passes the envelope checks.
//   node tools/verify_team_bundle.mjs --url https://host/play.backdoorsandbreaches.com-Engine-V1/App [--phrase-stdin]
//        The deployed bundle opens with the team phrase (from 1Password, or stdin) and not with a wrong one, holds every
//        scenario of the library and no other, and no client data.

import { readFileSync, readdirSync, lstatSync, existsSync } from 'node:fs';
import { join, resolve, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decryptBundle, readLibrary, phraseFrom1Password, loadDenylist, clientReasons, checkEnvelope } from './build_team_bundle.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const MASTER_KEYS = ['injects', 'artifacts', 'debrief', 'facilitator', 'human_indicators', 'attack'];
const MIN_LEN = 30, PIECE = 32, STEP = 8;
const BINARY = /\.(png|jpe?g|webp|gif|ico|woff2?|ttf|mp4)$/i;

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

// One way of writing for the needle and for the haystack: small letters, one space for any white space, quotes and
// backslashes of JSON taken out, \uXXXX read as the character. So half a sentence, another case or an escaped accent is found.
function plain(s) {
  return String(s).replace(/\\u([0-9a-fA-F]{4})/g, (m, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\[nrt]/g, ' ').replace(/[\\"]/g, '').replace(/\s+/g, ' ').toLowerCase();
}

// A sentence as overlapping pieces of 32 characters, one every 8: any 40 characters in a row of it hold a whole piece,
// so a part of a sentence is enough for a hit.
function pieces(s) {
  const p = plain(s).trim();
  if (p.length <= PIECE) return p.length >= MIN_LEN ? [p] : [];
  const out = [];
  for (let i = 0; i + PIECE <= p.length; i += STEP) out.push(p.slice(i, i + PIECE));
  out.push(p.slice(-PIECE));
  return out;
}

// every needle that is in the text: one pass over the text per needle length, not one search per needle
function eachFound(text, needles, lengths, cb) {
  for (const len of lengths) for (let i = 0; i + len <= text.length; i++) {
    const p = text.substr(i, len), n = needles.get(p);
    if (n) cb(p, n);
  }
}

function walk(dir, out = []) {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    const st = lstatSync(p);
    if (st.isSymbolicLink()) throw new Error('a link in the folder to deploy: ' + p);
    if (st.isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
}

const isPublic = (j) => !!j.meta && j.meta.classification === 'public' && j.meta.status === 'approved';

// Returns {hits: [{file, id, what}], needles, scenarios}. hits empty means clean; needles 0 means nothing was checked.
export function scanSite(siteDir, library) {
  const items = readLibrary(library);
  const masterOf = (j) => {
    const out = [];
    MASTER_KEYS.forEach((k) => { if (j[k] !== undefined) strings(j[k], out); });
    if (j.procedures && j.procedures.rationale) strings(j.procedures.rationale, out);
    return out;
  };
  const publicPart = (j) => {
    const rest = { ...j }; MASTER_KEYS.forEach((k) => delete rest[k]);
    if (rest.procedures) { rest.procedures = { ...rest.procedures }; delete rest.procedures.rationale; }
    return rest;
  };
  // All of it, as it stands in a JSON file (compact and indented), short fields and field names too: in a file a field
  // name stands right before its text ("en: communications, training..."), and that must compare equal on both sides.
  const textOf = (v) => plain(JSON.stringify(v)) + '\n' + plain(JSON.stringify(v, null, 2));

  const needles = new Map();   // piece -> {id, what} (one object per scenario and kind)
  for (const it of items) {
    const j = it.json, pub = isPublic(j);
    const tag = { id: it.id, what: pub ? 'master layer' : 'scenario that is not public' };
    for (const p of (pub ? masterOf(j) : strings(j)).flatMap(pieces)) needles.set(p, tag);
  }
  let lengths = [...new Set([...needles.keys()].map((p) => p.length))];
  // What is not a needle, wherever in a sentence it stands:
  //  - text that another scenario has too (a framework label, the standard rules line, a variant of the same story):
  //    boilerplate, not the text of one scenario;
  //  - for a public scenario, master text that its own public part shows as well;
  //  - text of the library's schema (descriptions and examples), which is published as it is.
  for (const it of items) {
    eachFound(textOf(it.json), needles, lengths, (p, n) => { if (n.id !== it.id) needles.delete(p); });
    if (isPublic(it.json)) eachFound(textOf(publicPart(it.json)), needles, lengths, (p, n) => { if (n.id === it.id) needles.delete(p); });
  }
  const schemaDir = join(library, 'schema');
  if (existsSync(schemaDir)) for (const f of readdirSync(schemaDir)) {
    if (f.endsWith('.json')) eachFound(plain(readFileSync(join(schemaDir, f), 'utf8')), needles, lengths, (p) => needles.delete(p));
  }
  lengths = [...new Set([...needles.keys()].map((p) => p.length))];

  const hits = [];
  const hidden = items.filter((it) => !isPublic(it.json)).map((it) => it.id);
  for (const f of walk(siteDir)) {
    const rel = f.slice(siteDir.length + 1);
    // the id of a scenario that is not public must not be named, not in a file name either
    for (const id of hidden) if (rel.toLowerCase().includes(id)) hits.push({ file: rel, id, what: 'id in a file name' });
    if (BINARY.test(f)) continue;
    if (lstatSync(f).size > 20 * 1024 * 1024) throw new Error('a file too large to scan in the folder to deploy: ' + rel);
    const raw = readFileSync(f, 'utf8');
    for (const id of hidden) if (raw.includes(id)) hits.push({ file: rel, id, what: 'id of a scenario that is not public' });
    // The card lists of the decks are the engine's own text: a scenario that quotes a card name or a card's text is not
    // leaked by the deck. They are still checked for ids, above. (The deploy takes them from the commit, not from a build.)
    if (/(^|\/)App\/decks\/[^/]+\/carddb\.json$/.test(rel.split(sep).join('/'))) continue;
    const seen = new Set();
    eachFound(plain(raw), needles, lengths, (p, n) => { if (!seen.has(n)) { seen.add(n); hits.push({ file: rel, id: n.id, what: n.what }); } });
  }
  return { hits, needles: needles.size, scenarios: items.length };
}

// The folder to deploy holds one file under App/team/: the bundle, in the format the browser accepts.
export function checkBundleFile(siteDir) {
  const problems = [];
  const teams = walk(siteDir).filter((f) => f.split(sep).includes('team') && f.includes(join('App', 'team')));
  const bundles = teams.filter((f) => f.endsWith(join('App', 'team', 'bundle.json')));
  if (bundles.length !== 1) problems.push('expected one App/team/bundle.json, found ' + bundles.length);
  for (const f of teams) if (!bundles.includes(f)) problems.push('a file that does not belong under App/team/: ' + f.slice(siteDir.length + 1));
  let built = null;
  for (const f of bundles) {
    try { const env = JSON.parse(readFileSync(f, 'utf8')); checkEnvelope(env); built = env.built; }
    catch (e) { problems.push('the bundle is not in the expected format (' + e.message + ')'); }
  }
  return { problems, built };
}

export async function verifyDeployed(url, phrase, library) {
  const r = await fetch(url.replace(/\/$/, '') + '/team/bundle.json', { cache: 'no-store' });
  if (!r.ok) throw new Error('bundle not served: HTTP ' + r.status);
  const text = await r.text();
  const env = JSON.parse(text);
  const out = { bytes: text.length, iter: env.iter, built: env.built || null };
  const data = await decryptBundle(env, phrase);
  out.scenarios = data.scenarios.length;
  // two wrong phrases, each on its own (white space at the end is trimmed, so that would be the right phrase again)
  let refused = 0;
  for (const wrong of [phrase + 'x', 'x' + phrase]) { try { await decryptBundle(env, wrong); } catch (e) { refused++; } }
  out.wrongPhraseRefused = refused === 2;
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
  const opt = (n) => { const i = a.indexOf(n); if (i < 0) return undefined; const v = a[i + 1]; if (!v || v.startsWith('--')) throw new Error(n + ' needs a value'); return v; };
  const site = opt('--site'), url = opt('--url');
  if (!site && !url) throw new Error('nothing to check: give --site <folder> and/or --url <base>');
  const library = resolve(opt('--library') || process.env.BNB_SCENARIOS_LIBRARY || join(HERE, '..', '..', 'bnb-scenarios'));
  if (!existsSync(join(library, 'scenarios'))) throw new Error('the scenario library is not at ' + library);
  let bad = 0;
  if (site) {
    const dir = resolve(site);
    const s = scanSite(dir, library);
    console.log('site scan: ' + s.hits.length + ' clear-text hits (' + s.needles + ' pieces of text of ' + s.scenarios + ' scenarios looked for)');
    s.hits.slice(0, 20).forEach((h) => console.log('  ' + h.file + ' <- ' + h.id + ' (' + h.what + ')'));
    if (s.hits.length) bad++;
    if (!s.scenarios || s.needles < 100) { console.log('  the scan had almost nothing to look for: that is a failure, not a pass'); bad++; }
    const b = checkBundleFile(dir);
    console.log('bundle file: ' + (b.problems.length ? b.problems.length + ' problem(s)' : 'ok, built ' + b.built));
    b.problems.forEach((p) => console.log('  ' + p));
    if (b.problems.length) bad++;
  }
  if (url) {
    const phrase = a.includes('--phrase-stdin') ? readFileSync(0, 'utf8').replace(/\r?\n$/, '') : phraseFrom1Password();
    const v = await verifyDeployed(url, phrase, library);
    console.log('deployed bundle: ' + JSON.stringify(v));
    if (!v.wrongPhraseRefused || v.clearTextInBundle || v.missing.length || v.notInLibrary || v.clientData) bad++;
  }
  process.exit(bad ? 1 : 0);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error('ERROR: ' + (e && e.message || e)); process.exit(1); });
}
