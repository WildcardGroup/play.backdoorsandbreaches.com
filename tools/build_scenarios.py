#!/usr/bin/env python3
"""Build step for the scenario library of play.wildcardgroup.be (new file, 1 December 2026, GNU GPL v3).

Reads the private library (one JSON file per scenario, `scenarios/<id>.json`), checks every file, and publishes only what may be
public into the game's `App/scenarios/` folder:

    scenarios/index.json            what the picker shows (title, teaser, cover, deck, duration, level)
    scenarios/<id>.public.json      the briefing and the card selection of one scenario
    scenarios/covers/<id>.webp      the cover

The master layer (what each card means, findings per detection, injects, handouts, debrief, facilitator notes) never leaves the library.
Only files with classification "public" AND status "approved" are published. The build fails (and writes nothing) on a schema or lint error
in such a file, on a card that is not in the deck, and on a denylist hit (see below).

Denylist: a built-in list (competitor product names, internal path fragments, `client_ref`) plus the private list `<library>/denylist.txt`
(one term per line, `#` for comments, `re:` for a regular expression). Client names belong ONLY in that private file, never in this
public repository. Without that file the build refuses to run, unless you pass --no-private-denylist.

Usage (from the repository root):
    python3 tools/build_scenarios.py                       # library ../bnb-scenarios -> App/scenarios, schema/
    python3 tools/build_scenarios.py --check               # validate everything, write nothing, fail when the output is out of date
    python3 tools/build_scenarios.py --library DIR --out DIR --schema-dir DIR

Only the Python standard library is used. The checks are the same as in App/scenario-validate.js (the browser).
"""
import argparse
import copy
import json
import os
import re
import struct
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
APP = os.path.join(REPO, 'play.backdoorsandbreaches.com-Engine-V1', 'App')
# the private library is expected next to this repository (../bnb-scenarios); --library or BNB_SCENARIOS_LIBRARY say otherwise
DEFAULT_LIBRARY = os.environ.get('BNB_SCENARIOS_LIBRARY') or os.path.normpath(os.path.join(REPO, '..', 'bnb-scenarios'))

PHASES = ['initial', 'pivot', 'c2', 'persist']
DECKS = {'CoreV3.1': 'CoreV3.1', 'WildcardGroup': 'WildcardGroup', 'MegaWildcard': 'MegaWildcard'}
MAX_COVER_BYTES = 200 * 1024
# a card path may not climb out of its deck folder; the schema of the library allows ".." in the folder part
STRICT_REF = r'^decks/(?!\.)(?!.*\.\.)[A-Za-z0-9._-]+/[A-Za-z0-9_.-]+\.(png|jpg|webp)$'
PUBLIC_META_KEYS = ['title', 'subtitle', 'deck', 'languages', 'authors', 'updated', 'license', 'tags', 'service_line', 'threat_actor',
                    'difficulty', 'duration_minutes', 'players', 'audience', 'sector', 'exercise_objectives', 'frameworks']
# keys of the master layer: none of them may appear in a public file
MASTER_KEYS = {'narrative', 'findings', 'default_finding', 'on_fail', 'hints', 'mitre_attack', 'injects', 'artifacts', 'debrief',
               'facilitator', 'human_indicators', 'rationale', 'response', 'ground_truth', 'facilitator_note', 'effect',
               'provenance', 'classification', 'status', 'client_ref', 'attack', 'procedures'}
# Built-in denylist: product names of the vendor whose material this library does not carry, and internal path fragments.
# Case-sensitive on purpose: "checkpoint" is an ordinary word in incident response. Product names such as OneDrive and Windows paths
# are ordinary scenario text, so they are not listed. Client names go in <library>/denylist.txt.
BUILTIN_TERMS = ['discussion points for sales']
BUILTIN_PATTERNS = [r'\bCheck ?Point\b', r'\bCHECK ?POINT\b', r'\bCyberint\b', r'\bCYBERINT\b', r'\bOpen Garden\b', r'(?i)\bcheck ?point (software|harmony|quantum|infinity|exposure)',
                    r'/Users/', r'\b\d{2}_[A-Z]{4,}']


