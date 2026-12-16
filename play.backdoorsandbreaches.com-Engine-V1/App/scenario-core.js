// Scenario loader for the Wildcard Group edition (new file, 1 December 2026, GNU GPL v3).
//
// Loads a pre-designed scenario (schema/scenario.v0.2.json) into the game: the four attack cards, the four established
// detections, an optional starting condition and add-on cards. It also keeps the state the Incident Master panel
// (scenario-ui.js) needs: which cards are revealed, how many rolls were made, which planned injects are due, which
// handouts are released.
//
// Rules this file keeps (see MODIFICATIONS.md, item 31):
// - Cards are looked up in the deck data (cardData.data) by their image path without the "?v=" token, never in the
//   engine's pools, because the pools drop every card whose name occurred before (28 cards in the MEGA deck).
// - The card type must match the slot (initial, pivot, c2, persist, procedure, inject, consultant).
// - All text is plain text: it is set with textContent (a small **bold** parser builds <strong> nodes). A scenario file is
//   untrusted input, also the one that comes out of the team bundle. Nothing is uploaded and nothing is stored.
// - The loader runs after rando(), because rando() clears the add-on cards.
(function (root) {
  'use strict';

  var VERSION = '20261201';
  var PHASES = ['initial', 'pivot', 'c2', 'persist'];
  var PHASE_NAMES = { initial: 'Initial Compromise', pivot: 'Pivot & Escalate', c2: 'C2 & Exfil', persist: 'Persistence' };
  var DECK_NAMES = { 'CoreV3.1': 'Core V3.1', 'WildcardGroup': 'Core V3.1 + Wildcard Group expansion', 'MegaWildcard': 'The MEGA Deck + Wildcard Group expansion' };
  // main cards of the engine: front (inita..) is a back image, a/b/c/d the face and dma..dmd the solution panel
  var SLOT = { initial: ['a', 'dma'], pivot: ['b', 'dmb'], c2: ['c', 'dmc'], persist: ['d', 'dmd'] };
  // add-on rows of the engine (card-script.js): container, id prefix of the cards, custom add function
  var ADDON = {
    initial: { row: 'addIC', prefix: 'ic_', fn: 'addICCustom' },
    pivot: { row: 'addPE', prefix: 'pe_', fn: 'addPECustom' },
    c2: { row: 'addCE', prefix: 'ce_', fn: 'addCECustom' },
    persist: { row: 'addPER', prefix: 'per_', fn: 'addPERCustom' }
  };
  var LB_NAME = { initial: 'initial', pivot: 'pivot', c2: 'c2', persist: 'persist', procedure: 'procedure', inject: 'inject', consultant: 'consultant' };
  var LANG_KEY = 'bbScenarioLang';

  var S;
  var listeners = [];
  var schemaPromise = null;
  var origs = {};

  function fresh() {
    return { active: false, model: null, resolved: null, source: '', lang: 'en', now: {}, ever: {}, rollCount: 0, used: {},
             found: {}, injects: [], artifacts: [], shown: null, present: false };
  }
  S = fresh();

  function on(fn) { listeners.push(fn); }
  function emit(type, detail) {
    listeners.slice().forEach(function (fn) { try { fn(type, detail || {}); } catch (e) { console.error(e); } });
  }
  function byId(id) { return document.getElementById(id); }
  function empty(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }
  function stripQ(p) { return String(p || '').split('?')[0]; }
  function norm(s) { return String(s || '').trim().toLowerCase(); }
  function currentDeck() { return (typeof selecteddeck !== 'undefined' && selecteddeck) ? selecteddeck : 'CoreV3.1'; }

  // ---- text -----------------------------------------------------------------------------------------------------
  // Fallback: requested language, then en, then the first language of the scenario, then any key.
  function pickIn(obj, lang, langList) {
    if (!obj || typeof obj !== 'object') return { text: '', fb: false, lang: '' };
    var langs = [lang, 'en'].concat(langList || []).concat(Object.keys(obj));
    for (var i = 0; i < langs.length; i++) {
      var v = obj[langs[i]];
      if (typeof v === 'string' && v) return { text: v, fb: langs[i] !== lang, lang: langs[i] };
    }
    return { text: '', fb: false, lang: '' };
  }
  function pick(obj) {
    return pickIn(obj, S.lang, S.model && S.model.meta && S.model.meta.languages);
  }
  function text(obj) { return pick(obj).text; }

  // **bold** and nothing else; everything is added as text nodes
  function rich(parent, str) {
    var re = /\*\*([^*][\s\S]*?)\*\*/g, last = 0, m;
    str = String(str || '');
    while ((m = re.exec(str))) {
      if (m.index > last) parent.appendChild(document.createTextNode(str.slice(last, m.index)));
      var b = document.createElement('strong');
      b.textContent = m[1];
      parent.appendChild(b);
      last = re.lastIndex;
    }
    if (last < str.length) parent.appendChild(document.createTextNode(str.slice(last)));
    return parent;
  }

  // the language a visitor sees first: the stored choice, else the browser language, else English
  function defaultLang(langs) {
    langs = langs && langs.length ? langs : ['en'];
    var want = null;
    try { want = localStorage.getItem(LANG_KEY); } catch (e) {}
    if (!want || langs.indexOf(want) < 0) {
      var nav = String((navigator.language || 'en')).slice(0, 2).toLowerCase();
      want = langs.indexOf(nav) >= 0 ? nav : (langs.indexOf('en') >= 0 ? 'en' : langs[0]);
    }
    return want;
  }
  function pickLang(model) { return defaultLang(model.meta.languages); }
  function setLang(lang) {
    S.lang = lang;
    try { localStorage.setItem(LANG_KEY, lang); } catch (e) {}
    if (S.active) renderStart();
    emit('lang');
  }

  // ---- schemas and validation -------------------------------------------------------------------------------------
  function fetchJSON(url) {
    return fetch(url, { cache: 'no-cache' }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status + ' for ' + url);
      return r.json();
    });
  }
  function loadSchemas() {
    if (!schemaPromise) {
      schemaPromise = Promise.all([
        fetchJSON('../../schema/scenario.v0.2.json?v=' + VERSION),
        fetchJSON('../../schema/scenario-public.v0.2.json?v=' + VERSION)
      ]).then(function (r) { return { full: r[0], pub: r[1] }; });
      schemaPromise.catch(function () { schemaPromise = null; });
    }
    return schemaPromise;
  }
  function validateScenario(json) {
    if (!json || typeof json !== 'object' || Array.isArray(json)) {
      return Promise.resolve({ kind: 'full', errors: [{ path: '(file)', msg: 'is not a scenario (a JSON object is expected)' }] });
    }
    return loadSchemas().then(function (sch) {
      var kind = json.format === 'bnb-scenario-public' ? 'public' : 'full';
      return { kind: kind, errors: root.BBSchema.validate(kind === 'public' ? sch.pub : sch.full, json) };
    });
  }

  // ---- model ----------------------------------------------------------------------------------------------------
  // One shape for both files. kind 'full' is the master file of the private library (or a client scenario); kind 'public'
  // is what tools/build_scenarios.py publishes (briefing and card selection only, master === null).
  function buildModel(json, kind) {
    var m = { kind: kind, id: json.id, version: json.version, meta: json.meta, presentation: json.presentation,
              scene: json.scene || {}, master: null,
              sel: { addons: {}, established: [], excluded: [], consultants: [] } };
    if (kind === 'public') {
      var s = json.selection;
      PHASES.forEach(function (p) { m.sel[p] = s[p]; });
      m.sel.addons = s.addons || {};
      m.sel.established = s.established || [];
      m.sel.excluded = (s.excluded || []).map(function (x) { return { card: x.card, why: x.why }; });
      m.sel.consultants = s.consultants || [];
    } else {
      var a = json.attack;
      PHASES.forEach(function (p) { m.sel[p] = a[p].card; });
      PHASES.forEach(function (p) {
        var list = a.addons && a.addons[p];
        if (list && list.length) m.sel.addons[p] = list.map(function (x) { return x.card; });
      });
      m.sel.established = json.procedures.established;
      m.sel.excluded = (json.procedures.excluded || []).map(function (x) { return { card: x.card, why: x.why, response: x.response }; });
      m.sel.consultants = json.consultants || [];
      m.master = { attack: a, rationale: json.procedures.rationale, injects: json.injects || [], artifacts: json.artifacts || [],
                   humanIndicators: json.human_indicators || [], debrief: json.debrief || null, facilitator: json.facilitator || null };
    }
    return m;
  }

  // ---- card lookup ----------------------------------------------------------------------------------------------
  function deckIndex() {
    var idx = {};
    ((root.cardData && root.cardData.data) || []).forEach(function (e, i) {
      var k = stripQ(e.image);
      if (!idx[k]) idx[k] = { entry: e, n: i + 1 };
    });
    return idx;
  }

  // every card the scenario needs, with the type its slot demands
  function requirements(model) {
    var reqs = [];
    function req(card, type, path) { if (card) reqs.push({ card: card, type: type, path: path }); }
    PHASES.forEach(function (p) {
      req(model.sel[p], p, 'attack.' + p + '.card');
      (model.sel.addons[p] || []).forEach(function (c, i) { req(c, p, 'attack.addons.' + p + '[' + i + '].card'); });
    });
    model.sel.established.forEach(function (c, i) { req(c, 'procedure', 'procedures.established[' + i + ']'); });
    model.sel.excluded.forEach(function (x, i) { req(x.card, 'procedure', 'procedures.excluded[' + i + '].card'); });
    model.sel.consultants.forEach(function (c, i) { req(c, 'consultant', 'consultants[' + i + ']'); });
    var sc = model.scene.starting_condition;
    if (sc && sc.card) req(sc.card, 'inject', 'scene.starting_condition.card');
    if (model.master) {
      var A = model.master.attack;
      var allPhases = [];
      PHASES.forEach(function (p) {
        allPhases.push([A[p], 'attack.' + p]);
        ((A.addons && A.addons[p]) || []).forEach(function (ph, i) { allPhases.push([ph, 'attack.addons.' + p + '[' + i + ']']); });
      });
      allPhases.forEach(function (pp) {
        (pp[0].findings || []).forEach(function (f, i) { req(f.procedure, 'procedure', pp[1] + '.findings[' + i + '].procedure'); });
      });
      model.master.injects.forEach(function (inj, i) {
        if (inj.content && inj.content.card) req(inj.content.card, 'inject', 'injects[' + i + '].content.card');
        if (inj.trigger && inj.trigger.on_procedure) req(inj.trigger.on_procedure, 'procedure', 'injects[' + i + '].trigger.on_procedure');
      });
      model.master.artifacts.forEach(function (a, i) {
        if (a.release && a.release.on_procedure) req(a.release.on_procedure, 'procedure', 'artifacts[' + i + '].release.on_procedure');
      });
    }
    return reqs;
  }

  // Checks that need no deck: overlaps, references between parts of the file
  function logicChecks(model) {
    var errs = [];
    var est = {};
    model.sel.established.forEach(function (c) { est[stripQ(c.ref)] = true; });
    model.sel.excluded.forEach(function (x, i) {
      if (est[stripQ(x.card.ref)]) errs.push({ path: 'procedures.excluded[' + i + ']', msg: 'is also an established procedure' });
    });
    requirements(model).forEach(function (r) {
      if (r.card.ref.indexOf('..') >= 0) errs.push({ path: r.path, msg: 'has a path with ".."' });
    });
    if (model.master) {
      var ids = {};
      model.master.artifacts.forEach(function (a, i) {
        if (ids[a.id]) errs.push({ path: 'artifacts[' + i + '].id', msg: 'is used twice: "' + a.id + '"' });
        ids[a.id] = true;
      });
      var A = model.master.attack;
      PHASES.forEach(function (p) {
        (A[p].findings || []).forEach(function (f, i) {
          if (f.artifact && !ids[f.artifact]) errs.push({ path: 'attack.' + p + '.findings[' + i + '].artifact', msg: 'refers to an unknown artifact "' + f.artifact + '"' });
        });
      });
    }
    return errs;
  }

  // Looks every card up in the loaded deck. No DOM changes.
  function resolve(model) {
    var idx = deckIndex();
    var errors = logicChecks(model), warnings = [], map = {};
    var deck = currentDeck();
    requirements(model).forEach(function (r) {
      var key = stripQ(r.card.ref);
      var hit = idx[key];
      if (!hit) {
        errors.push({ path: r.path, msg: 'card "' + r.card.name + '" (' + key + ') is not in the deck "' + (DECK_NAMES[deck] || deck) + '"' });
        return;
      }
      if (hit.entry.type !== r.type) {
        errors.push({ path: r.path, msg: 'card "' + r.card.name + '" is a ' + hit.entry.type + ' card, but this place needs a ' + r.type + ' card' });
        return;
      }
      if (norm(hit.entry.name) !== norm(r.card.name)) {
        warnings.push({ path: r.path, msg: 'the file says "' + r.card.name + '", the deck calls this card "' + String(hit.entry.name).trim() + '"' });
      }
      map[key] = hit;
    });
    var needDeck = null;
    if (errors.length && model.meta.deck && model.meta.deck !== deck) needDeck = model.meta.deck;
    return { errors: errors, warnings: warnings, map: map, needDeck: needDeck, idx: idx };
  }
  function cardHit(card) { return S.resolved && S.resolved.map[stripQ(card.ref)]; }

  // ---- card markup, as DOM nodes, in the shape of buildlist() (card-script.js) --------------------------------------
  function makeNode(kind, hit) {
    var e = hit.entry, n = hit.n;
    var a = document.createElement('a');
    a.setAttribute('href', e.image);
    a.setAttribute('data-lightbox', LB_NAME[kind] + n);
    if (e.details) a.setAttribute('data-title', e.details);
    var img = document.createElement('img');
    img.setAttribute('src', e.image);
    img.setAttribute('alt', String(e.name || '').trim());
    a.appendChild(img);
    if (kind === 'procedure') {
      img.className = 'procimg';
      var d = document.createElement('div');
      d.className = 'proc';
      d.id = String(n);
      d.appendChild(a);
      return d;
    }
    if (kind === 'inject' || kind === 'consultant') {
      var w = document.createElement('div');
      w.className = kind;
      w.appendChild(a);
      return w;
    }
    img.className = 'scenimg';
    return a;
  }

  // a text-only inject card in brand colours (custom injects and custom starting conditions); the effect is for the IM
  function makeTextCard(custom) {
    var card = document.createElement('div');
    card.className = 'sc-textcard';
    var tag = document.createElement('div');
    tag.className = 'sc-textcard-tag';
    tag.textContent = 'Inject';
    var h = document.createElement('h3');
    rich(h, text(custom.title));
    var p = document.createElement('p');
    rich(p, text(custom.text));
    card.appendChild(tag); card.appendChild(h); card.appendChild(p);
    return card;
  }

  // ---- applying -------------------------------------------------------------------------------------------------
  function ensureAddOns() {
    if (!root.hasAddOns) {
      root.hasAddOns = true;
      if (root.jQuery) root.jQuery('#addonbutton, #addonbuttonSolution').show();
    }
  }

  // the starting condition panel: a deck card, a text card, or a note. Drawn again when the language changes
  function renderStart() {
    var box = empty(byId('injectbox'));
    var sc = S.model && S.model.scene.starting_condition;
    if (sc) {
      box.appendChild(sc.card ? makeNode('inject', cardHit(sc.card)) : makeTextCard(sc.custom));
    } else {
      var note = document.createElement('p');
      note.className = 'sc-note';
      note.textContent = 'This scenario sets no starting condition. The starting situation is in the briefing.';
      box.appendChild(note);
    }
  }

  // ---- detections: established, other, not available ----------------------------------------------------------------
  // A card of the scenario is in the resolved map; any other procedure card of the deck is looked up in the card list.
  function deckHit(ref) {
    var k = stripQ(ref), hit = S.resolved && S.resolved.map[k];
    if (hit) return hit;
    var data = (root.cardData && root.cardData.data) || [];
    for (var i = 0; i < data.length; i++) if (stripQ(data[i].image) === k) return { entry: data[i], n: i + 1 };
    return null;
  }

  // Draws the detections of the page from model.sel and keeps the three groups in S.det for the "Custom" window:
  // established, other, and not available in the organisation. The other detections are built from the whole deck, not
  // from the engine's pool.
  function renderDetections(model) {
    var est = {}, exRef = {}, exName = {};   // exName: names that stay out of the other detections (excluded and established)
    var det = { established: [], other: [], excluded: [] };
    var item = function (hit) { return { ref: stripQ(hit.entry.image), image: hit.entry.image, name: String(hit.entry.name || '').trim() }; };
    var out = empty(byId('output'));
    model.sel.established.forEach(function (c) {
      var hit = deckHit(c.ref);
      est[stripQ(c.ref)] = true;
      exName[norm(hit.entry.name)] = true;   // the MEGA Deck has several cards with the same name: only the chosen one is shown
      out.appendChild(makeNode('procedure', hit));
      det.established.push(item(hit));
    });
    model.sel.excluded.forEach(function (x) {
      var hit = deckHit(x.card.ref);
      exRef[stripQ(x.card.ref)] = true;
      exName[norm(hit.entry.name)] = true;
      det.excluded.push(item(hit));
    });
    // The other detections: every procedure card of the deck, but one card per name, as the engine does in its random mode
    // (the MEGA Deck has up to four cards with the same name). A card that a finding or a trigger of the scenario names, or
    // that the facilitator took out of another group, wins over the first card of its name.
    var wanted = {};
    requirements(model).forEach(function (r) { if (r.type === 'procedure') wanted[stripQ(r.card.ref)] = true; });
    Object.keys(model.sel.kept || {}).forEach(function (k) { wanted[k] = true; });
    var chosen = {};   // name -> index of the card shown
    var data = (root.cardData && root.cardData.data) || [];
    data.forEach(function (e, i) {
      if (e.type !== 'procedure') return;
      var k = stripQ(e.image), nm = norm(e.name);
      if (est[k] || exRef[k] || exName[nm]) return;
      if (chosen[nm] === undefined || (wanted[k] && !wanted[stripQ(data[chosen[nm]].image)])) chosen[nm] = i;
    });
    var rest = empty(byId('remainder'));
    data.forEach(function (e, i) {
      if (e.type === 'procedure' && chosen[norm(e.name)] === i && !est[stripQ(e.image)] && !exRef[stripQ(e.image)] && !exName[norm(e.name)]) {
        var hit = { entry: e, n: i + 1 };
        rest.appendChild(makeNode('procedure', hit));
        det.other.push(item(hit));
      }
    });
    S.det = det;
  }

  // "Custom" in the Scenario Tools, while a scenario is loaded: the facilitator changes the detections right before the
  // exercise, in a window of its own (scenario-ui.js). The attack cards stay as the scenario sets them. A card moves:
  //   established -> other;  other -> established (four at most);  not available -> other.
  // The change lives in this page only; Reset or a reload brings the scenario's own choice back, and so does
  // resetDetections. Returns true, or 'full' when four are established already.
  var MAX_ESTABLISHED = 4;
  function moveDetection(group, ref) {
    if (!S.active) return false;
    var sel = S.model.sel, k = stripQ(ref), hit = deckHit(k);
    if (!hit || hit.entry.type !== 'procedure') return false;
    var same = function (c) { return stripQ(c.ref) === k; };
    if (group === 'established') {
      sel.established = sel.established.filter(function (c) { return !same(c); });
      sel.kept[k] = true;
    } else if (group === 'excluded') {
      sel.excluded = sel.excluded.filter(function (x) { return !same(x.card); });
      sel.kept[k] = true;
    } else if (group === 'other') {
      if (sel.established.length >= MAX_ESTABLISHED) return 'full';
      if (!sel.established.some(same)) sel.established.push({ ref: hit.entry.image, name: String(hit.entry.name || '').trim() });
    } else return false;
    renderDetections(S.model);
    emit('detections');
    return true;
  }
  function resetDetections() {
    if (!S.active) return;
    var sel = S.model.sel;
    sel.established = sel.orig.established.slice();
    sel.excluded = sel.orig.excluded.slice();
    sel.kept = {};
    renderDetections(S.model);
    emit('detections');
  }
  function detectionsChanged() {
    var sel = S.model.sel, refs = function (l) { return l.map(function (c) { return stripQ((c.card || c).ref); }).join('|'); };
    return refs(sel.established) !== refs(sel.orig.established) || refs(sel.excluded) !== refs(sel.orig.excluded);
  }

  function apply(model, resolved) {
    S.resolved = resolved;
    S.model = model;
    S.lang = pickLang(model);
    // back to a clean table: cards face down, add-ons cleared (rando() has already run)
    try { (origs.flipBack || root.flipBack)(); } catch (e) {}
    try { root.clear_addon(); } catch (e) {}

    PHASES.forEach(function (p) {
      var hit = cardHit(model.sel[p]);
      var n1 = makeNode(p, hit);
      empty(byId(SLOT[p][0])).appendChild(n1);
      empty(byId(SLOT[p][1])).appendChild(n1.cloneNode(true));
    });

    model.sel.kept = {};
    model.sel.orig = { established: model.sel.established.slice(), excluded: model.sel.excluded.slice() };
    renderDetections(model);

    renderStart();
    empty(byId('e'));   // an inject of an earlier scenario is not part of this one

    // add-on cards (at most two per phase, enforced by the schema and by the engine)
    var hasAdd = false;
    PHASES.forEach(function (p) {
      (model.sel.addons[p] || []).slice(0, 2).forEach(function (c) {
        hasAdd = true;
        ensureAddOns();
        root[ADDON[p].fn](makeNode(p, cardHit(c)).outerHTML);
      });
    });
    if (hasAdd) {
      var panel = byId('addonscenario');
      if (panel && panel.style.display !== 'block') root.addonscenariotoggle();
    }

    // consultants: the pile of the deck is replaced by the scenario's list
    if (model.sel.consultants.length && root.hasConsultants) {
      var pile = model.sel.consultants.map(function (c) { return makeNode('consultant', cardHit(c)).outerHTML; });
      root.randcons = pile;
      root.cons = pile.slice();
      root.u = 0; root.v = 1;
    }

    // state
    S.active = true;
    S.now = {}; S.ever = {}; S.rollCount = 0; S.used = {}; S.found = {}; S.shown = null;
    S.injects = model.master ? model.master.injects.map(function (def) { return { def: def, state: 'waiting' }; }) : [];
    S.artifacts = model.master ? model.master.artifacts.map(function (def) { return { def: def, released: false, how: '' }; }) : [];
    lock(model);
    // The facilitator summary is NOT copied into the engine's Notes field any more (10 December 2026): a browser keeps what
    // is in a form field and puts it back after "Back", so master text came back in a page that was locked again. The
    // summary is in the Notes tab of the Incident Master panel.
    evalTriggers({ type: 'load' });
    emit('loaded');
  }

  // ---- the engine's random buttons are off while a scenario is loaded -------------------------------------------------
  function lock(model) {
    // the inject button follows the scenario: with a planned queue it plays the next due inject
    if (!origs.locked) origs.update_ins = root.update_ins;
    root.update_ins = (model.master && model.master.injects.length) ? function () { playNextDue(); } : origs.update_ins;
    if (origs.locked) return;
    origs.locked = true;
    ['rando', 'randcondition', 'clearcondition'].forEach(function (name) {
      origs[name] = root[name];
      root[name] = function () { toast('A scenario is loaded: the random tools are off. "Custom" changes the detections. Use Reset to leave the scenario.'); };
    });
    // "Custom" does not open the engine's builder (that would let the attack cards go): it opens the window in which the
    // detections are chosen (scenario-ui.js)
    origs.customtoggle = root.customtoggle;
    root.customtoggle = function () { emit('custom'); };
    // flipping the scenario cards back also starts a fresh round for the panel
    origs.flipBack = root.flipBack;
    root.flipBack = function () {
      origs.flipBack.apply(this, arguments);
      S.now = {};
      emit('flip');
    };
    origs.flipBackAddOn = root.flipBackAddOn;
    root.flipBackAddOn = function () {
      origs.flipBackAddOn.apply(this, arguments);
      Object.keys(S.now).forEach(function (k) { if (k.indexOf('#') > 0) delete S.now[k]; });
      emit('flip');
    };
    var cards = document.querySelector('section.cards');
    if (cards) cards.addEventListener('click', function (ev) {
      var single = ev.target.closest && ev.target.closest('.cards__single');
      if (!single || single.getAttribute('state') === 'flipped') return;
      var kids = Array.prototype.slice.call(cards.querySelectorAll(':scope > .cards__single'));
      var p = PHASES[kids.indexOf(single)];
      if (p) onReveal(p);
    }, true);
    var add = byId('addonscenario');
    if (add) add.addEventListener('click', function (ev) {
      var single = ev.target.closest && ev.target.closest('.addons > div');
      if (!single || single.getAttribute('state') === 'flipped') return;
      var row = single.parentNode.id, p = null;
      PHASES.forEach(function (q) { if (ADDON[q].row === row) p = q; });
      var num = (single.id.match(/_(\d+)$/) || [])[1];
      if (p && num) onReveal(p + '#' + num);
    }, true);
    document.addEventListener('bb:roll', onRoll);
  }

  // ---- play ------------------------------------------------------------------------------------------------------
  function onReveal(key) {
    if (S.now[key]) return;
    S.now[key] = true;
    var base = key.split('#')[0];
    if (key === base) S.ever[base] = true;
    emit('reveal', { key: key });
    evalTriggers({ type: 'reveal', key: key });
  }
  function onRoll(ev) {
    S.rollCount++;
    var d = ev.detail || {};
    emit('roll', d);
    evalTriggers({ type: 'roll', outcome: d.outcome, threeFails: !!d.threeFails });
  }
  function holds(t, ev) {
    if (!t) return false;
    var any = false, ok = true;
    if (t.roll != null) { any = true; ok = ok && S.rollCount >= t.roll; }
    if (t.after_reveal) { any = true; ok = ok && !!S.ever[t.after_reveal]; }
    if (t.on_roll) {
      any = true;
      ok = ok && ev.type === 'roll' && (t.on_roll === 'three_fails' ? ev.threeFails : ev.outcome === t.on_roll);
    }
    if (t.on_procedure) { any = true; ok = ok && !!S.used[stripQ(t.on_procedure.ref)]; }
    return any && ok; // a trigger with only manual:true never fires by itself
  }
  function evalTriggers(ev) {
    var changed = false;
    S.injects.forEach(function (it) {
      if (it.state === 'waiting' && holds(it.def.trigger, ev)) { it.state = 'due'; changed = true; }
    });
    S.artifacts.forEach(function (a) {
      if (!a.released && holds(a.def.release, ev)) { a.released = true; a.how = 'trigger'; changed = true; }
    });
    if (changed) emit('queue');
  }
  function dueCount() { return S.injects.filter(function (i) { return i.state === 'due'; }).length; }

  function playInject(i) {
    var it = S.injects[i];
    if (!it) return;
    var c = it.def.content;
    var e = empty(byId('e'));
    e.appendChild(c.card ? makeNode('inject', cardHit(c.card)) : makeTextCard(c.custom));
    var panel = byId('injectdiv');
    if (panel && panel.style.display !== 'block') root.injectstoggle();
    it.state = 'played';
    emit('queue');
  }
  function playNextDue() {
    for (var i = 0; i < S.injects.length; i++) {
      if (S.injects[i].state === 'due') { playInject(i); return; }
    }
    toast('No planned inject is due. Open the Incident Master panel to play one by hand.');
  }
  // the team named a detection: remember it, hand out the artifact, check the injects that wait for it
  function useFinding(key, f) {
    S.found[key] = true;
    S.used[stripQ(f.procedure.ref)] = true;
    if (f.artifact) releaseArtifact(f.artifact, 'finding');
    emit('queue');
    evalTriggers({ type: 'procedure' });
  }
  function releaseArtifact(id, how) {
    S.artifacts.forEach(function (a) { if (a.def.id === id && !a.released) { a.released = true; a.how = how || 'manual'; } });
    emit('queue');
  }
  function showArtifact(id) { S.shown = id; emit('handout'); }

  function toast(msg) { emit('toast', { msg: msg }); }

  // ---- loading ----------------------------------------------------------------------------------------------------
  // json: parsed scenario. opts.source 'library' or 'team'. Resolves with {ok, errors, warnings, needDeck}
  function load(json, opts) {
    opts = opts || {};
    return validateScenario(json).then(function (v) {
      if (v.errors.length) return { ok: false, title: 'This file is not a valid scenario', errors: v.errors, warnings: [] };
      var model = buildModel(json, v.kind);
      var res = resolve(model);
      if (res.errors.length) {
        var title = res.needDeck
          ? 'This scenario needs the deck "' + (DECK_NAMES[res.needDeck] || res.needDeck) + '"'
          : 'This scenario does not fit the loaded deck';
        // only a scenario of the library can be opened again by URL with the right deck (the team scenarios switch in place)
        return { ok: false, title: title, errors: res.errors, warnings: res.warnings, needDeck: res.needDeck,
                 id: opts.source === 'library' ? model.id : undefined };
      }
      S.source = opts.source || 'library';
      apply(model, res);
      return { ok: true, errors: [], warnings: res.warnings };
    });
  }

  // A scenario of the team bundle (App/scenario-team.js), already decrypted in memory. A reload would lock it again, so a
  // different deck is loaded in place instead of by URL.
  function loadTeam(json) {
    return load(json, { source: 'team' }).then(function (res) {
      if (res.ok || !res.needDeck) return res;
      return switchDeck(res.needDeck).then(function () { return load(json, { source: 'team' }); });
    });
  }

  // The deck loader of the engine, run again without a page load: same steps as initDeck() (deck-script.js), after the
  // engine's card lists were emptied. The URL gets ?deck= (without a scenario) so a reload opens the same deck.
  function switchDeck(deck) {
    if (!DECK_NAMES[deck]) return Promise.reject(new Error('unknown deck "' + deck + '"'));
    try { root.localStorage.setItem('deckKey', deck); } catch (e) {}
    // a relative URL: a path that starts with two slashes would be read as another host
    try { root.history.replaceState(null, '', '?deck=' + encodeURIComponent(deck)); } catch (e) {}
    ['proc', 'init', 'pivot', 'c2', 'persist', 'ins', 'cons'].forEach(function (n) { if (root[n] && root[n].length) root[n].length = 0; });
    root.hasConsultants = false; root.hasAddOns = false;
    if (root.jQuery) { root.jQuery('#version').text('Deck: '); root.jQuery('#date').text('Rev. date: '); }
    return Promise.resolve(root.loaddeck()).then(function () {
      root.initCardList();
      (origs.rando || root.rando)();
    });
  }

  // ?scenario=<id> (the picker's Play button): fetch the public file of the library
  function boot() {
    var q = new URLSearchParams(root.location.search);
    var id = q.get('scenario');
    if (q.get('present') === '1') emit('present', { on: true });
    if (!id) return Promise.resolve();
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(id)) {
      emit('report', { title: 'Unknown scenario', errors: [{ path: 'scenario', msg: 'the link has no valid scenario id' }], warnings: [] });
      return Promise.resolve();
    }
    return fetchJSON('scenarios/index.json').then(function (idx) {
      var entry = (idx.scenarios || []).filter(function (s) { return s.id === id; })[0];
      if (!entry) throw new Error('"' + id + '" is not in the scenario library');
      return fetchJSON('scenarios/' + entry.id + '.public.json?v=' + encodeURIComponent(entry.version));
    }).then(function (json) {
      return load(json, { source: 'library' });
    }).then(function (res) {
      if (!res.ok) emit('report', res);
      else if (res.warnings.length) emit('report', { title: 'Scenario loaded, with notes', errors: [], warnings: res.warnings, soft: true });
    }).catch(function (e) {
      emit('report', { title: 'The scenario could not be loaded', errors: [{ path: id, msg: String(e && e.message || e) }], warnings: [] });
    });
  }

  function reset() {
    var deck = currentDeck();
    wipeTeam();
    root.location.href = '?deck=' + encodeURIComponent(deck);
  }

  // Team scenarios leave nothing behind when the page is left. The page itself cannot be emptied in a way a browser is
  // sure to honour, so two steps: when the page is left, the bundle is locked and the Notes field (which a browser would
  // put back) is emptied; when a browser brings the page back from its memory ("Back"), it is loaded again from the server
  // and so starts locked.
  var teamSeen = false;
  function wipeTeam() {
    if (root.BBTeam && root.BBTeam.isUnlocked()) { teamSeen = true; root.BBTeam.lock(); }
    if (S.source === 'team' && S.active) {
      teamSeen = true;
      var notes = byId('notes');
      if (notes) notes.value = '';
    }
  }
  root.addEventListener('pagehide', wipeTeam);
  root.addEventListener('pageshow', function (ev) { if (ev.persisted && teamSeen) root.location.reload(); });

  root.BBScenario = {
    PHASES: PHASES, PHASE_NAMES: PHASE_NAMES, DECK_NAMES: DECK_NAMES, ADDON: ADDON, VERSION: VERSION,
    state: function () { return S; }, on: on, emit: emit,
    pick: pick, pickIn: pickIn, defaultLang: defaultLang, text: text, rich: rich, setLang: setLang, toast: toast,
    load: load, loadTeam: loadTeam, switchDeck: switchDeck, boot: boot, reset: reset, validate: validateScenario,
    detections: function () { return S.det; }, moveDetection: moveDetection, resetDetections: resetDetections,
    detectionsChanged: detectionsChanged, MAX_ESTABLISHED: MAX_ESTABLISHED,
    useFinding: useFinding, releaseArtifact: releaseArtifact, showArtifact: showArtifact,
    playInject: playInject, playNextDue: playNextDue, dueCount: dueCount, makeTextCard: makeTextCard,
    currentDeck: currentDeck, stripQ: stripQ
  };
})(window);
