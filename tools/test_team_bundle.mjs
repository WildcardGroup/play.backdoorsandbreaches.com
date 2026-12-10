// Tests of the team bundle. Run: node --test tools/test_team_bundle.mjs
// They use a throwaway phrase and small libraries built in temp folders. The real phrase is never used here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encryptBundle, decryptBundle, readLibrary, loadDenylist, clientReasons, refuseClientData, ownPayload, phraseOk, checkEnvelope } from './build_team_bundle.mjs';
import { scanSite, checkBundleFile } from './verify_team_bundle.mjs';

const PHRASE = 'amber-lantern-orbit-velvet-quartz-meadow';   // made up for the tests
const ITER = 600000;
const HERE = dirname(fileURLToPath(import.meta.url));
const BUILD = join(HERE, 'build_team_bundle.mjs');
const VERIFY = join(HERE, 'verify_team_bundle.mjs');
const BROWSER = join(HERE, '..', 'play.backdoorsandbreaches.com-Engine-V1', 'App', 'scenario-team.js');

// One of our own scenarios: internal, not from a client. `change` makes it something else.
function own(id, change) {
  const sc = {
    id, version: '1',
    meta: { title: { en: 'Title of ' + id + ' for the test' }, status: 'draft', classification: 'internal',
            provenance: { derived_from_client: false, sanitised_by: 'tester' } },
    presentation: { teaser: { en: 'A teaser that is long enough to be a needle ' + id } },
    scene: { lead_in: { en: 'A scene text about a made-up company that makes garden chairs in ' + id } },
    injects: [{ id: 'i1', text: { en: 'Inject text that only the Incident Master may ever see for ' + id } }],
    debrief: { questions: ['Which question belongs to the debrief of scenario ' + id + '?'] },
  };
  if (change) change(sc);
  return sc;
}
const pub = (id, change) => own(id, (s) => { s.meta.classification = 'public'; s.meta.status = 'approved'; if (change) change(s); });

function library(scenarios, denylist = '# private\nGlobex Antwerpen\nre:initech\\d+\n') {
  const lib = mkdtempSync(join(tmpdir(), 'bnb-lib-'));
  mkdirSync(join(lib, 'scenarios')); mkdirSync(join(lib, 'covers'));
  if (denylist !== null) writeFileSync(join(lib, 'denylist.txt'), denylist);
  for (const sc of scenarios) writeFileSync(join(lib, 'scenarios', sc.id + '.json'), JSON.stringify(sc));
  return lib;
}

function runBuild(lib, extra = [], before) {
  const out = join(mkdtempSync(join(tmpdir(), 'bnb-out-')), 'team', 'bundle.json');
  if (before) before(out);
  const r = spawnSync(process.execPath, [BUILD, '--library', lib, '--out', out, '--phrase-stdin', '--iterations', String(ITER), ...extra],
    { input: PHRASE + '\n', encoding: 'utf8' });
  return { status: r.status, text: r.stdout + r.stderr, written: existsSync(out), out };
}

// ---- the encrypted file ---------------------------------------------------------------------------------------------

test('the bundle opens with the phrase and holds scenarios and covers', async () => {
  const lib = library([own('team-one'), own('team-two')]);
  writeFileSync(join(lib, 'covers', 'team-one.webp'), Buffer.from('RIFF....WEBPfake'));
  const items = readLibrary(lib);
  assert.equal(items.length, 2);
  assert.match(items[0].cover, /^data:image\/webp;base64,/);
  assert.equal(items[1].cover, null);
  const env = await encryptBundle({ v: 1, scenarios: items }, PHRASE, ITER);
  const back = await decryptBundle(env, PHRASE);
  assert.deepEqual(back.scenarios.map((s) => s.id), ['team-one', 'team-two']);
  assert.equal(back.scenarios[0].json.injects[0].id, 'i1');
});

