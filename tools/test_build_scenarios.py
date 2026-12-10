#!/usr/bin/env python3
"""Tests for tools/build_scenarios.py (new file, 1 December 2026, GNU GPL v3).

Builds a throw-away library in a temporary folder from an invented scenario and checks what the build publishes, what it refuses and
what it never lets through. Run:  python3 tools/test_build_scenarios.py
"""
import copy
import json
import os
import shutil
import struct
import sys
import tempfile
import unittest
import zlib

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import build_scenarios as B  # noqa: E402

REPO = os.path.dirname(HERE)


def png(w, h):
    """A minimal valid PNG (solid navy) of the given size."""
    raw = b''.join(b'\x00' + b'\x0b\x26\x41' * w for _ in range(h))
    def chunk(t, d):
        c = struct.pack('>I', len(d)) + t + d
        return c + struct.pack('>I', zlib.crc32(t + d) & 0xFFFFFFFF)
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw)) + chunk(b'IEND', b'')


def first(deck, typ, n=1, skip=0):
    return [e for e in deck['data'] if e['type'] == typ][skip:skip + n]


def card(e):
    return {'ref': e['image'].split('?')[0], 'name': e['name'].strip()}


def make_scenario():
    """An invented scenario that only uses Core V3.1 cards."""
    with open(os.path.join(B.APP, 'decks', 'CoreV3.1', 'carddb.json'), encoding='utf-8') as f:
        deck = json.load(f)
    ph = lambda typ: {'card': card(first(deck, typ)[0]), 'narrative': {'en': 'Secret narrative of ' + typ},
                      'findings': [{'procedure': card(first(deck, 'procedure')[0]), 'result': {'en': 'Secret finding'}, 'artifact': 'secret-log'}],
                      'on_fail': {'en': 'Secret failure text'}, 'hints': [{'en': 'Secret hint'}], 'mitre_attack': ['T1566']}
    procs = first(deck, 'procedure', 6)
    return {
        'schema_version': '0.2', 'id': 'test-scenario', 'version': '1.0',
        'meta': {'title': {'en': 'Test scenario'}, 'deck': 'CoreV3.1', 'languages': ['en'], 'classification': 'public', 'status': 'approved',
                 'provenance': {'derived_from_client': False, 'sanitised_by': 'Wildcard Group', 'approved_for_public_by': 'Someone', 'approved_on': '2026-12-01'},
                 'authors': ['Wildcard Group'], 'updated': '2026-12-01', 'license': 'CC BY-NC-SA 4.0', 'difficulty': 2, 'duration_minutes': 60},
        'presentation': {'teaser': {'en': 'A short teaser.'}, 'cover': 'covers/test-scenario.png', 'cover_alt': {'en': 'A test cover'}, 'accent': 'teal', 'order': 1},
        'scene': {'lead_in': {'en': 'Friday evening.'}, 'organisation': {'name': 'Testco (fictitious)'}, 'starting_situation': {'en': 'An alert.'},
                  'starting_condition': {'custom': {'title': {'en': 'Start'}, 'text': {'en': 'Start text'}, 'effect': {'en': 'Secret effect'}}}},
        'attack': {'initial': ph('initial'), 'pivot': ph('pivot'), 'c2': ph('c2'), 'persist': ph('persist')},
        'procedures': {'established': [card(e) for e in procs[:4]],
                       'excluded': [{'card': card(procs[4]), 'why': {'en': 'Not licensed.'}, 'response': {'en': 'Secret response'}}],
                       'rationale': {'en': 'Secret rationale'}},
        'artifacts': [{'id': 'secret-log', 'kind': 'log', 'title': {'en': 'Secret log'}, 'body': 'secret body', 'release': {'manual': True}}],
        'injects': [{'trigger': {'roll': 3}, 'content': {'custom': {'title': {'en': 'Secret inject'}, 'text': {'en': 'Secret inject text'}}}}],
        'debrief': {'key_lessons': [{'en': 'Secret lesson'}]},
        'facilitator': {'summary': {'en': 'Secret summary'}, 'ground_truth': {'en': 'Secret ground truth'}},
    }


