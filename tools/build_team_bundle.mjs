#!/usr/bin/env node
// Wildcard Group, 1 December 2026. Builds the encrypted team bundle of the scenario library.
//
// Every scenario of the private library that is our own (with the master layer, drafts too) goes into ONE file,
// App/team/bundle.json, encrypted with a key that is derived from the team phrase. Client scenarios are refused: see
// refuseClientData below. The file:
//   payload  = gzip(JSON {v, scenarios: [{id, file, json, cover}]}), covers as data: URIs
//   key      = PBKDF2-SHA256(phrase, random salt, >= 600,000 iterations) -> AES-GCM 256
//   file     = {format, v, kdf, hash, iter, salt, iv, aad, ct}   (ct = ciphertext + GCM tag, base64)
// The browser decrypts it with WebCrypto (App/scenario-team.js). There is no server and no login.
//
// The team phrase is read from 1Password at build time and lives in memory of this process only. It is never written to a
// file, a log, an argument or an environment variable. For the tests it can be passed on stdin instead (--phrase-stdin).
// It is read with `op read` of the secret reference below; the output is captured in memory and never printed.
//
// Usage:  node tools/build_team_bundle.mjs [--library ../bnb-scenarios] [--out App/team/bundle.json] [--phrase-stdin]
//         [--iterations 1000000]
// Prints counts and sizes only. Nothing it prints contains scenario text or the phrase.

import { webcrypto, randomBytes } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync, renameSync, mkdirSync, existsSync, statSync } from 'node:fs';
import { dirname, resolve, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const subtle = webcrypto.subtle;
const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');
export const OP_REF = 'op://Wildcard Group/BnB teamscenarios - teamzin/password';
const FORMAT = 'bnb-team-bundle';
const AAD = 'bnb-team-bundle/v1';
const MIN_ITER = 600000;

export function normalizePhrase(p) { return String(p).normalize('NFKC').trim(); }

const b64 = (buf) => Buffer.from(buf).toString('base64');

async function deriveKey(phrase, salt, iter, usages) {
  const km = await subtle.importKey('raw', new TextEncoder().encode(normalizePhrase(phrase)), 'PBKDF2', false, ['deriveKey']);
  return subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, km, { name: 'AES-GCM', length: 256 }, false, usages);
}

// payload: any JSON value. Returns the envelope object (what is written to disk).
export async function encryptBundle(payload, phrase, iter = 1000000) {
  if (iter < MIN_ITER) throw new Error('at least ' + MIN_ITER + ' PBKDF2 iterations');
  if (normalizePhrase(phrase).length < 12) throw new Error('the team phrase is too short');
  const salt = randomBytes(16), iv = randomBytes(12);
  const key = await deriveKey(phrase, salt, iter, ['encrypt']);
  const plain = gzipSync(Buffer.from(JSON.stringify(payload), 'utf8'), { level: 9 });
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(AAD) }, key, plain);
  return { format: FORMAT, v: 1, kdf: 'PBKDF2', hash: 'SHA-256', iter, salt: b64(salt), iv: b64(iv), aad: AAD, ct: b64(new Uint8Array(ct)) };
}

// the same steps as the browser. Throws when the phrase is wrong.
export async function decryptBundle(env, phrase) {
  const unb64 = (s) => new Uint8Array(Buffer.from(s, 'base64'));
  const key = await deriveKey(phrase, unb64(env.salt), env.iter, ['decrypt']);
  const plain = await subtle.decrypt({ name: 'AES-GCM', iv: unb64(env.iv), additionalData: new TextEncoder().encode(env.aad) }, key, unb64(env.ct));
  return JSON.parse(gunzipSync(Buffer.from(plain)).toString('utf8'));
}

export function readLibrary(library) {
  const dir = join(library, 'scenarios');
  const out = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.json')).sort()) {
    const json = JSON.parse(readFileSync(join(dir, f), 'utf8'));
    const id = basename(f, '.json');
    let cover = null;
    const cpath = join(library, 'covers', id + '.webp');
    if (existsSync(cpath) && statSync(cpath).size <= 400 * 1024) cover = 'data:image/webp;base64,' + readFileSync(cpath).toString('base64');
    out.push({ id, file: f, json, cover });
  }
  return out;
}

