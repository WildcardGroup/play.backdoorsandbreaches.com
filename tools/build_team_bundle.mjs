#!/usr/bin/env node
// Wildcard Group, 1 December 2026. Builds the encrypted team bundle of the scenario library.
//
// Every scenario of the private library (all of them, with the master layer, drafts and client scenarios too) goes into ONE
// file, App/team/bundle.json, encrypted with a key that is derived from the team phrase:
//   payload  = gzip(JSON {v, scenarios: [{id, file, json, cover}]}), covers as data: URIs
//   key      = PBKDF2-SHA256(phrase, random salt, >= 600,000 iterations) -> AES-GCM 256
//   file     = {format, v, kdf, hash, iter, salt, iv, aad, ct}   (ct = ciphertext + GCM tag, base64)
// The browser decrypts it with WebCrypto (App/scenario-team.js). There is no server and no login.
//
// The team phrase is read from 1Password at build time and lives in memory of this process only. It is never written to a
// file, a log, an argument or an environment variable. For the tests it can be passed on stdin instead (--phrase-stdin).
// The secret reference of 1Password cannot be used because the item title contains "&" and "'", so the item is read by title.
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
const OP_VAULT = 'Wildcard Group';
const OP_ITEM = "B&B teamscenario's - teamzin";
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

function phraseFrom1Password() {
  const r = spawnSync('op', ['item', 'get', OP_ITEM, '--vault', OP_VAULT, '--fields', 'label=password', '--format', 'json', '--reveal'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  if (r.status !== 0) throw new Error('1Password (op) could not give the team phrase. Unlock 1Password and try again.');
  let j = JSON.parse(r.stdout);
  if (Array.isArray(j)) j = j[0];
  if (!j || typeof j.value !== 'string' || !j.value) throw new Error('the 1Password item has no password field');
  return j.value;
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
  const phrase = a.includes('--phrase-stdin') ? phraseFromStdin() : phraseFrom1Password();

  const items = readLibrary(library);
  if (!items.length) throw new Error('no scenarios found in ' + library);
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