# ---- a small JSON Schema checker (same subset and messages as App/scenario-validate.js) -----------------------------------
def _type_of(v):
    if v is None:
        return 'null'
    if isinstance(v, bool):
        return 'boolean'
    if isinstance(v, int):
        return 'integer'
    if isinstance(v, float):
        return 'integer' if v == int(v) else 'number'
    if isinstance(v, str):
        return 'string'
    if isinstance(v, list):
        return 'array'
    return 'object'


def _type_ok(t, v):
    a = _type_of(v)
    return a == t or (t == 'number' and a == 'integer')


def _deref(root, ref):
    if not ref.startswith('#/'):
        raise ValueError('Unsupported $ref: ' + ref)
    node = root
    for part in ref[2:].split('/'):
        node = node[part.replace('~1', '/').replace('~0', '~')]
    return node


def _show(v):
    s = json.dumps(v, ensure_ascii=False, separators=(',', ':'))
    return s if len(s) <= 60 else s[:57] + '...'


def _check(root, s, v, path, errs):
    if len(errs) >= 60 or s is True or s is None:
        return
    if s is False:
        errs.append((path, 'is not allowed'))
        return

    def fail(msg):
        errs.append((path or '(file)', msg))

    if '$ref' in s:
        _check(root, _deref(root, s['$ref']), v, path, errs)
    if 'type' in s:
        types = s['type'] if isinstance(s['type'], list) else [s['type']]
        if not any(_type_ok(t, v) for t in types):
            fail('should be %s, not %s' % (' or '.join(types), _type_of(v)))
            return
    if 'const' in s and s['const'] != v:
        fail('should be ' + _show(s['const']))
    if 'enum' in s and v not in s['enum']:
        fail('should be one of %s, not %s' % (_show(s['enum']), _show(v)))
    t = _type_of(v)
    if t == 'string':
        if 'minLength' in s and len(v) < s['minLength']:
            fail('is too short (minimum %d characters)' % s['minLength'])
        if 'maxLength' in s and len(v) > s['maxLength']:
            fail('is too long (%d characters, maximum %d)' % (len(v), s['maxLength']))
        if 'pattern' in s and not re.search(s['pattern'], v):
            fail('has an invalid format: ' + _show(v))
        if s.get('format') == 'date' and not re.match(r'^\d{4}-\d{2}-\d{2}$', v):
            fail('should be a date (YYYY-MM-DD)')
    if t in ('integer', 'number'):
        if 'minimum' in s and v < s['minimum']:
            fail('should be at least %s' % s['minimum'])
        if 'maximum' in s and v > s['maximum']:
            fail('should be at most %s' % s['maximum'])
    if t == 'array':
        if 'minItems' in s and len(v) < s['minItems']:
            fail('needs at least %d items' % s['minItems'])
        if 'maxItems' in s and len(v) > s['maxItems']:
            fail('has more than %d items' % s['maxItems'])
        if s.get('uniqueItems'):
            seen = set()
            for it in v:
                k = json.dumps(it, sort_keys=True)
                if k in seen:
                    fail('has a duplicate item ' + _show(it))
                seen.add(k)
        if 'items' in s:
            for i, it in enumerate(v):
                _check(root, s['items'], it, '%s[%d]' % (path, i), errs)
    if t == 'object':
        keys = list(v.keys())
        if 'minProperties' in s and len(keys) < s['minProperties']:
            fail('needs at least %d property' % s['minProperties'])
        for k in s.get('required', []):
            if k not in v:
                fail('is missing "%s"' % k)
        pn = s.get('propertyNames')
        if pn and 'enum' in pn:
            for k in keys:
                if k not in pn['enum']:
                    fail('has an unknown key "%s" (allowed: %s)' % (k, ', '.join(pn['enum'])))
        props = s.get('properties', {})
        for k in keys:
            p = path + '.' + k if path else k
            if k in props:
                _check(root, props[k], v[k], p, errs)
            elif s.get('additionalProperties') is False:
                fail('has an unknown property "%s"' % k)
            elif isinstance(s.get('additionalProperties'), dict):
                _check(root, s['additionalProperties'], v[k], p, errs)
    for sub in s.get('allOf', []):
        _check(root, sub, v, path, errs)
    if 'oneOf' in s:
        n = 0
        for sub in s['oneOf']:
            e = []
            _check(root, sub, v, path, e)
            if not e:
                n += 1
        if n != 1:
            fail('does not match any of the allowed shapes' if n == 0 else 'matches more than one of the allowed shapes (use only one)')
    if 'if' in s:
        e = []
        _check(root, s['if'], v, path, e)
        if not e and 'then' in s:
            _check(root, s['then'], v, path, errs)
        elif e and 'else' in s:
            _check(root, s['else'], v, path, errs)


