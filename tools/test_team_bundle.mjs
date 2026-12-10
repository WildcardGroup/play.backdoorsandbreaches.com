// Tests of the team bundle. Run: node --test tools/test_team_bundle.mjs
// They use a throwaway phrase and a small library built in a temp folder. The real phrase is never used here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { encryptBundle, decryptBundle, readLibrary, loadDenylist, clientReasons, refuseClientData } from './build_team_bundle.mjs';
import { scanSite } from './verify_team_bundle.mjs';

const PHRASE = 'throwaway-phrase-for-tests-1';
const ITER = 600000;

function fakeScenario(id, extra = {}) {
  return Object.assign({
    id, version: '1', meta: { title: { en: 'Title of ' + id + ' for the test' }, status: 'draft', classification: 'client' },
    presentation: { teaser: { en: 'A teaser that is long enough to be a needle ' + id } },
    scene: { lead_in: { en: 'A confidential scene text about the client Acme Rotterdam in ' + id } },
    injects: [{ id: 'i1', text: { en: 'Inject text that only the Incident Master may ever see for ' + id } }],
    debrief: { questions: ['Which question belongs to the debrief of scenario ' + id + '?'] },
  }, extra);
}

function library() {
  const lib = mkdtempSync(join(tmpdir(), 'bnb-lib-'));
  mkdirSync(join(lib, 'scenarios')); mkdirSync(join(lib, 'covers'));
  for (const id of ['team-one', 'team-two']) writeFileSync(join(lib, 'scenarios', id + '.json'), JSON.stringify(fakeScenario(id)));
  writeFileSync(join(lib, 'covers', 'team-one.webp'), Buffer.from('RIFF....WEBPfake'));
  return lib;
}

// A library of our own scenarios (classification internal, no client), with a denylist of made-up client names.
function ownLibrary(scenarios, denylist = '# private\nGlobex Antwerpen\nre:initech\\d+\n') {
  const lib = mkdtempSync(join(tmpdir(), 'bnb-own-'));
  mkdirSync(join(lib, 'scenarios')); mkdirSync(join(lib, 'covers'));
  if (denylist !== null) writeFileSync(join(lib, 'denylist.txt'), denylist);
  for (const sc of scenarios) writeFileSync(join(lib, 'scenarios', sc.id + '.json'), JSON.stringify(sc));
  return lib;
}

function own(id, change) {
  const sc = fakeScenario(id);
  sc.meta.classification = 'internal';
  sc.scene.lead_in.en = 'A scene text about a made-up company in ' + id;
  if (change) change(sc);
  return sc;
}

const BUILD = fileURLToPath(new URL('./build_team_bundle.mjs', import.meta.url));
function runBuild(lib) {
  const out = join(mkdtempSync(join(tmpdir(), 'bnb-out-')), 'team', 'bundle.json');
  const r = spawnSync(process.execPath, [BUILD, '--library', lib, '--out', out, '--phrase-stdin', '--iterations', String(ITER)],
    { input: PHRASE + '\n', encoding: 'utf8' });
  return { status: r.status, text: r.stdout + r.stderr, written: existsSync(out) };
}

test('the bundle opens with the phrase and holds scenarios and covers', async () => {
  const items = readLibrary(library());
  assert.equal(items.length, 2);
  assert.match(items[0].cover, /^data:image\/webp;base64,/);
  assert.equal(items[1].cover, null);
  const env = await encryptBundle({ v: 1, scenarios: items }, PHRASE, ITER);
  const back = await decryptBundle(env, PHRASE);
  assert.deepEqual(back.scenarios.map((s) => s.id), ['team-one', 'team-two']);
  assert.equal(back.scenarios[0].json.injects[0].id, 'i1');
});

test('without the phrase the bundle is unreadable', async () => {
  const items = readLibrary(library());
  const env = await encryptBundle({ v: 1, scenarios: items }, PHRASE, ITER);
  for (const wrong of ['', 'wrong-phrase-for-the-test', PHRASE + ' x', PHRASE.toUpperCase()]) {
    await assert.rejects(() => decryptBundle(env, wrong), undefined, 'phrase "' + wrong.length + '" chars');
  }
});

