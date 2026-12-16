#!/usr/bin/env node
// Wildcard Group, 1 December 2026; hardened 10 December 2026. Builds the encrypted team bundle of the scenario library.
//
// Every scenario of the private library that is our own (with the master layer, drafts too) goes into ONE file,
// App/team/bundle.json, encrypted with a key that is derived from the team phrase. Client scenarios are refused: see
// clientReasons below. The file:
//   payload  = gzip(JSON {v, scenarios: [{id, file, json, cover}]}), covers as data: URIs
//   key      = PBKDF2-SHA256(phrase, random salt, 600,000 to 5,000,000 iterations) -> AES-GCM 256
//   file     = {format, v: 2, kdf, hash, iter, salt, iv, built, ct}   (ct = ciphertext + GCM tag, base64)
//   AAD      = every field of the file except ct, joined with "|": a changed header never decrypts
// The browser decrypts it with WebCrypto (App/scenario-team.js). There is no server and no login.
//
// The team phrase is read from 1Password at build time and lives in memory of this process only. It is never written to a
// file, a log, an argument or an environment variable. It is read with `op read` of the secret reference below; the output
// is captured in memory and never printed. The phrase has to meet PHRASE_RULE (six or more generated words), because the
// file is public and the phrase is the only thing between it and an offline guess.
// For tests the phrase can come from stdin (--phrase-stdin); then --out is required and may not be inside this repository,
// so a bundle with a test phrase can never land in the folder that is deployed.
//
// Usage:  node tools/build_team_bundle.mjs [--library ../bnb-scenarios] [--out App/team/bundle.json] [--iterations 1000000]
//         node tools/build_team_bundle.mjs --check-phrase     (says only whether the phrase in 1Password meets the rule)
// Prints counts and sizes only. Nothing it prints contains scenario text or the phrase.

import { webcrypto, randomBytes } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync, renameSync, mkdirSync, existsSync, statSync, lstatSync, rmSync } from 'node:fs';
import { dirname, resolve, join, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

const subtle = webcrypto.subtle;
const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');
// Where the team phrase is: the vault by its id, the item by what its title says. The item is looked up each time,
// because neither a fixed name nor a fixed id held: its name got an "&" (not allowed in a secret reference), and its id
// changed when the item was moved. A full reference can be given in the environment instead (BNB_TEAM_PHRASE_REF).
const OP_VAULT = process.env.BNB_TEAM_PHRASE_VAULT || '7rwhkoeb665pwody42omwnxoai';
const OP_TITLE = /teamscenario.*teamzin/i;
const FORMAT = 'bnb-team-bundle';
const VERSION = 2;
export const MIN_ITER = 600000, MAX_ITER = 5000000;
const MAX_PLAIN = 20 * 1024 * 1024;   // the unpacked payload; the browser has the same limit

export function normalizePhrase(p) { return String(p).normalize('NFKC').trim(); }

// Six or more words of small letters a-z with ONE space or hyphen between them: what a generator gives, what can be typed
// on any keyboard, and nothing invisible (a zero-width character would open after a paste and never after typing).
export const PHRASE_RULE = /^[a-z]{2,}(?:[ -][a-z]{2,}){5,}$/;
export function phraseOk(p) { const n = normalizePhrase(p); return PHRASE_RULE.test(n) && n.length >= 24 && new Set(n.split(/[ -]/)).size >= 5; }
const PHRASE_HELP = 'the team phrase does not meet the standard: six or more generated words of small letters a-z, with one space or ' +
  'one hyphen between them. Let 1Password generate it (Memorable password, 6 words or more) and never make one up.';

const b64 = (buf) => Buffer.from(buf).toString('base64');
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
function unb64strict(s) {
  if (typeof s !== 'string' || s.length % 4 !== 0 || !B64.test(s)) throw new Error('envelope: not base64');
  return new Uint8Array(Buffer.from(s, 'base64'));
}

// The header as the AAD: the same string in the browser (App/scenario-team.js, aadOf).
export function aadOf(env) {
  return [env.format, 'v' + env.v, env.kdf, env.hash, env.iter, env.salt, env.iv, env.built].join('|');
}

// The same checks as the browser, so a file that passes here opens there. Returns {salt, iv, ct} as bytes.
export function checkEnvelope(env) {
  const bad = (m) => new Error('envelope: ' + m);
  if (!env || typeof env !== 'object' || Array.isArray(env)) throw bad('not an object');
  if (env.format !== FORMAT || env.v !== VERSION || env.kdf !== 'PBKDF2' || env.hash !== 'SHA-256') throw bad('format, version, kdf or hash');
  if (!Number.isInteger(env.iter) || env.iter < MIN_ITER || env.iter > MAX_ITER) throw bad('iterations outside ' + MIN_ITER + ' to ' + MAX_ITER);
  if (typeof env.built !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(env.built)) throw bad('built');
  const salt = unb64strict(env.salt), iv = unb64strict(env.iv), ct = unb64strict(env.ct);
  if (salt.length !== 16 || iv.length !== 12 || ct.length < 17) throw bad('salt, iv or ct length');
  return { salt, iv, ct };
}

async function deriveKey(phrase, salt, iter, usages) {
  const km = await subtle.importKey('raw', new TextEncoder().encode(normalizePhrase(phrase)), 'PBKDF2', false, ['deriveKey']);
  return subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, km, { name: 'AES-GCM', length: 256 }, false, usages);
}