def validate(schema, data):
    errs = []
    _check(schema, schema, data, '', errs)
    return ['%s %s' % (p, m) for p, m in errs]


# ---- schemas ----------------------------------------------------------------------------------------------------------
def derive_public_schema(full):
    """The schema of a public file: the picker meta, the briefing (scene) and the card selection. Generated from the library schema."""
    defs_in = full['$defs']
    card = copy.deepcopy(defs_in['card'])
    card['properties']['ref']['pattern'] = STRICT_REF
    inject_content = copy.deepcopy(defs_in['inject_content'])
    inject_content['properties']['custom']['properties'].pop('effect', None)  # the effect is for the Incident Master
    defs = {'text': copy.deepcopy(defs_in['text']), 'short_text': copy.deepcopy(defs_in['short_text']),
            'card': card, 'inject_content': inject_content}
    fm = full['properties']['meta']['properties']
    meta = {'type': 'object', 'required': ['title', 'deck', 'languages', 'authors', 'updated', 'license'], 'additionalProperties': False,
            'properties': {k: copy.deepcopy(fm[k]) for k in PUBLIC_META_KEYS}}
    meta['properties']['compatible_decks'] = copy.deepcopy(fm['compatible_decks'])
    scene = copy.deepcopy(full['properties']['scene'])
    scene.pop('x-audience', None)
    pres = copy.deepcopy(full['properties']['presentation'])
    pres.pop('x-audience', None)
    cardref = {'$ref': '#/$defs/card'}
    sel = {'type': 'object', 'required': PHASES + ['established'], 'additionalProperties': False,
           'properties': {p: cardref for p in PHASES}}
    sel['properties']['addons'] = {'type': 'object', 'additionalProperties': False,
                                   'properties': {p: {'type': 'array', 'items': cardref, 'maxItems': 2} for p in PHASES}}
    sel['properties']['established'] = {'type': 'array', 'items': cardref, 'minItems': 4, 'maxItems': 4}
    sel['properties']['excluded'] = {'type': 'array', 'items': {'type': 'object', 'required': ['card'], 'additionalProperties': False,
                                     'properties': {'card': cardref, 'why': {'$ref': '#/$defs/text'}}}}
    sel['properties']['consultants'] = {'type': 'array', 'items': cardref}
    return {
        '$schema': full['$schema'],
        '$id': 'https://play.wildcardgroup.be/schema/scenario-public.v0.2.json',
        'title': 'Backdoors & Breaches scenario, public file',
        'description': 'What the public game site receives of a scenario: picker data, briefing and card selection. Generated by '
                       'tools/build_scenarios.py from scenario.v0.2.json. Do not edit. The master layer is not part of it.',
        'type': 'object',
        'required': ['schema_version', 'format', 'id', 'version', 'meta', 'presentation', 'scene', 'selection'],
        'additionalProperties': False,
        'properties': {
            'schema_version': {'const': '0.2'},
            'format': {'const': 'bnb-scenario-public'},
            'id': copy.deepcopy(full['properties']['id']),
            'version': copy.deepcopy(full['properties']['version']),
            'meta': meta, 'presentation': pres, 'scene': scene, 'selection': sel,
        },
        '$defs': defs,
    }