test('no clear text of a scenario in the encrypted file', async () => {
  const items = readLibrary(library());
  const env = await encryptBundle({ v: 1, scenarios: items }, PHRASE, ITER);
  const text = JSON.stringify(env);
  for (const it of items) {
    assert.ok(!text.includes(it.id), 'id in the file');
    assert.ok(!text.includes('Acme Rotterdam'), 'client name in the file');
    assert.ok(!text.includes('Incident Master'), 'master text in the file');
    // also not the base64 of the plain JSON or of its gzip start
    assert.ok(!text.includes(Buffer.from(JSON.stringify(it.json)).toString('base64').slice(0, 40)));
  }
  assert.deepEqual(Object.keys(env).sort(), ['aad', 'ct', 'format', 'hash', 'iter', 'iv', 'kdf', 'salt', 'v']);
});

test('every bundle has its own salt and iv', async () => {
  const p = { v: 1, scenarios: [] };
  const a = await encryptBundle(p, PHRASE, ITER), b = await encryptBundle(p, PHRASE, ITER);
  assert.notEqual(a.salt, b.salt); assert.notEqual(a.iv, b.iv); assert.notEqual(a.ct, b.ct);
});

test('a changed ciphertext or changed parameters are refused', async () => {
  const env = await encryptBundle({ v: 1, scenarios: [] }, PHRASE, ITER);
  const ct = Buffer.from(env.ct, 'base64'); ct[5] ^= 1;
  await assert.rejects(() => decryptBundle({ ...env, ct: ct.toString('base64') }, PHRASE));
  await assert.rejects(() => decryptBundle({ ...env, aad: 'bnb-team-bundle/v2' }, PHRASE));
});

test('weak settings are refused', async () => {
  await assert.rejects(() => encryptBundle({}, PHRASE, 100000), /iterations/);
  await assert.rejects(() => encryptBundle({}, 'short', ITER), /too short/);
});

test('the clear-text scan finds a leaked master text and a leaked non-public scenario', () => {
  const lib = library();
  const site = mkdtempSync(join(tmpdir(), 'site-'));
  const app = join(site, 'App'); mkdirSync(join(app, 'scenarios'), { recursive: true });
  writeFileSync(join(app, 'scenarios', 'index.json'), JSON.stringify({ scenarios: [] }));
  writeFileSync(join(app, 'index.html'), '<html>nothing here</html>');
  assert.deepEqual(scanSite(site, lib), []);
  writeFileSync(join(app, 'leak.json'), JSON.stringify({ x: fakeScenario('team-one').injects[0].text.en }));
  const hits = scanSite(site, lib);
  assert.ok(hits.some((h) => h.file.endsWith('leak.json') && h.id === 'team-one'));
});

test('a scenario of the public index may show its briefing, never its master layer', () => {
  const lib = library();
  const site = mkdtempSync(join(tmpdir(), 'site-'));
  const app = join(site, 'App'); mkdirSync(join(app, 'scenarios'), { recursive: true });
  writeFileSync(join(app, 'scenarios', 'index.json'), JSON.stringify({ scenarios: [{ id: 'team-one' }] }));
  writeFileSync(join(app, 'scenarios', 'team-one.public.json'), JSON.stringify({ scene: fakeScenario('team-one').scene }));
  assert.deepEqual(scanSite(site, lib), []);
  writeFileSync(join(app, 'scenarios', 'team-one.public.json'), JSON.stringify({ debrief: fakeScenario('team-one').debrief }));
  assert.ok(scanSite(site, lib).length >= 1);
});

test('our own scenarios are allowed in the bundle', () => {
  const lib = ownLibrary([own('own-one'), own('own-two', (s) => { s.meta.classification = 'public'; })]);
  const deny = loadDenylist(lib);
  for (const it of readLibrary(lib)) assert.deepEqual(clientReasons(it, deny), []);
  assert.doesNotThrow(() => refuseClientData(readLibrary(lib), lib));
  const r = runBuild(lib);
  assert.equal(r.status, 0, r.text);
  assert.ok(r.written);
});