// payload: any JSON value. Returns the envelope object (what is written to disk).
export async function encryptBundle(payload, phrase, iter = 1000000, built = new Date()) {
  if (!Number.isInteger(iter) || iter < MIN_ITER || iter > MAX_ITER) throw new Error('PBKDF2 iterations must be a whole number from ' + MIN_ITER + ' to ' + MAX_ITER);
  if (!phraseOk(phrase)) throw new Error(PHRASE_HELP);
  const plain = gzipSync(Buffer.from(JSON.stringify(payload), 'utf8'), { level: 9 });
  const salt = randomBytes(16), iv = randomBytes(12);
  const env = { format: FORMAT, v: VERSION, kdf: 'PBKDF2', hash: 'SHA-256', iter, salt: b64(salt), iv: b64(iv),
                built: built.toISOString().replace(/\.\d{3}Z$/, 'Z') };
  const key = await deriveKey(phrase, salt, iter, ['encrypt']);
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(aadOf(env)) }, key, plain);
  env.ct = b64(new Uint8Array(ct));
  return env;
}

// The same steps as the browser. Throws when the envelope is not as expected or the phrase is wrong.
export async function decryptBundle(env, phrase) {
  const { salt, iv, ct } = checkEnvelope(env);
  const key = await deriveKey(phrase, salt, env.iter, ['decrypt']);
  const plain = await subtle.decrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(aadOf(env)) }, key, ct);
  return JSON.parse(gunzipSync(Buffer.from(plain), { maxOutputLength: MAX_PLAIN }).toString('utf8'));
}

// Reads <library>/scenarios/*.json. Fails closed: anything in that folder that is not a plain .json file with the id of
// its file name stops the build, because a file that is skipped silently is a file that nobody checked.
export function readLibrary(library) {
  const dir = join(library, 'scenarios');
  const out = [];
  for (const f of readdirSync(dir).sort()) {
    if (f === '.DS_Store') continue;
    const st = lstatSync(join(dir, f));
    if (!st.isFile() || !/^[a-z0-9-]+\.json$/.test(f)) throw new Error('scenarios/' + f + ': only plain files named <id>.json belong in the scenarios folder (no folders, links or other names)');
    let json;
    try { json = JSON.parse(readFileSync(join(dir, f), 'utf8')); }
    catch (e) { throw new Error('scenarios/' + f + ': cannot be read as JSON'); }
    const id = f.slice(0, -5);
    if (!json || typeof json !== 'object' || json.id !== id) throw new Error('scenarios/' + f + ': the id in the file is not the file name');
    let cover = null;
    const cpath = join(library, 'covers', id + '.webp');
    if (existsSync(cpath) && lstatSync(cpath).isFile() && statSync(cpath).size <= 400 * 1024) cover = 'data:image/webp;base64,' + readFileSync(cpath).toString('base64');
    out.push({ id, file: f, json, cover });
  }
  return out;
}