class Lib:
    """A temporary library, output folder and schema folder."""
    def __init__(self, scenarios=None, denylist='clientname\nre:acme\\d+\n'):
        self.dir = tempfile.mkdtemp(prefix='bnb-lib-')
        for d in ('schema', 'scenarios', 'covers'):
            os.makedirs(os.path.join(self.dir, d))
        shutil.copy(os.path.join(REPO, 'schema', 'scenario.v0.2.json'), os.path.join(self.dir, 'schema', 'scenario.schema.v0.2.json'))
        if denylist is not None:
            with open(os.path.join(self.dir, 'denylist.txt'), 'w') as f:
                f.write('# private\n' + denylist)
        self.out = os.path.join(self.dir, 'out')
        self.schemas = os.path.join(self.dir, 'schemas-out')
        with open(os.path.join(self.dir, 'covers', 'test-scenario.png'), 'wb') as f:
            f.write(png(80, 60))
        for sc in (scenarios if scenarios is not None else [make_scenario()]):
            self.put(sc)
        self.log = []

    def put(self, sc, name=None):
        with open(os.path.join(self.dir, 'scenarios', (name or sc['id']) + '.json'), 'w', encoding='utf-8') as f:
            json.dump(sc, f)

    def build(self, **kw):
        self.log = []
        kw.setdefault('allow_missing_denylist', False)
        return B.build(self.dir, self.out, self.schemas, log=self.log.append, **kw)

    def read(self, rel):
        with open(os.path.join(self.out, rel), encoding='utf-8') as f:
            return json.load(f)

    def text(self):
        return '\n'.join(self.log)

    def cleanup(self):
        shutil.rmtree(self.dir, ignore_errors=True)