# ---- decks ------------------------------------------------------------------------------------------------------------
def load_decks():
    decks = {}
    for key, folder in DECKS.items():
        path = os.path.join(APP, 'decks', folder, 'carddb.json')
        with open(path, encoding='utf-8') as f:
            data = json.load(f)
        idx = {}
        for e in data['data']:
            k = e['image'].split('?')[0]
            idx.setdefault(k, e)
        decks[key] = idx
    return decks


def iter_cards(sc):
    """Every card reference of a scenario with the type its slot needs: (path, card, type)."""
    out = []
    a = sc['attack']
    for p in PHASES:
        out.append(('attack.%s.card' % p, a[p]['card'], p))
        for i, ph in enumerate((a.get('addons') or {}).get(p, [])):
            out.append(('attack.addons.%s[%d].card' % (p, i), ph['card'], p))
        for base, ph in [('attack.%s' % p, a[p])] + [('attack.addons.%s[%d]' % (p, i), x) for i, x in enumerate((a.get('addons') or {}).get(p, []))]:
            for j, f in enumerate(ph.get('findings', [])):
                out.append(('%s.findings[%d].procedure' % (base, j), f['procedure'], 'procedure'))
    pr = sc['procedures']
    for i, c in enumerate(pr['established']):
        out.append(('procedures.established[%d]' % i, c, 'procedure'))
    for i, x in enumerate(pr.get('excluded', [])):
        out.append(('procedures.excluded[%d].card' % i, x['card'], 'procedure'))
    for i, c in enumerate(sc.get('consultants', [])):
        out.append(('consultants[%d]' % i, c, 'consultant'))
    stc = sc['scene'].get('starting_condition')
    if stc and 'card' in stc:
        out.append(('scene.starting_condition.card', stc['card'], 'inject'))
    for i, inj in enumerate(sc.get('injects', [])):
        if 'card' in inj['content']:
            out.append(('injects[%d].content.card' % i, inj['content']['card'], 'inject'))
        if 'on_procedure' in inj['trigger']:
            out.append(('injects[%d].trigger.on_procedure' % i, inj['trigger']['on_procedure'], 'procedure'))
    for i, art in enumerate(sc.get('artifacts', [])):
        if 'on_procedure' in art['release']:
            out.append(('artifacts[%d].release.on_procedure' % i, art['release']['on_procedure'], 'procedure'))
    return out


# ---- lint ------------------------------------------------------------------------------------------------------------
def image_size(path):
    with open(path, 'rb') as f:
        b = f.read(64)
    if b[:8] == b'\x89PNG\r\n\x1a\n':
        return struct.unpack('>II', b[16:24])
    if b[:4] == b'RIFF' and b[8:12] == b'WEBP':
        kind = b[12:16]
        if kind == b'VP8 ':
            return struct.unpack('<HH', b[26:30])[0] & 0x3FFF, struct.unpack('<HH', b[26:30])[1] & 0x3FFF
        if kind == b'VP8L':
            bits = struct.unpack('<I', b[21:25])[0]
            return (bits & 0x3FFF) + 1, ((bits >> 14) & 0x3FFF) + 1
        if kind == b'VP8X':
            return 1 + int.from_bytes(b[24:27], 'little'), 1 + int.from_bytes(b[27:30], 'little')
    return None


def phases_of(sc):
    a = sc['attack']
    for p in PHASES:
        yield 'attack.' + p, a[p]
        for i, ph in enumerate((a.get('addons') or {}).get(p, [])):
            yield 'attack.addons.%s[%d]' % (p, i), ph


def is_text(node):
    """A localised text object: only language keys."""
    return isinstance(node, dict) and bool(node) and set(node) <= {'nl', 'en', 'fr'}


def collect_texts(node, path, out):
    if is_text(node):
        out.append((path, node))
    elif isinstance(node, dict):
        for k, v in node.items():
            collect_texts(v, path + '.' + k if path else k, out)
    elif isinstance(node, list):
        for i, v in enumerate(node):
            collect_texts(v, '%s[%d]' % (path, i), out)


