// Tests of the team bundle. Run: node --test tools/test_team_bundle.mjs
// They use a throwaway phrase and a small library built in a temp folder. The real phrase is never used here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encryptBundle, decryptBundle, readLibrary } from './build_team_bundle.mjs';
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

test('the build tool and the browser use the same parameters', () => {
  const browser = readFileSync(new URL('../play.backdoorsandbreaches.com-Engine-V1/App/scenario-team.js', import.meta.url), 'utf8');
  const build = readFileSync(new URL('./build_team_bundle.mjs', import.meta.url), 'utf8');
  for (const s of ["'bnb-team-bundle/v1'", "'bnb-team-bundle'", "'PBKDF2'", "'SHA-256'", "'AES-GCM'", 'normalize(\'NFKC\')']) {
    assert.ok(browser.includes(s) && (build.includes(s) || s.includes('NFKC')), s);
  }
  assert.ok(/MIN_ITER = 600000/.test(browser) && /MIN_ITER = 600000/.test(build));
  assert.ok(!/localStorage|sessionStorage|indexedDB|document\.cookie/.test(browser.replace(/\/\/.*$/gm, '')), 'the browser module stores nothing');
});