// Client data never goes on the website, not even encrypted (decision of Tom, 10 December 2026). The bundle is a public
// file: anyone can download it and guess the phrase offline, and a copy can never be taken back. So the bundle holds our
// own scenarios only. A scenario is refused when:
//   - its classification is anything but "public" or "internal" (so "client", and also a missing or misspelt value);
//   - meta.provenance.derived_from_client is not exactly false (true, text, missing, or no provenance block at all);
//   - a key that speaks of a client is anywhere in the file (client_ref, clientRef, customer, klant..., filled or empty);
//   - a term of the private denylist (<library>/denylist.txt, the client names) is in its text, its keys, its id or its
//     file name, however it is written (capitals, accents, hyphens, spaces, invisible characters).
// One refused scenario stops the whole build: nothing is written. These checks read labels and a list of names: a client
// scenario with no label and no listed name passes. So the rule that counts is the procedure: a client scenario is never
// put in the library folder. The reasons name the file and the rule only, never the term that hit or the text around it.
const OWN_CLASSIFICATIONS = new Set(['public', 'internal']);
const CLIENT_KEY = /client|customer|klant/i;

// lower case, no accents, no invisible characters (soft hyphen, zero-width space and joiners, BOM)
const fold = (s) => String(s).normalize('NFKD').replace(/[\p{M}\p{Cf}]/gu, '').toLowerCase();
// A name of more than one word is found however its words are joined: "Acme Corp", "acme-corp", "ACME  CORP", "acmecorp".
// A term of one word is taken as it is written (a path fragment with an underscore must not match our own name).
function termPattern(line) {
  const words = fold(line).split(/[\s\-]+/).filter(Boolean).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(words.join('[\\s\\-_.]*'));
}

export function loadDenylist(library) {
  const path = join(library, 'denylist.txt');
  if (!existsSync(path)) throw new Error('no denylist.txt in the library: client names cannot be checked, nothing written');
  const terms = [], patterns = [];
  for (const raw of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('re:')) {
      try { patterns.push(new RegExp(line.slice(3).trim(), 'i')); }
      catch (e) { throw new Error('denylist.txt has a pattern that cannot be read, nothing written'); }
    } else if (fold(line).replace(/[\s\-]+/g, '')) terms.push(termPattern(line));
  }
  if (!terms.length && !patterns.length) throw new Error('denylist.txt is empty: client names cannot be checked, nothing written');
  return { terms, patterns };
}

function walk(v, onKey, onString) {
  if (typeof v === 'string') onString(v);
  else if (Array.isArray(v)) v.forEach((x) => walk(x, onKey, onString));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { onKey(k); onString(k); walk(x, onKey, onString); }
}

// Returns the reasons why this scenario may not go in the bundle. Empty = it is one of our own.
export function clientReasons(item, deny) {
  const reasons = [];
  const j = item.json;
  const meta = j && typeof j === 'object' && j.meta && typeof j.meta === 'object' ? j.meta : null;
  if (!meta) return ['no meta block, so it cannot be cleared'];
  if (!OWN_CLASSIFICATIONS.has(meta.classification)) reasons.push('classification is not "public" or "internal"');
  const prov = meta.provenance && typeof meta.provenance === 'object' && !Array.isArray(meta.provenance) ? meta.provenance : null;
  if (!prov) reasons.push('no meta.provenance block, so nobody said where it comes from');
  else if (prov.derived_from_client !== false) reasons.push('meta.provenance.derived_from_client is not false');
  let clientKeys = 0, hits = 0;
  const check = (s) => {
    const f = fold(s);
    if (deny.terms.some((t) => t.test(f)) || deny.patterns.some((p) => p.test(s) || p.test(f))) hits++;
  };
  // the one key that may speak of a client is provenance.derived_from_client, and it was checked above
  if (prov) { const rest = { ...j, meta: { ...meta, provenance: { ...prov } } }; delete rest.meta.provenance.derived_from_client; walk(rest, (k) => { if (CLIENT_KEY.test(k)) clientKeys++; }, check); }
  else walk(j, (k) => { if (CLIENT_KEY.test(k)) clientKeys++; }, check);
  check(item.id); check(item.file);
  if (clientKeys) reasons.push('a field that speaks of a client is in it (' + clientKeys + ')');
  if (hits) reasons.push('a term of the denylist is in it (' + hits + ' place' + (hits === 1 ? '' : 's') + ')');
  return reasons;
}

// Throws when one scenario is refused. The message holds file names and rules only.
export function refuseClientData(items, library) {
  const deny = loadDenylist(library);
  const bad = [];
  for (const it of items) for (const r of clientReasons(it, deny)) bad.push(it.file + ': ' + r);
  if (bad.length) throw new Error('client data never goes in the team bundle, nothing written:\n  ' + bad.join('\n  '));
}