def briefing_texts(sc):
    """Every localised text that reaches the picker, the briefing panel or the public file."""
    out = []
    meta = sc['meta']
    for k in ('title', 'subtitle', 'exercise_objectives'):
        if k in meta:
            collect_texts(meta[k], 'meta.' + k, out)
    collect_texts(sc['presentation'], 'presentation', out)
    scene = copy.deepcopy(sc['scene'])
    stc = scene.get('starting_condition')
    if stc and 'custom' in stc:
        stc['custom'].pop('effect', None)          # the effect is for the Incident Master
    collect_texts(scene, 'scene', out)
    for i, x in enumerate(sc['procedures'].get('excluded', [])):
        if 'why' in x:
            collect_texts(x['why'], 'procedures.excluded[%d].why' % i, out)
    return out


def lint(sc, decks, library):
    """Returns (errors, warnings, compatible_decks) for one scenario that already passed the schema."""
    errors, warnings = [], []
    meta = sc['meta']
    langs = meta['languages']

    # The briefing is what players and the picker show: every text of it must exist in every language of meta.languages.
    # The master layer (narratives, findings, injects, handouts, debrief, notes) may stay in one language: the game falls back to English.
    for path, obj in briefing_texts(sc):
        for lang in langs:
            if not obj.get(lang):
                errors.append('%s has no text in "%s" (meta.languages lists it)' % (path, lang))

    # cards: every deck in which all references resolve, with the right type
    refs = iter_cards(sc)
    compatible = []
    for key, idx in decks.items():
        ok = True
        for _, card, typ in refs:
            hit = idx.get(card['ref'])
            if not hit or hit['type'] != typ:
                ok = False
                break
        if ok:
            compatible.append(key)
    if meta['deck'] not in compatible:
        for path, card, typ in refs:
            hit = decks[meta['deck']].get(card['ref'])
            if not hit:
                errors.append('%s: card "%s" (%s) is not in the deck %s' % (path, card['name'], card['ref'], meta['deck']))
            elif hit['type'] != typ:
                errors.append('%s: card "%s" is a %s card but this place needs a %s card' % (path, card['name'], hit['type'], typ))
    else:
        for path, card, typ in refs:
            hit = decks[meta['deck']][card['ref']]
            if hit['name'].strip().lower() != card['name'].strip().lower():
                warnings.append('%s: the file says "%s", the deck calls this card "%s"' % (path, card['name'], hit['name'].strip()))
    for path, card, _ in refs:
        if '..' in card['ref']:
            errors.append('%s: path with ".."' % path)

    est = {c['ref'] for c in sc['procedures']['established']}
    for i, x in enumerate(sc['procedures'].get('excluded', [])):
        if x['card']['ref'] in est:
            errors.append('procedures.excluded[%d] is also an established procedure' % i)

    ids = [a['id'] for a in sc.get('artifacts', [])]
    for i in {x for x in ids if ids.count(x) > 1}:
        errors.append('artifacts: id "%s" is used twice' % i)
    for path, ph in phases_of(sc):
        for j, f in enumerate(ph.get('findings', [])):
            if 'artifact' in f and f['artifact'] not in ids:
                errors.append('%s.findings[%d].artifact: unknown artifact "%s"' % (path, j, f['artifact']))

    # cover
    cover = sc['presentation']['cover']
    cpath = os.path.join(library, cover)
    if not os.path.isfile(cpath):
        errors.append('presentation.cover: file %s not found in the library' % cover)
    else:
        if os.path.getsize(cpath) > MAX_COVER_BYTES:
            errors.append('presentation.cover: %s is %d KB, the maximum is 200 KB' % (cover, os.path.getsize(cpath) // 1024))
        size = image_size(cpath)
        if not size:
            warnings.append('presentation.cover: could not read the image size of %s' % cover)
        elif abs(size[0] / size[1] - 4 / 3) > 0.03:
            errors.append('presentation.cover: %s is %dx%d, the cover is 4:3' % (cover, size[0], size[1]))

    fac = sc.get('facilitator') or {}
    if fac.get('agenda') and meta.get('duration_minutes'):
        total = sum(a['minutes'] for a in fac['agenda'])
        if total != meta['duration_minutes']:
            warnings.append('facilitator.agenda adds up to %d minutes, meta.duration_minutes is %d' % (total, meta['duration_minutes']))
    return errors, warnings, compatible


def public_gate(sc):
    """Extra rules for a file that will be published."""
    errors = []
    if sc['meta']['authors'] != ['Wildcard Group']:
        errors.append('meta.authors must be ["Wildcard Group"] in a public file (no person names)')
    prov = sc['meta'].get('provenance', {})
    if 'client_ref' in prov:
        errors.append('meta.provenance.client_ref is set: a public scenario is not derived from a client')
    if not str(prov.get('approved_for_public_by', '')).strip():
        errors.append('meta.provenance.approved_for_public_by is empty: someone has to approve the scenario for publication')
    return errors


# ---- denylist ---------------------------------------------------------------------------------------------------------
def load_denylist(library, allow_missing):
    terms, patterns = list(BUILTIN_TERMS), [re.compile(p) for p in BUILTIN_PATTERNS]
    path = os.path.join(library, 'denylist.txt')
    if not os.path.isfile(path):
        if not allow_missing:
            raise SystemExit('No %s. Client names must be listed there (one per line) before anything can be published. '
                             'Create it, or run with --no-private-denylist to publish without a check for client names.' % path)
        return terms, patterns, False
    with open(path, encoding='utf-8') as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith('#'):
                continue
            if line.startswith('re:'):
                patterns.append(re.compile(line[3:].strip(), re.I))
            else:
                terms.append(line.lower())
    return terms, patterns, True


def strings_of(node, out):
    if isinstance(node, dict):
        for k, v in node.items():
            out.append(k)
            strings_of(v, out)
    elif isinstance(node, list):
        for v in node:
            strings_of(v, out)
    elif isinstance(node, str):
        out.append(node)
    return out


def denylist_hits(node, terms, patterns):
    hits = []
    for s in strings_of(node, []):
        low = s.lower()
        for t in terms:
            if t in low:
                hits.append('"%s" in "%s"' % (t, s[:60]))
        for p in patterns:
            if p.search(s):
                hits.append('pattern %s in "%s"' % (p.pattern, s[:60]))
    return hits


def find_keys(node, keys, path=''):
    found = []
    if isinstance(node, dict):
        for k, v in node.items():
            if k in keys:
                found.append(path + '.' + k if path else k)
            found += find_keys(v, keys, path + '.' + k if path else k)
    elif isinstance(node, list):
        for i, v in enumerate(node):
            found += find_keys(v, keys, '%s[%d]' % (path, i))
    return found


# ---- projection ---------------------------------------------------------------------------------------------------------
def project_public(sc, compatible):
    meta = {k: copy.deepcopy(sc['meta'][k]) for k in PUBLIC_META_KEYS if k in sc['meta']}
    meta['compatible_decks'] = compatible
    scene = copy.deepcopy(sc['scene'])
    stc = scene.get('starting_condition')
    if stc and 'custom' in stc:
        stc['custom'].pop('effect', None)
    a = sc['attack']
    sel = {p: copy.deepcopy(a[p]['card']) for p in PHASES}
    addons = {p: [copy.deepcopy(x['card']) for x in lst] for p, lst in (a.get('addons') or {}).items() if lst}
    if addons:
        sel['addons'] = addons
    sel['established'] = copy.deepcopy(sc['procedures']['established'])
    excl = []
    for x in sc['procedures'].get('excluded', []):
        e = {'card': copy.deepcopy(x['card'])}
        if 'why' in x:
            e['why'] = copy.deepcopy(x['why'])
        excl.append(e)
    if excl:
        sel['excluded'] = excl
    if sc.get('consultants'):
        sel['consultants'] = copy.deepcopy(sc['consultants'])
    return {'schema_version': '0.2', 'format': 'bnb-scenario-public', 'id': sc['id'], 'version': sc['version'], 'meta': meta,
            'presentation': copy.deepcopy(sc['presentation']), 'scene': scene, 'selection': sel}


def index_entry(sc, compatible):
    m, p = sc['meta'], sc['presentation']
    e = {'id': sc['id'], 'version': sc['version'], 'public_file': sc['id'] + '.public.json', 'title': m['title'], 'teaser': p['teaser'],
         'cover': p['cover'], 'cover_alt': p['cover_alt'], 'accent': p.get('accent', 'teal'), 'order': p.get('order', 100),
         'deck': m['deck'], 'compatible_decks': compatible, 'languages': m['languages']}
    for k in ('subtitle', 'duration_minutes', 'difficulty', 'tags', 'players', 'audience', 'threat_actor', 'service_line'):
        if k in m:
            e[k] = m[k]
    return e


def dumps(obj):
    return json.dumps(obj, indent=2, ensure_ascii=False) + '\n'


# ---- main -------------------------------------------------------------------------------------------------------------
def build(library, out, schema_dir, check=False, allow_missing_denylist=False, log=print):
    """Returns the number of errors. Writes nothing when there are errors or when check is True."""
    errors = []

    def err(msg):
        errors.append(msg)
        log('ERROR  ' + msg)

    schema_path = os.path.join(library, 'schema', 'scenario.schema.v0.2.json')
    with open(schema_path, encoding='utf-8') as f:
        full_text = f.read()
    full = json.loads(full_text)
    public_schema = derive_public_schema(full)
    decks = load_decks()
    terms, patterns, private = load_denylist(library, allow_missing_denylist)
    if not private:
        log('NOTE   no private denylist: client names are NOT checked')

    outputs = {}   # relative path -> bytes
    entries, skipped = [], []
    src_dir = os.path.join(library, 'scenarios')
    names = sorted(n for n in os.listdir(src_dir) if n.endswith('.json'))
    for name in names:
        fpath = os.path.join(src_dir, name)
        try:
            with open(fpath, encoding='utf-8') as f:
                sc = json.load(f)
        except Exception as e:
            err('%s: cannot read the file (%s). Fail closed: a file that cannot be read cannot be cleared.' % (name, e))
            continue
        meta = sc.get('meta', {}) if isinstance(sc, dict) else {}
        cls, status = meta.get('classification'), meta.get('status')
        # A scenario that belongs to a client can never be public, whatever its label says. A client_ref together with
        # classification "public" is a contradiction: stop the whole build instead of guessing which one is right.
        prov = meta.get('provenance') if isinstance(meta.get('provenance'), dict) else {}
        has_client = any(str(v.get('client_ref', '')).strip() or v.get('derived_from_client') is True for v in (meta, prov))
        if has_client and cls == 'public':
            err('%s: has a client_ref or is derived from a client, but classification is "public". Client scenarios are never published; set classification "client".' % name)
            continue
        if cls != 'public' or status != 'approved':
            skipped.append((name, 'classification=%s, status=%s' % (cls, status)))
            continue
        label = name
        n0 = len(errors)
        for e in validate(full, sc):
            err('%s: %s' % (label, e))
        if sc.get('id') != name[:-5]:
            err('%s: id "%s" does not match the file name' % (label, sc.get('id')))
        if len(errors) > n0:
            continue
        for e in public_gate(sc):
            err('%s: %s' % (label, e))
        lerr, lwarn, compatible = lint(sc, decks, library)
        for e in lerr:
            err('%s: %s' % (label, e))
        for w in lwarn:
            log('WARN   %s: %s' % (label, w))
        for h in denylist_hits(sc, terms, patterns):
            err('%s: denylist: %s' % (label, h))
        if len(errors) > n0:
            continue
        pub = project_public(sc, compatible)
        for e in validate(public_schema, pub):
            err('%s: public file: %s' % (label, e))
        for k in find_keys(pub, MASTER_KEYS):
            err('%s: public file contains the master key "%s"' % (label, k))
        for h in denylist_hits(pub, terms, patterns):
            err('%s: public file: denylist: %s' % (label, h))
        if len(errors) > n0:
            continue
        outputs[sc['id'] + '.public.json'] = dumps(pub).encode('utf-8')
        with open(os.path.join(library, sc['presentation']['cover']), 'rb') as f:
            outputs[sc['presentation']['cover']] = f.read()
        entries.append(index_entry(sc, compatible))
        log('OK     %s (%s, compatible with %s)' % (label, meta['deck'], ', '.join(compatible)))

    for name, why in skipped:
        log('SKIP   %s (%s)' % (name, why))
    ids = [e['id'] for e in entries]
    if len(ids) != len(set(ids)):
        err('two scenarios have the same id')
    entries.sort(key=lambda e: (e['order'], e['id']))
    outputs['index.json'] = dumps({'schema_version': '0.2', 'count': len(entries), 'scenarios': entries}).encode('utf-8')
    schemas = {'scenario.v0.2.json': full_text.encode('utf-8'), 'scenario-public.v0.2.json': dumps(public_schema).encode('utf-8')}

    if errors:
        log('\n%d error(s). Nothing was written.' % len(errors))
        return len(errors)

    def current(path):
        try:
            with open(path, 'rb') as f:
                return f.read()
        except OSError:
            return None

    if check:
        stale = [rel for rel, data in outputs.items() if current(os.path.join(out, rel)) != data]
        stale += ['schema/' + rel for rel, data in schemas.items() if current(os.path.join(schema_dir, rel)) != data]
        managed = set(outputs)
        for root_, _, files in os.walk(out):
            for fn in files:
                rel = os.path.relpath(os.path.join(root_, fn), out)
                # anything the build did not make is reported, not only a public file or a cover: a full scenario that
                # was copied here by hand must not go unseen
                if rel not in managed and fn not in ('README.md', '.gitkeep'):
                    stale.append(rel + ' (not made by the build)')
        if stale:
            log('OUT OF DATE: ' + ', '.join(stale))
            return 1
        log('Up to date: %d scenario(s).' % len(entries))
        return 0

    os.makedirs(os.path.join(out, 'covers'), exist_ok=True)
    os.makedirs(schema_dir, exist_ok=True)
    for rel, data in outputs.items():
        os.makedirs(os.path.dirname(os.path.join(out, rel)), exist_ok=True)
        with open(os.path.join(out, rel), 'wb') as f:
            f.write(data)
    for rel, data in schemas.items():
        with open(os.path.join(schema_dir, rel), 'wb') as f:
            f.write(data)
    for root_, _, files in os.walk(out):          # remove what the library no longer publishes
        for fn in files:
            rel = os.path.relpath(os.path.join(root_, fn), out)
            if rel not in outputs and (rel.endswith('.public.json') or rel.startswith('covers' + os.sep)) and fn != '.gitkeep':
                os.remove(os.path.join(root_, fn))
                log('REMOVE %s' % rel)
    log('\nPublished %d scenario(s) to %s' % (len(entries), out))
    return 0


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--library', default=DEFAULT_LIBRARY, help='the private scenario library (default: %(default)s)')
    ap.add_argument('--out', default=os.path.join(APP, 'scenarios'), help='output folder (default: App/scenarios)')
    ap.add_argument('--schema-dir', default=os.path.join(REPO, 'schema'), help='where the two schemas are written (default: schema/)')
    ap.add_argument('--check', action='store_true', help='validate only; fail when the output folder is out of date')
    ap.add_argument('--no-private-denylist', action='store_true', help='run without <library>/denylist.txt (client names are not checked)')
    a = ap.parse_args(argv)
    return 1 if build(a.library, a.out, a.schema_dir, a.check, a.no_private_denylist) else 0


if __name__ == '__main__':
    sys.exit(main())