test('without the phrase the bundle is unreadable', async () => {
  const env = await encryptBundle({ v: 1, scenarios: readLibrary(library([own('team-one')])) }, PHRASE, ITER);
  for (const wrong of ['', 'wrong-phrase-for-the-test-of-today', PHRASE + 'x', 'x' + PHRASE, PHRASE.toUpperCase(), PHRASE.replace('-', ' ')]) {
    await assert.rejects(() => decryptBundle(env, wrong), undefined, 'a phrase of ' + wrong.length + ' characters opened it');
  }
});

test('no clear text of a scenario in the encrypted file', async () => {
  const items = readLibrary(library([own('team-one', (s) => { s.scene.lead_in.en = 'A confidential scene text about Acme Rotterdam here'; })], '# x\nzzz-nobody\n'));
  const env = await encryptBundle({ v: 1, scenarios: items }, PHRASE, ITER);
  const text = JSON.stringify(env);
  for (const it of items) {
    assert.ok(!text.includes(it.id), 'id in the file');
    assert.ok(!text.includes('Acme Rotterdam'), 'a name in the file');
    assert.ok(!text.includes('Incident Master'), 'master text in the file');
    // also not the base64 of the plain JSON
    assert.ok(!text.includes(Buffer.from(JSON.stringify(it.json)).toString('base64').slice(0, 40)));
  }
  assert.deepEqual(Object.keys(env).sort(), ['built', 'ct', 'format', 'hash', 'iter', 'iv', 'kdf', 'salt', 'v']);
  assert.equal(env.v, 2);
  assert.match(env.built, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
});

test('every bundle has its own salt and iv', async () => {
  const p = { v: 1, scenarios: [] };
  const a = await encryptBundle(p, PHRASE, ITER), b = await encryptBundle(p, PHRASE, ITER);
  assert.notEqual(a.salt, b.salt); assert.notEqual(a.iv, b.iv); assert.notEqual(a.ct, b.ct);
});

test('a changed ciphertext or a changed header is refused', async () => {
  const env = await encryptBundle({ v: 1, scenarios: [] }, PHRASE, ITER);
  const ct = Buffer.from(env.ct, 'base64'); ct[5] ^= 1;
  await assert.rejects(() => decryptBundle({ ...env, ct: ct.toString('base64') }, PHRASE));
  // every field of the header is bound: an older date, other iterations, another salt never decrypt
  await assert.rejects(() => decryptBundle({ ...env, built: '2020-01-01T00:00:00Z' }, PHRASE));
  await assert.rejects(() => decryptBundle({ ...env, iter: env.iter + 1 }, PHRASE));
  await assert.rejects(() => decryptBundle({ ...env, salt: Buffer.alloc(16, 7).toString('base64') }, PHRASE));
  await assert.rejects(() => decryptBundle({ ...env, iv: Buffer.alloc(12, 7).toString('base64') }, PHRASE));
});

test('an envelope that the browser would not accept is refused here too', async () => {
  const env = await encryptBundle({ v: 1, scenarios: [] }, PHRASE, ITER);
  const cases = { v1: { v: 1 }, noV: { v: undefined }, iterString: { iter: String(ITER) }, iterFloat: { iter: ITER + 0.5 }, iterLow: { iter: 1000 },
    iterHigh: { iter: 5000001 }, kdf: { kdf: 'pbkdf2' }, hash: { hash: 'SHA-1' }, saltNull: { salt: null }, saltEmpty: { salt: '' }, ivShort: { iv: 'AAAA' },
    saltUrl: { salt: env.salt.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') + '-' }, ctJunk: { ct: '!!!!' }, builtBad: { built: 'yesterday' } };
  for (const [name, change] of Object.entries(cases)) assert.throws(() => checkEnvelope({ ...env, ...change }), /envelope/, name);
  for (const bad of [null, [], 'x', 7]) assert.throws(() => checkEnvelope(bad), /envelope/);
});

test('weak settings are refused', async () => {
  for (const iter of [100000, 5000001, 600000.5, NaN, Infinity, '1000000']) {
    await assert.rejects(() => encryptBundle({}, PHRASE, iter), /iterations/, 'iterations ' + iter);
  }
});

test('the phrase has to be six or more generated words that can be typed', async () => {
  assert.ok(phraseOk(PHRASE));
  assert.ok(phraseOk('  amber lantern orbit velvet quartz meadow river \n'), 'spaces between the words, white space around');
  const bad = {
    short: 'short', twelve: 'aaaaaaaaaaaa', common: 'password1234', fiveWords: 'amber-lantern-orbit-velvet-quartz',
    capitals: 'Amber-Lantern-Orbit-Velvet-Quartz-Meadow', digits: 'amber-lantern-orbit-velvet-quartz-meadow1',
    accent: 'ambér-lantern-orbit-velvet-quartz-meadow', doubleSpace: 'amber  lantern orbit velvet quartz meadow',
    zeroWidth: 'amber-lantern-orbit-velvet-quartz-meadow​', softHyphen: 'amber-lan­tern-orbit-velvet-quartz-meadow',
    tab: 'amber\tlantern\torbit\tvelvet\tquartz\tmeadow', newline: 'amber-lantern-orbit\nvelvet-quartz-meadow',
    oneWordSix: 'lantern-lantern-lantern-lantern-lantern-lantern', letters: 'a b c d e f g h', sentence: 'the cat sat on the mat',
  };
  for (const [name, p] of Object.entries(bad)) {
    assert.ok(!phraseOk(p), name);
    await assert.rejects(() => encryptBundle({}, p, ITER), /does not meet the standard/, name);
  }
});

// ---- the browser code itself ------------------------------------------------------------------------------------------

// Runs App/scenario-team.js as it is, with a fetch that hands it the file. So the test is of the code that ships.
function browser(envOrText) {
  const win = { crypto: globalThis.crypto, TextEncoder, DecompressionStream, Blob, Response };
  const body = typeof envOrText === 'string' ? envOrText : JSON.stringify(envOrText);
  const fetchStub = async () => new Response(body, { status: 200 });
  new Function('window', 'fetch', readFileSync(BROWSER, 'utf8'))(win, fetchStub);
  return win.BBTeam;
}

test('the browser module opens what the build made, and nothing else', async () => {
  const items = readLibrary(library([own('team-one'), own('team-two')]));
  const env = await encryptBundle({ v: 1, scenarios: items }, PHRASE, ITER);
  const T = browser(env);
  assert.equal(T.isUnlocked(), false);
  assert.equal(await T.unlock('  ' + PHRASE + ' '), 2);
  assert.equal(T.isUnlocked(), true);
  assert.equal(T.builtOn(), env.built.slice(0, 10));
  assert.deepEqual(T.list().map((s) => s.id), ['team-one', 'team-two']);
  T.lock();
  assert.equal(T.isUnlocked(), false); assert.deepEqual(T.list(), []); assert.equal(T.builtOn(), '');

  for (const wrong of ['wrong', PHRASE + 'x', PHRASE.toUpperCase()]) {
    await assert.rejects(() => browser(env).unlock(wrong), (e) => e.team === 'phrase' && e.message === 'That is not the team phrase.');
  }
  const cases = { v1: { v: 1 }, iterString: { iter: String(ITER) }, iterFloat: { iter: ITER + 0.5 }, iterLow: { iter: 1000 }, iterHigh: { iter: 5000001 },
    kdf: { kdf: 'pbkdf2' }, hash: { hash: 'SHA-1' }, saltNull: { salt: null }, saltEmpty: { salt: '' }, ivShort: { iv: 'AAAA' }, ctJunk: { ct: '!!!!' },
    builtBad: { built: 'yesterday' }, noCt: { ct: undefined } };
  for (const [name, change] of Object.entries(cases)) {
    const T2 = browser({ ...env, ...change });
    await assert.rejects(() => T2.unlock(PHRASE), (e) => e.team === 'format', name);
    assert.equal(T2.isUnlocked(), false, name);
  }
  // a changed header with a valid shape: it is the wrong key or the wrong AAD, so "not the team phrase"
  for (const change of [{ built: '2020-01-01T00:00:00Z' }, { iter: env.iter + 1 }]) {
    await assert.rejects(() => browser({ ...env, ...change }).unlock(PHRASE), (e) => e.team === 'phrase');
  }
  for (const text of ['<html>no</html>', 'null', '[]', '{"__proto__":{"x":1}}']) {
    await assert.rejects(() => browser(text).unlock(PHRASE), (e) => e.team === 'format', text);
  }
});

test('the browser module refuses a payload that is not a list of scenarios, and shows nothing of it', async () => {
  const payloads = [{ v: 1, scenarios: [null] }, { v: 1, scenarios: [7, 'x'] }, { v: 1, scenarios: [{ id: 'ok-one' }] },
    { v: 1, scenarios: [{ id: '<img src=x>', json: {}, cover: null }] }, { v: 1, scenarios: 'no' }, ['no'], 'secret words of the payload'];
  for (const p of payloads) {
    const T = browser(await encryptBundle(p, PHRASE, ITER));
    await assert.rejects(() => T.unlock(PHRASE), (e) => e.team === 'format' && !/secret/.test(e.message), JSON.stringify(p).slice(0, 40));
    assert.equal(T.isUnlocked(), false);
  }
});

test('the browser module stores nothing and loads nothing from elsewhere', () => {
  const code = readFileSync(BROWSER, 'utf8').replace(/\/\/.*$/gm, '');
  assert.ok(!/localStorage|sessionStorage|indexedDB|document\.cookie|caches\.|postMessage|XMLHttpRequest|importScripts|https?:\/\//.test(code));
  assert.deepEqual(code.match(/fetch\(([^,)]*)/g), ["fetch('team/bundle.json'"]);
});

// ---- the pages: no script of a third party, and statistics that send only what they say ------------------------------------

const ROOT = join(HERE, '..');
const PAGES = ['index.html', 'core/index.html', 'wildcard/index.html', 'mega-wildcard/index.html', 'play.backdoorsandbreaches.com-Engine-V1/App/index.html'];

test('no page loads a script from elsewhere, except jQuery with an integrity hash', () => {
  for (const p of PAGES) {
    const html = readFileSync(join(ROOT, p), 'utf8');
    for (const tag of html.match(/<script[^>]*\ssrc=["'][^"']+["'][^>]*>/g) || []) {
      const src = tag.match(/src=["']([^"']+)/)[1];
      if (!/^(https?:)?\/\//.test(src)) continue;
      assert.ok(src.startsWith('https://code.jquery.com/') && /integrity="sha(256|384|512)-/.test(tag), p + ': ' + src);
    }
    assert.ok(!/plausible\.io\/js/.test(html), p + ' loads the Plausible script');
    assert.ok(!/<(iframe|object|embed)\b/i.test(html), p + ' embeds something');
  }
});

test('the Content-Security-Policy is set for every path and names no other host than the two that are needed', () => {
  const lines = readFileSync(join(ROOT, '_headers'), 'utf8').split('\n');
  const start = lines.indexOf('/*');
  const block = lines.slice(start + 1, lines.findIndex((l, i) => i > start && !/^\s/.test(l) && l.trim() !== ''));
  const csp = (block.find((l) => /^\s+Content-Security-Policy:/.test(l)) || '').replace(/^\s+Content-Security-Policy:\s*/, '');
  assert.ok(csp, 'no Content-Security-Policy under /*');
  const d = Object.fromEntries(csp.split(';').map((x) => x.trim().split(/\s+/)).map(([k, ...v]) => [k, v]));
  assert.deepEqual(d['default-src'], ["'self'"]);
  assert.deepEqual(d['script-src'], ["'self'", "'unsafe-inline'", 'https://code.jquery.com']);
  assert.deepEqual(d['connect-src'], ["'self'", 'https://plausible.io']);
  assert.deepEqual(d['img-src'], ["'self'", 'data:']);
  assert.deepEqual(d['object-src'], ["'none'"]); assert.deepEqual(d['base-uri'], ["'none'"]);
  assert.deepEqual(d['form-action'], ["'self'"]); assert.deepEqual(d['frame-ancestors'], ["'self'"]);
  assert.deepEqual((csp.match(/https?:\/\/[^\s;]+/g) || []).sort(), ['https://code.jquery.com', 'https://plausible.io']);
});

// Runs assets/wg-analytics.js as it is, on a made-up page, and returns what it tried to send.
function analytics({ host = 'play.wildcardgroup.be', href, game = true, webdriver = false, ignore = false } = {}) {
  const sent = [], listeners = {};
  href = href || 'https://' + host + '/play.backdoorsandbreaches.com-Engine-V1/app/?deck=WildcardGroup&src=linkedin';
  const store = new Map(ignore ? [['plausible_ignore', 'true']] : []);
  const storage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) };
  const env = {
    location: new URL(href), navigator: { webdriver }, localStorage: storage, sessionStorage: storage, URL,
    document: { referrer: 'https://www.linkedin.com/feed/', querySelector: (s) => (game && s === '.cards__single' ? {} : null),
                addEventListener: (t, f) => { (listeners[t] = listeners[t] || []).push(f); } },
    fetch: (url, o) => { sent.push({ url, method: o.method, type: o.headers['Content-Type'], body: JSON.parse(o.body) }); return Promise.resolve(); },
  };
  new Function(...Object.keys(env), readFileSync(join(ROOT, 'assets', 'wg-analytics.js'), 'utf8'))(...Object.values(env));
  return { sent, listeners };
}

test('the statistics go to Plausible only, in its own form, with nothing but the page, the deck and the source', () => {
  const { sent, listeners } = analytics();
  assert.deepEqual(sent.map((s) => s.body.n), ['pageview', 'Game opened', 'Wildcard deck chosen']);
  for (const s of sent) {
    assert.equal(s.url, 'https://plausible.io/api/event'); assert.equal(s.method, 'POST'); assert.equal(s.type, 'text/plain');
    assert.equal(s.body.d, 'play.wildcardgroup.be');
    assert.deepEqual(Object.keys(s.body).filter((k) => !['n', 'u', 'd', 'r', 'p', 'i'].includes(k)), []);
  }
  assert.match(sent[0].body.u, /utm_source=linkedin/);
  assert.deepEqual(sent[1].body.p, { deck: 'WildcardGroup', source: 'linkedin' });
  assert.equal(sent[1].body.i, false);
  // a click on a link to another site, and the first card
  const a = { host: 'example.org', protocol: 'https:', href: 'https://example.org/x' };
  listeners.click.forEach((f) => f({ type: 'click', target: { closest: (s) => (s === 'a[href]' ? a : null) } }));
  const card = { getAttribute: () => null };
  listeners.click.forEach((f) => f({ type: 'click', target: { closest: (s) => (s.startsWith('[class^=') ? card : null) } }));
  assert.deepEqual(sent.slice(3).map((s) => s.body.n), ['Outbound Link: Click', 'First card revealed']);
  assert.deepEqual(sent[3].body.p, { url: 'https://example.org/x' });
});

test('the statistics stay silent anywhere but on the live site', () => {
  for (const host of ['localhost', '127.0.0.1', 'scenarios-test--wildcardgroup-play.netlify.app', 'play.wildcardgroup.be.evil.example']) {
    assert.deepEqual(analytics({ host }).sent, [], host);
  }
  assert.deepEqual(analytics({ webdriver: true }).sent, [], 'an automated browser');
  assert.deepEqual(analytics({ ignore: true }).sent, [], 'the plausible_ignore flag');
  assert.deepEqual(analytics({ game: false }).sent.map((s) => s.body.n), ['pageview'], 'the start page sends a pageview only');
});

// ---- the clear-text scan of the folder to deploy ------------------------------------------------------------------------

function site(files) {
  const dir = mkdtempSync(join(tmpdir(), 'site-'));
  for (const [rel, body] of Object.entries(files)) { mkdirSync(dirname(join(dir, rel)), { recursive: true }); writeFileSync(join(dir, rel), body); }
  return dir;
}

test('the scan finds master text and anything of a scenario that is not public, however it is written', () => {
  // the second scenario has other sentences: a piece that two scenarios share counts as boilerplate and is not looked for
  const lib = library([own('team-one'), pub('open-one', (s) => { s.injects[0].text.en = 'Something else entirely happens to the second scenario at noon'; s.scene.lead_in.en = 'Another place, another story, far from the first one in every word'; })]);
  const inject = own('team-one').injects[0].text.en;
  assert.deepEqual(scanSite(site({ 'App/index.html': '<html>nothing here</html>' }), lib).hits, []);
  const leaks = {
    whole: JSON.stringify({ x: inject }),
    upperCase: inject.toUpperCase(),
    halfSentence: 'intro ' + inject.slice(3, 50) + ' outro',
    otherSpaces: inject.replace(/ /g, '  \n'),
    scene: own('team-one').scene.lead_in.en,
    idOnly: 'see team-one for more',
  };
  for (const [name, body] of Object.entries(leaks)) {
    const hits = scanSite(site({ 'App/leak.txt': body }), lib).hits;
    assert.ok(hits.some((h) => h.file.endsWith('leak.txt') && h.id === 'team-one'), name);
  }
  assert.ok(scanSite(site({ 'App/covers/team-one.webp': 'x' }), lib).hits.some((h) => h.what === 'id in a file name'));
});

test('which scenario is public comes from the library, not from the folder', () => {
  const lib = library([own('team-one'), pub('open-one')]);
  // the folder claims team-one is public: its briefing is a leak all the same
  const dir = site({ 'App/scenarios/index.json': JSON.stringify({ scenarios: [{ id: 'x' }] }), 'App/scenarios/a.public.json': JSON.stringify({ scene: own('team-one').scene }) });
  assert.ok(scanSite(dir, lib).hits.length >= 1);
  // a public, approved scenario may show its briefing, never its master layer
  assert.deepEqual(scanSite(site({ 'App/scenarios/open-one.public.json': JSON.stringify({ id: 'open-one', scene: pub('open-one').scene }) }), lib).hits, []);
  assert.ok(scanSite(site({ 'App/scenarios/open-one.public.json': JSON.stringify({ debrief: pub('open-one').debrief }) }), lib).hits.length >= 1);
});

test('the verify tool fails when it has nothing to check', async () => {
  const run = (args) => spawnSync(process.execPath, [VERIFY, ...args], { encoding: 'utf8' });
  assert.notEqual(run([]).status, 0, 'no arguments');
  assert.notEqual(run(['--site']).status, 0, '--site without a folder');
  const lib = library([own('team-one')]);
  const env = await encryptBundle({ v: 1, scenarios: [] }, PHRASE, ITER);
  const clean = site({ 'App/index.html': 'x', 'play/App/team/bundle.json': JSON.stringify(env) });
  const r = run(['--site', clean, '--library', lib]);
  assert.notEqual(r.status, 0, 'a library of one small scenario gives too few pieces to call it checked');
  assert.match(r.stdout, /almost nothing to look for/);
});

test('the folder to deploy holds one bundle in the right format, and nothing next to it', async () => {
  const env = await encryptBundle({ v: 1, scenarios: [] }, PHRASE, ITER);
  assert.deepEqual(checkBundleFile(site({ 'x/App/team/bundle.json': JSON.stringify(env) })).problems, []);
  assert.equal(checkBundleFile(site({ 'x/App/index.html': 'x' })).problems.length, 1, 'no bundle');
  assert.equal(checkBundleFile(site({ 'x/App/team/bundle.json': JSON.stringify(env), 'x/App/team/bundle.json.tmp': 'x' })).problems.length, 1, 'a .tmp next to it');
  assert.equal(checkBundleFile(site({ 'x/App/team/bundle.json': JSON.stringify({ ...env, v: 1 }) })).problems.length, 1, 'an old format');
});

// ---- client data never goes in the bundle ---------------------------------------------------------------------------------

test('our own scenarios are allowed in the bundle', () => {
  const lib = library([own('own-one'), pub('own-two')]);
  const deny = loadDenylist(lib);
  for (const it of readLibrary(lib)) assert.deepEqual(clientReasons(it, deny), []);
  assert.equal(ownPayload(lib).scenarios.length, 2);
  const r = runBuild(lib);
  assert.equal(r.status, 0, r.text);
  assert.ok(r.written);
});

test('client data is refused, wherever the mark is, and nothing is written', () => {
  const cases = {
    'classification client': (s) => { s.meta.classification = 'client'; },
    'classification missing': (s) => { delete s.meta.classification; },
    'classification misspelt': (s) => { s.meta.classification = 'Public'; },
    'no provenance block': (s) => { delete s.meta.provenance; },
    'provenance is a list': (s) => { s.meta.provenance = [false]; },
    'derived_from_client missing': (s) => { delete s.meta.provenance.derived_from_client; },
    'derived_from_client true': (s) => { s.meta.provenance.derived_from_client = true; },
    'derived_from_client as text': (s) => { s.meta.provenance.derived_from_client = 'false'; },
    'derived_from_client null': (s) => { s.meta.provenance.derived_from_client = null; },
    'client_ref in meta': (s) => { s.meta.client_ref = 'client-0001'; },
    'client_ref in provenance': (s) => { s.meta.provenance.client_ref = 'client-0001'; },
    'client_ref empty': (s) => { s.meta.provenance.client_ref = ''; },
    'client_ref null': (s) => { s.meta.provenance.client_ref = null; },
    'clientRef deep in the file': (s) => { s.scene.organisation = { notes: [{ clientRef: 'c-1' }] }; },
    'customer field at the top': (s) => { s.customer = 'someone'; },
    'derived_from_client outside provenance': (s) => { s.meta.derived_from_client = false; },
    'no meta block': (s) => { delete s.meta; },
    'client name in the text': (s) => { s.scene.lead_in.en = 'The night shift at Globex Antwerpen sees an alert'; },
    'client name, other case and accents': (s) => { s.scene.lead_in.en = 'The night shift at GLOBEX  antwérpen sees an alert'; },
    'client name written with a hyphen': (s) => { s.injects[0].text.en = 'A call comes in from globex-antwerpen about the outage'; },
    'client name written as one word': (s) => { s.injects[0].text.en = 'A call comes in from GlobexAntwerpen about the outage'; },
    'client name with invisible characters': (s) => { s.injects[0].text.en = 'A call comes in from Glo​bex Ant­werpen about the outage'; },
    'client name as a key': (s) => { s.facilitator = { 'Globex Antwerpen': 'x' }; },
    'client name by pattern': (s) => { s.debrief.questions.push('What did Initech42 do next?'); },
  };
  for (const [name, change] of Object.entries(cases)) {
    const lib = library([own('own-one'), own('own-two', change)]);
    const deny = loadDenylist(lib);
    const reasons = readLibrary(lib).flatMap((it) => clientReasons(it, deny));
    assert.ok(reasons.length >= 1, name + ': not refused');
    assert.throws(() => refuseClientData(readLibrary(lib), lib), /client data never goes in the team bundle/, name);
    assert.throws(() => ownPayload(lib), /client data never goes in the team bundle/, name + ' (payload)');
    const r = runBuild(lib);
    assert.notEqual(r.status, 0, name + ': the build went on');
    assert.ok(!r.written, name + ': a bundle was written');
    // the message names the file and the rule, never the client or the text
    assert.ok(/own-two\.json/.test(r.text), name + ': the file is not named');
    assert.ok(!/globex|initech|night shift|client-0001|someone/i.test(r.text), name + ': the message shows the term or the text');
  }
});

test('a denylist term of one word does not match our own name written differently', () => {
  // "wildcard_group" on the list (a path fragment) must not refuse the deck "WildcardGroup" or the author "Wildcard Group"
  const lib = library([own('own-one', (s) => { s.meta.deck = 'WildcardGroup'; s.meta.authors = ['Wildcard Group']; })], 'wildcard_group\n');
  assert.doesNotThrow(() => refuseClientData(readLibrary(lib), lib));
  const lib2 = library([own('own-one', (s) => { s.scene.lead_in.en = 'See /srv/wildcard_group/files for the notes'; })], 'wildcard_group\n');
  assert.throws(() => refuseClientData(readLibrary(lib2), lib2), /denylist/);
});

test('a client name in the file name is refused too', () => {
  const lib = library([own('globex-antwerpen-ransomware')]);
  assert.throws(() => refuseClientData(readLibrary(lib), lib), /denylist/);
});

test('without a denylist, with an empty one or one that cannot be read, nothing is built', () => {
  for (const [name, deny] of Object.entries({ missing: null, empty: '', commentsOnly: '# nothing yet\n\n# really\n', badPattern: 're:(unclosed\n' })) {
    const r = runBuild(library([own('own-one')], deny));
    assert.notEqual(r.status, 0, name); assert.ok(!r.written, name); assert.match(r.text, /denylist/, name);
  }
});

test('anything in the scenarios folder that is not a plain <id>.json stops the build', () => {
  const cases = {
    'a folder': (lib) => { mkdirSync(join(lib, 'scenarios', 'clients')); writeFileSync(join(lib, 'scenarios', 'clients', 'x.json'), '{}'); },
    'another extension': (lib) => writeFileSync(join(lib, 'scenarios', 'other.JSON'), JSON.stringify(own('other'))),
    'a text file': (lib) => writeFileSync(join(lib, 'scenarios', 'notes.txt'), 'x'),
    'an id that is not the file name': (lib) => writeFileSync(join(lib, 'scenarios', 'renamed.json'), JSON.stringify(own('something-else'))),
    'a file that is not JSON': (lib) => writeFileSync(join(lib, 'scenarios', 'broken.json'), '{'),
  };
  for (const [name, add] of Object.entries(cases)) {
    const lib = library([own('own-one')]); add(lib);
    const r = runBuild(lib);
    assert.notEqual(r.status, 0, name); assert.ok(!r.written, name);
  }
});

test('a refused build leaves no older bundle behind', () => {
  const lib = library([own('own-one', (s) => { s.meta.classification = 'client'; })]);
  const r = runBuild(lib, [], (out) => { mkdirSync(dirname(out), { recursive: true }); writeFileSync(out, 'the bundle of last week'); writeFileSync(out + '.tmp', 'half'); });
  assert.notEqual(r.status, 0);
  assert.ok(!existsSync(r.out) && !existsSync(r.out + '.tmp'), 'the old file is still there');
});

test('a phrase from stdin never writes into the repository', () => {
  const lib = library([own('own-one')]);
  const run = (args) => spawnSync(process.execPath, [BUILD, '--library', lib, '--phrase-stdin', ...args], { input: PHRASE + '\n', encoding: 'utf8' });
  const inRepo = join(HERE, '..', 'play.backdoorsandbreaches.com-Engine-V1', 'App', 'team', 'test-bundle.json');
  for (const args of [[], ['--out', inRepo]]) {
    const r = run(args);
    assert.notEqual(r.status, 0); assert.match(r.stderr, /outside this repository/);
  }
  assert.ok(!existsSync(inRepo));
});