test('client data is refused, wherever the mark is, and nothing is written', () => {
  const cases = {
    'classification client': (s) => { s.meta.classification = 'client'; },
    'classification missing': (s) => { delete s.meta.classification; },
    'classification misspelt': (s) => { s.meta.classification = 'Public'; },
    'client_ref in meta': (s) => { s.meta.client_ref = 'client-0001'; },
    'client_ref in provenance': (s) => { s.meta.provenance = { client_ref: 'client-0001' }; },
    'derived_from_client true': (s) => { s.meta.provenance = { derived_from_client: true }; },
    'derived_from_client as text': (s) => { s.meta.provenance = { derived_from_client: 'yes' }; },
    'no meta block': (s) => { delete s.meta; },
    'client name in the text': (s) => { s.scene.lead_in.en = 'The night shift at Globex Antwerpen sees an alert'; },
    'client name, other case and accents': (s) => { s.scene.lead_in.en = 'The night shift at GLOBEX  antwérpen sees an alert'; },
    'client name written with a hyphen': (s) => { s.injects[0].text.en = 'A call comes in from globex-antwerpen about the outage'; },
    'client name as a key': (s) => { s.facilitator = { 'Globex Antwerpen': 'x' }; },
    'client name written as one word': (s) => { s.injects[0].text.en = 'A call comes in from GlobexAntwerpen about the outage'; },
    'client name by pattern': (s) => { s.debrief.questions.push('What did Initech42 do next?'); },
  };
  for (const [name, change] of Object.entries(cases)) {
    const lib = ownLibrary([own('own-one'), own('own-two', change)]);
    const deny = loadDenylist(lib);
    const reasons = readLibrary(lib).flatMap((it) => clientReasons(it, deny));
    assert.ok(reasons.length >= 1, name + ': not refused');
    assert.throws(() => refuseClientData(readLibrary(lib), lib), /client data never goes in the team bundle/, name);
    const r = runBuild(lib);
    assert.notEqual(r.status, 0, name + ': the build went on');
    assert.ok(!r.written, name + ': a bundle was written');
    // the message names the file and the rule, never the client or the text
    assert.ok(/own-two\.json/.test(r.text), name + ': the file is not named');
    assert.ok(!/globex|initech|night shift/i.test(r.text), name + ': the message shows the term or the text');
  }
});

test('a denylist term of one word does not match our own name written differently', () => {
  // "wildcard_group" on the list (a path fragment) must not refuse the deck "WildcardGroup" or the author "Wildcard Group"
  const lib = ownLibrary([own('own-one', (s) => { s.meta.deck = 'WildcardGroup'; s.meta.authors = ['Wildcard Group']; })], 'wildcard_group\n');
  assert.doesNotThrow(() => refuseClientData(readLibrary(lib), lib));
  const lib2 = ownLibrary([own('own-one', (s) => { s.scene.lead_in.en = 'See /srv/wildcard_group/files for the notes'; })], 'wildcard_group\n');
  assert.throws(() => refuseClientData(readLibrary(lib2), lib2), /denylist/);
});

test('a client name in the file name or id is refused too', () => {
  const lib = ownLibrary([own('globex-antwerpen-ransomware')]);
  assert.throws(() => refuseClientData(readLibrary(lib), lib), /denylist/);
});

test('without a denylist, or with one that cannot be read, nothing is built', () => {
  const r1 = runBuild(ownLibrary([own('own-one')], null));
  assert.notEqual(r1.status, 0); assert.ok(!r1.written); assert.match(r1.text, /denylist/);
  const r2 = runBuild(ownLibrary([own('own-one')], 're:(unclosed\n'));
  assert.notEqual(r2.status, 0); assert.ok(!r2.written);
});

test('the build tool and the browser use the same parameters', () => {
  const browser = readFileSync(new URL('../play.backdoorsandbreaches.com-Engine-V1/App/scenario-team.js', import.meta.url), 'utf8');
  const build = readFileSync(new URL('./build_team_bundle.mjs', import.meta.url), 'utf8');
  for (const s of ["'bnb-team-bundle/v1'", "'bnb-team-bundle'", "'PBKDF2'", "'SHA-256'", "'AES-GCM'", 'normalize(\'NFKC\')']) {
    assert.ok(browser.includes(s) && (build.includes(s) || s.includes('NFKC')), s);
  }
  assert.ok(/MIN_ITER = 600000/.test(browser) && /MIN_ITER = 600000/.test(build));
  assert.ok(!/localStorage|sessionStorage|indexedDB|document\.cookie/.test(browser.replace(/\/\/.*$/gm, '')), 'the browser module stores nothing');
});