// The one way to a payload: read the library, refuse client data, and only then hand out the scenarios.
export function ownPayload(library) {
  const items = readLibrary(library);
  if (!items.length) throw new Error('no scenarios found in ' + library);
  refuseClientData(items, library);
  return { v: 1, scenarios: items };
}

// Reads the phrase. `op item list` gives titles and ids only, never a field; `op read` gives the one field. Both outputs
// stay in memory. The messages say what is wrong without naming more than the vault's item count.
export function phraseFrom1Password() {
  const op = (args) => spawnSync('op', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  let ref = process.env.BNB_TEAM_PHRASE_REF;
  if (!ref) {
    const l = op(['item', 'list', '--vault', OP_VAULT, '--format', 'json']);
    if (l.status !== 0) throw new Error('1Password could not list the vault of the team phrase. Unlock 1Password and try again.');
    let items;
    try { items = JSON.parse(l.stdout); } catch (e) { throw new Error('1Password gave a list that cannot be read.'); }
    const hits = items.filter((i) => OP_TITLE.test(String(i.title || '')));
    if (hits.length !== 1) throw new Error('the vault must hold exactly one item with "teamscenarios" and "teamzin" in its title; found ' + hits.length + '.');
    ref = 'op://' + OP_VAULT + '/' + hits[0].id + '/password';
  }
  const r = op(['read', '--no-newline', ref]);
  if (r.status !== 0 || !r.stdout) throw new Error('1Password (op read) could not give the team phrase. Unlock 1Password and try again.');
  return r.stdout;
}

function phraseFromStdin() {
  const v = readFileSync(0, 'utf8');
  if (!v.trim()) throw new Error('no phrase on stdin');
  return v.replace(/\r?\n$/, '');
}

const inside = (dir, p) => { const rel = relative(dir, p); return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel)); };

async function main() {
  const a = process.argv.slice(2);
  const opt = (name, def) => { const i = a.indexOf(name); return i >= 0 ? a[i + 1] : def; };
  if (a.includes('--check-phrase')) {
    const ok = phraseOk(phraseFrom1Password());
    console.log(ok ? 'the team phrase in 1Password meets the standard' : 'NOT OK: ' + PHRASE_HELP);
    process.exit(ok ? 0 : 1);
  }
  const library = resolve(opt('--library', process.env.BNB_SCENARIOS_LIBRARY || join(REPO, '..', 'bnb-scenarios')));
  const defaultOut = join(REPO, 'play.backdoorsandbreaches.com-Engine-V1', 'App', 'team', 'bundle.json');
  const out = resolve(opt('--out', defaultOut));
  const iter = Number(opt('--iterations', '1000000'));
  const stdin = a.includes('--phrase-stdin');
  if (stdin && (!a.includes('--out') || inside(REPO, out))) throw new Error('--phrase-stdin is for tests: give --out, outside this repository');

  // First of all the old file goes: whatever happens next, a bundle of an earlier build is not left behind to be deployed.
  rmSync(out, { force: true }); rmSync(out + '.tmp', { force: true });

  // first the check, then the phrase: a refused library never gets as far as 1Password
  const payload = ownPayload(library);
  const items = payload.scenarios;
  const phrase = stdin ? phraseFromStdin() : phraseFrom1Password();
  const env = await encryptBundle(payload, phrase, iter);

  // check before writing: the file opens with the phrase, and a wrong phrase is refused
  const back = await decryptBundle(env, phrase);
  if (JSON.stringify(back) !== JSON.stringify(payload)) throw new Error('round trip failed, nothing written');
  for (const wrong of [phrase + 'x', 'x' + phrase]) {
    let refused = false;
    try { await decryptBundle(env, wrong); } catch (e) { refused = true; }
    if (!refused) throw new Error('a wrong phrase was accepted, nothing written');
  }

  mkdirSync(dirname(out), { recursive: true });
  const tmp = out + '.tmp';
  writeFileSync(tmp, JSON.stringify(env) + '\n');
  renameSync(tmp, out);
  const covers = items.filter((x) => x.cover).length;
  console.log('team bundle: ' + items.length + ' scenarios (' + covers + ' with a cover), ' + Math.round(statSync(out).size / 1024) + ' KB, ' + iter + ' iterations, built ' + env.built);
  console.log('round trip ok, wrong phrase refused -> ' + out);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error('ERROR: ' + (e && e.message || e)); process.exit(1); });
}