class BuildTests(unittest.TestCase):
    def lib(self, **kw):
        l = Lib(**kw)
        self.addCleanup(l.cleanup)
        return l

    def assertFails(self, lib, needle, **kw):
        n = lib.build(**kw)
        self.assertGreater(n, 0, lib.text())
        self.assertIn(needle, lib.text())
        self.assertFalse(os.path.exists(os.path.join(lib.out, 'index.json')), 'a failed build must write nothing')

    def test_publishes_picker_briefing_and_selection(self):
        l = self.lib()
        self.assertEqual(l.build(), 0, l.text())
        idx = l.read('index.json')
        self.assertEqual([s['id'] for s in idx['scenarios']], ['test-scenario'])
        self.assertEqual(idx['scenarios'][0]['public_file'], 'test-scenario.public.json')
        self.assertIn('CoreV3.1', idx['scenarios'][0]['compatible_decks'])
        pub = l.read('test-scenario.public.json')
        self.assertEqual(pub['format'], 'bnb-scenario-public')
        self.assertEqual(len(pub['selection']['established']), 4)
        self.assertTrue(os.path.isfile(os.path.join(l.out, 'covers', 'test-scenario.png')))
        # both schemas are written next to it
        self.assertTrue(os.path.isfile(os.path.join(l.schemas, 'scenario-public.v0.2.json')))

    def test_client_scenario_is_never_published(self):
        # a client scenario stays out, and one that says "public" while it has a client_ref stops the whole build
        sc = make_scenario()
        sc['meta']['classification'] = 'client'
        sc['meta'].setdefault('provenance', {})['client_ref'] = 'client-0001'
        l = self.lib(scenarios=[sc])
        self.assertEqual(l.build(), 0, l.text())
        self.assertEqual(l.read('index.json')['scenarios'], [])
        for where in ('meta', 'provenance'):
            sc2 = make_scenario()
            sc2['meta']['classification'] = 'public'
            target = sc2['meta'] if where == 'meta' else sc2['meta'].setdefault('provenance', {})
            target['client_ref'] = 'client-0001'
            l2 = self.lib(scenarios=[sc2])
            self.assertFails(l2, 'client_ref')
        sc3 = make_scenario()
        sc3['meta'].setdefault('provenance', {})['derived_from_client'] = True
        self.assertFails(self.lib(scenarios=[sc3]), 'derived from a client')

    def test_master_layer_never_in_public_file(self):
        l = self.lib()
        self.assertEqual(l.build(), 0, l.text())
        with open(os.path.join(l.out, "test-scenario.public.json"), encoding="utf-8") as fh:
            raw = fh.read()
        self.assertNotIn('Secret', raw)           # every master text in the fixture starts with "Secret"
        self.assertNotIn('secret', raw)
        for k in B.MASTER_KEYS:
            self.assertNotIn('"%s"' % k, raw, k)
        # the briefing is there
        self.assertIn('Friday evening.', raw)
        self.assertIn('Not licensed.', raw)

    def test_only_public_and_approved(self):
        drafts = []
        for cls, status in (('public', 'draft'), ('public', 'reviewed'), ('internal', 'approved'), ('client', 'approved')):
            sc = make_scenario()
            sc['id'] = 'x-%s-%s' % (cls, status)
            sc['meta']['classification'], sc['meta']['status'] = cls, status
            if cls == 'client':
                sc['meta']['provenance']['client_ref'] = 'C-001'
            drafts.append(sc)
        l = self.lib(scenarios=drafts)
        self.assertEqual(l.build(), 0, l.text())
        self.assertEqual(l.read('index.json')['scenarios'], [])
        self.assertEqual([f for f in os.listdir(l.out) if f.endswith('.public.json')], [])
        self.assertEqual(l.text().count('SKIP'), 4)

    def test_unfit_draft_does_not_fail_the_build(self):
        sc = make_scenario()
        sc['id'] = 'broken-draft'
        sc['meta']['status'] = 'draft'
        sc['attack']['pivot']['card']['ref'] = 'decks/Nowhere/x.png'
        l = self.lib(scenarios=[make_scenario(), sc])
        self.assertEqual(l.build(), 0, l.text())

    def test_card_not_in_deck(self):
        sc = make_scenario()
        sc['attack']['pivot']['card'] = {'ref': 'decks/CoreV3.1/DOES_NOT_EXIST.png', 'name': 'Nope'}
        l = self.lib(scenarios=[sc])
        self.assertFails(l, 'is not in the deck')

    def test_card_in_the_wrong_slot(self):
        sc = make_scenario()
        sc['attack']['pivot']['card'] = copy.deepcopy(sc['attack']['initial']['card'])
        l = self.lib(scenarios=[sc])
        self.assertFails(l, 'needs a pivot card')

    def test_established_and_excluded_overlap(self):
        sc = make_scenario()
        sc['procedures']['excluded'][0]['card'] = copy.deepcopy(sc['procedures']['established'][0])
        l = self.lib(scenarios=[sc])
        self.assertFails(l, 'is also an established procedure')

    def test_schema_error(self):
        sc = make_scenario()
        del sc['attack']['c2']['narrative']
        l = self.lib(scenarios=[sc])
        self.assertFails(l, 'is missing "narrative"')

    def test_briefing_must_be_complete_in_every_language(self):
        sc = make_scenario()
        sc['meta']['languages'] = ['en', 'nl']
        sc['meta']['title']['nl'] = 'Titel'
        sc['presentation']['teaser']['nl'] = 'Teaser'
        sc['presentation']['cover_alt']['nl'] = 'Alt'
        sc['scene']['lead_in']['nl'] = 'Inleiding'
        sc['scene']['starting_situation']['nl'] = 'Start'
        sc['scene']['starting_condition']['custom']['title']['nl'] = 'Start'
        sc['scene']['starting_condition']['custom']['text']['nl'] = 'Starttekst'
        sc['procedures']['excluded'][0]['why']['nl'] = 'Geen licentie.'
        # the master layer stays English, and a missing effect is no briefing text either
        l = self.lib(scenarios=[sc])
        self.assertEqual(l.build(), 0, l.text())
        # one briefing text without Dutch fails
        sc['scene']['organisation']['profile'] = {'en': 'Only English'}
        l2 = self.lib(scenarios=[sc])
        self.assertFails(l2, 'scene.organisation.profile has no text in "nl"')
        sc['scene']['organisation']['profile'] = {'en': 'a', 'nl': 'b'}
        sc['scene']['roles'] = [{'role': {'en': 'Analyst'}}]
        l3 = self.lib(scenarios=[sc])
        self.assertFails(l3, 'scene.roles[0].role has no text in "nl"')

    def test_missing_language(self):
        sc = make_scenario()
        sc['meta']['languages'] = ['en', 'nl']
        l = self.lib(scenarios=[sc])
        self.assertFails(l, 'has no text in "nl"')

    def test_denylist_builtin_vendor_name(self):
        sc = make_scenario()
        sc['debrief']['key_lessons'][0]['en'] = 'Buy Check Point Harmony.'
        l = self.lib(scenarios=[sc])
        self.assertFails(l, 'denylist')

    def test_checkpoint_as_an_ordinary_word_is_fine(self):
        sc = make_scenario()
        sc['debrief']['key_lessons'][0]['en'] = 'Add a decision checkpoint before the board call.'
        l = self.lib(scenarios=[sc])
        self.assertEqual(l.build(), 0, l.text())

    def test_denylist_private_client_name_in_master_layer(self):
        sc = make_scenario()
        sc['facilitator']['ground_truth']['en'] = 'This is what happened at ClientName last year.'
        l = self.lib(scenarios=[sc])
        self.assertFails(l, 'denylist')

    def test_denylist_private_regex(self):
        sc = make_scenario()
        sc['scene']['organisation']['name'] = 'ACME42 Ltd'
        l = self.lib(scenarios=[sc])
        self.assertFails(l, 'denylist')

    def test_denylist_internal_path(self):
        sc = make_scenario()
        sc['artifacts'][0]['body'] = 'saved to /Users/someone/Desktop/x'
        l = self.lib(scenarios=[sc])
        self.assertFails(l, 'denylist')

    def test_no_private_denylist_refuses(self):
        l = self.lib(denylist=None)
        with self.assertRaises(SystemExit):
            l.build()
        self.assertEqual(l.build(allow_missing_denylist=True), 0, l.text())
        self.assertIn('client names are NOT checked', l.text())

    def test_person_name_as_author(self):
        sc = make_scenario()
        sc['meta']['authors'] = ['Jane Doe']
        l = self.lib(scenarios=[sc])
        self.assertFails(l, 'no person names')

    def test_unapproved_by_nobody(self):
        sc = make_scenario()
        sc['meta']['provenance']['approved_for_public_by'] = ' '
        l = self.lib(scenarios=[sc])
        self.assertFails(l, 'approved_for_public_by')

    def test_client_ref_in_public(self):
        sc = make_scenario()
        sc['meta']['provenance']['client_ref'] = 'C-001'
        l = self.lib(scenarios=[sc])
        self.assertFails(l, 'client_ref')

    def test_cover_wrong_ratio_and_missing(self):
        l = self.lib()
        with open(os.path.join(l.dir, 'covers', 'test-scenario.png'), 'wb') as f:
            f.write(png(60, 60))
        self.assertFails(l, 'the cover is 4:3')
        os.remove(os.path.join(l.dir, 'covers', 'test-scenario.png'))
        self.assertFails(l, 'not found in the library')

    def test_unreadable_file_fails_closed(self):
        l = self.lib()
        with open(os.path.join(l.dir, 'scenarios', 'oops.json'), 'w') as f:
            f.write('{not json')
        self.assertFails(l, 'cannot read the file')

    def test_id_must_match_file_name(self):
        l = self.lib()
        os.rename(os.path.join(l.dir, 'scenarios', 'test-scenario.json'), os.path.join(l.dir, 'scenarios', 'other.json'))
        self.assertFails(l, 'does not match the file name')

    def test_sorted_by_order_then_id(self):
        a, b, c = make_scenario(), make_scenario(), make_scenario()
        a['id'], b['id'], c['id'] = 'b-second', 'a-first', 'c-third'
        a['presentation']['order'], b['presentation']['order'], c['presentation']['order'] = 1, 1, 0
        l = self.lib(scenarios=[a, b, c])
        self.assertEqual(l.build(), 0, l.text())
        self.assertEqual([s['id'] for s in l.read('index.json')['scenarios']], ['c-third', 'a-first', 'b-second'])

    def test_check_mode_and_stale_files(self):
        l = self.lib()
        self.assertEqual(l.build(check=True), 1)            # nothing built yet
        self.assertEqual(l.build(), 0, l.text())
        self.assertEqual(l.build(check=True), 0, l.text())  # up to date
        with open(os.path.join(l.out, 'old.public.json'), 'w') as f:
            f.write('{}')
        self.assertEqual(l.build(check=True), 1)            # a file the library no longer publishes
        self.assertEqual(l.build(), 0, l.text())            # a build removes it
        self.assertFalse(os.path.exists(os.path.join(l.out, 'old.public.json')))

    def test_schemas_stay_in_sync_with_the_repo(self):
        """The two schema files in the repo are what the build writes from the library schema."""
        with open(os.path.join(REPO, 'schema', 'scenario.v0.2.json'), encoding='utf-8') as f:
            full_text = f.read()
        pub = B.derive_public_schema(json.loads(full_text))
        with open(os.path.join(REPO, 'schema', 'scenario-public.v0.2.json'), encoding='utf-8') as f:
            self.assertEqual(f.read(), B.dumps(pub), 'run tools/build_scenarios.py to regenerate schema/scenario-public.v0.2.json')

    def test_js_and_python_validators_agree(self):
        """App/scenario-validate.js (the browser) and the Python checker give the same errors for the same files."""
        import subprocess
        if not shutil.which('node'):
            self.skipTest('node not found')
        with open(os.path.join(REPO, 'schema', 'scenario.v0.2.json'), encoding='utf-8') as f:
            full = json.load(f)
        pub_schema = B.derive_public_schema(full)
        base = make_scenario()
        pub = B.project_public(base, ['CoreV3.1'])

        def mut(doc, fn):
            d = copy.deepcopy(doc)
            fn(d)
            return d
        full_cases = [
            base,
            mut(base, lambda d: d['attack']['c2'].pop('narrative')),
            mut(base, lambda d: d.update(foo=1)),
            mut(base, lambda d: d['attack']['pivot']['card'].update(ref='decks/x"y/z.png')),
            mut(base, lambda d: d['meta'].update(title={'de': 'x'})),
            mut(base, lambda d: d['presentation']['teaser'].update(en='x' * 170)),
            mut(base, lambda d: d['procedures']['established'].pop()),
            mut(base, lambda d: d['injects'][0].update(content={'card': d['attack']['initial']['card'], 'custom': {'title': {'en': 'a'}, 'text': {'en': 'b'}}})),
            mut(base, lambda d: d['meta']['provenance'].update(derived_from_client=True)),
            mut(base, lambda d: d['meta'].update(updated='yesterday', difficulty=9, duration_minutes=5)),
            mut(base, lambda d: d.update(version='x')),
            mut(base, lambda d: d['meta'].update(languages=['en', 'en'])),
            mut(base, lambda d: d['artifacts'][0].update(release={})),
            mut(base, lambda d: d['meta'].update(classification='secret')),
        ]
        pub_cases = [
            pub,
            mut(pub, lambda d: d.update(attack={})),
            mut(pub, lambda d: d['selection'].update(addons={'pivot': [d['selection']['pivot']] * 3})),
            mut(pub, lambda d: d['selection']['established'].pop()),
            mut(pub, lambda d: d['scene'].update(starting_condition={'custom': {'title': {'en': 'a'}, 'text': {'en': 'b'}, 'effect': {'en': 'c'}}})),
            mut(pub, lambda d: d['selection']['initial'].update(ref='decks/../x.png')),
        ]
        cases = [(full, c) for c in full_cases] + [(pub_schema, c) for c in pub_cases]
        expected = [sorted(B.validate(s, c)) for s, c in cases]
        self.assertEqual(expected[0], [])
        self.assertTrue(any(expected[i] for i in range(1, len(full_cases))))
        js = ('const V=require(process.argv[1]);const fs=require("fs");const j=JSON.parse(fs.readFileSync(0,"utf8"));'
              'console.log(JSON.stringify(j.map(c=>V.validate(c[0],c[1]).map(e=>e.path+" "+e.msg).sort())));')
        out = subprocess.run(['node', '-e', js, os.path.join(B.APP, 'scenario-validate.js')],
                             input=json.dumps([[s, c] for s, c in cases]), capture_output=True, text=True, check=True).stdout
        got = json.loads(out)
        for i, (e, g) in enumerate(zip(expected, got)):
            self.assertEqual(e, g, 'case %d differs between Python and JavaScript' % i)

    def test_validator_on_hq_example(self):
        """The example of the library must stay valid against the schema (skipped when the library is not on this machine)."""
        path = os.path.join(B.DEFAULT_LIBRARY, 'scenarios', 'the-helpful-captcha.json')
        if not os.path.isfile(path):
            self.skipTest('library not found')
        with open(os.path.join(REPO, 'schema', 'scenario.v0.2.json'), encoding='utf-8') as f:
            schema = json.load(f)
        with open(path, encoding='utf-8') as f:
            self.assertEqual(B.validate(schema, json.load(f)), [])


if __name__ == '__main__':
    unittest.main(verbosity=1)