// Client data never goes on the website, not even encrypted (decision of Tom, 10 December 2026). The bundle is a public
// file: anyone can download it and guess the phrase offline, and a copy can never be taken back. So the bundle holds our
// own scenarios only. A scenario is refused when:
//   - its classification is anything but "public" or "internal" (so "client", and also a missing or misspelt value);
//   - it has a client_ref, or derived_from_client is true (in meta or in meta.provenance);
//   - a term of the private denylist (<library>/denylist.txt, the client names) is in its text, its keys, its id or its
//     file name.
// One refused scenario stops the whole build: nothing is written. A client scenario does not belong in this library folder.
// The reasons name the file and the rule only, never the term that hit or the text around it.
const OWN_CLASSIFICATIONS = new Set(['public', 'internal']);

const fold = (s) => String(s).normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();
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
    } else terms.push(termPattern(line));
  }
  return { terms, patterns };
}

function allStrings(v, out = []) {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => allStrings(x, out));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { out.push(k); allStrings(x, out); }
  return out;
}

// Returns the reasons why this scenario may not go in the bundle. Empty = it is one of our own.
export function clientReasons(item, deny) {
  const reasons = [];
  const j = item.json;
  const meta = j && typeof j === 'object' && j.meta && typeof j.meta === 'object' ? j.meta : null;
  if (!meta) return ['no meta block, so it cannot be cleared'];
  if (!OWN_CLASSIFICATIONS.has(meta.classification)) reasons.push('classification is not "public" or "internal"');
  const prov = meta.provenance && typeof meta.provenance === 'object' ? meta.provenance : {};
  for (const [where, o] of [['meta', meta], ['meta.provenance', prov]]) {
    if ('client_ref' in o && String(o.client_ref ?? '').trim() !== '') reasons.push(where + '.client_ref is set');
    if ('derived_from_client' in o && o.derived_from_client !== false) reasons.push(where + '.derived_from_client is not false');
  }
  const texts = allStrings(j).concat([item.id, item.file]);
  let hits = 0;
  for (const s of texts) {
    const f = fold(s);
    if (deny.terms.some((t) => t.test(f))) hits++;
    else if (deny.patterns.some((p) => p.test(s) || p.test(f))) hits++;
  }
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

export function phraseFrom1Password() {
  const r = spawnSync('op', ['read', '--no-newline', OP_REF], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  if (r.status !== 0 || !r.stdout) throw new Error('1Password (op read) could not give the team phrase. Unlock 1Password and try again.');
  return r.stdout;
}

function phraseFromStdin() {
  const v = readFileSync(0, 'utf8');
  if (!v.trim()) throw new Error('no phrase on stdin');
  return v.replace(/\r?\n$/, '');
}

async function main() {
  const a = process.argv.slice(2);
  const opt = (name, def) => { const i = a.indexOf(name); return i >= 0 ? a[i + 1] : def; };
  const library = resolve(opt('--library', process.env.BNB_SCENARIOS_LIBRARY || join(REPO, '..', 'bnb-scenarios')));
  const out = resolve(opt('--out', join(REPO, 'play.backdoorsandbreaches.com-Engine-V1', 'App', 'team', 'bundle.json')));
  const iter = parseInt(opt('--iterations', '1000000'), 10);
  // first the check, then the phrase: a refused library never gets as far as 1Password
  const items = readLibrary(library);
  if (!items.length) throw new Error('no scenarios found in ' + library);
  refuseClientData(items, library);
  const phrase = a.includes('--phrase-stdin') ? phraseFromStdin() : phraseFrom1Password();

  const payload = { v: 1, scenarios: items };
  const env = await encryptBundle(payload, phrase, iter);

  // check before writing: the file opens with the phrase, and a wrong phrase is refused
  const back = await decryptBundle(env, phrase);
  if (JSON.stringify(back) !== JSON.stringify(payload)) throw new Error('round trip failed, nothing written');
  let refused = false;
  try { await decryptBundle(env, phrase + 'x'); } catch (e) { refused = true; }
  if (!refused) throw new Error('a wrong phrase was accepted, nothing written');

  mkdirSync(dirname(out), { recursive: true });
  const tmp = out + '.tmp';
  writeFileSync(tmp, JSON.stringify(env) + '\n');
  renameSync(tmp, out);
  const covers = items.filter((x) => x.cover).length;
  console.log('team bundle: ' + items.length + ' scenarios (' + covers + ' with a cover), ' + Math.round(statSync(out).size / 1024) + ' KB, ' + iter + ' iterations');
  console.log('round trip ok, wrong phrase refused -> ' + out);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error('ERROR: ' + (e && e.message || e)); process.exit(1); });
}
