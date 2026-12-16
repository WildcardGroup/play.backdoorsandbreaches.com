// Scenario picker, briefing panel and Incident Master panel for the Wildcard Group edition (new file, 1 December 2026,
// GNU GPL v3). Works with scenario-core.js. Every text from a scenario file is set with textContent (BBScenario.rich).
(function (root) {
  'use strict';
  var BB = root.BBScenario;
  if (!BB) return;
  var PHASES = BB.PHASES, NAMES = BB.PHASE_NAMES;

  // ---- small DOM helpers ----------------------------------------------------------------------------------------
  function $id(id) { return document.getElementById(id); }
  function el(tag, cls, txt) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (txt != null) e.textContent = txt;
    return e;
  }
  function add(parent) {
    for (var i = 1; i < arguments.length; i++) { if (arguments[i]) parent.appendChild(arguments[i]); }
    return parent;
  }
  function empty(e) { while (e.firstChild) e.removeChild(e.firstChild); return e; }
  // element with rich text from a localised object, plus a small badge when the text is shown in another language
  function rtIn(tag, obj, cls, lang, langs) {
    var p = BB.pickIn(obj, lang, langs);
    var e = el(tag, cls);
    BB.rich(e, p.text);
    if (p.fb && p.text) {
      var b = el('span', 'sc-fb', p.lang.toUpperCase());
      b.title = 'Not available in this language: shown in ' + p.lang.toUpperCase();
      e.appendChild(b);
    }
    return e;
  }
  function rt(tag, obj, cls) { var S = BB.state(); return rtIn(tag, obj, cls, S.lang, S.model && S.model.meta.languages); }
  function has(obj) { return !!BB.text(obj); }
  function heading(txt) { return el('h4', 'sc-h', txt); }
  function chips(list) {
    var w = el('div', 'sc-chips');
    list.forEach(function (c) { if (c) w.appendChild(el('span', 'sc-chip' + (c.cls ? ' ' + c.cls : ''), c.t || c)); });
    return w;
  }
  function bullets(items, mk) {
    var ul = el('ul', 'sc-list');
    items.forEach(function (it) { var li = el('li'); li.appendChild(mk(it)); ul.appendChild(li); });
    return ul;
  }
  function dots(n) { return '●'.repeat(n) + '○'.repeat(5 - n); }
  var phone = root.matchMedia ? root.matchMedia('(max-width:767px)') : { matches: false };

  // ---- toast ----------------------------------------------------------------------------------------------------
  var toastEl, toastTimer;
  function toast(msg) {
    if (!toastEl) {
      toastEl = el('div', 'sc-toast');
      toastEl.setAttribute('role', 'status');
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = msg;
    toastEl.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove('on'); }, 4500);
  }

  // ---- modal ----------------------------------------------------------------------------------------------------
  var openModals = [];
  function modal(title, cls) {
    var back = el('div', 'sc-modal');
    var box = el('div', 'sc-modal-box' + (cls ? ' ' + cls : ''));
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    var head = el('div', 'sc-modal-head');
    var h = el('h2', null, title);
    h.id = 'scm' + Date.now() + Math.floor(Math.random() * 1000);
    box.setAttribute('aria-labelledby', h.id);
    var x = el('button', 'sc-x', '×');
    x.type = 'button';
    x.setAttribute('aria-label', 'Close');
    add(head, h, x);
    var body = el('div', 'sc-modal-body');
    add(box, head, body);
    back.appendChild(box);
    var lastFocus = document.activeElement;
    var m = { root: back, box: box, body: body, head: head };
    m.close = function () {
      if (!back.parentNode) return;
      back.parentNode.removeChild(back);
      openModals = openModals.filter(function (o) { return o !== m; });
      document.body.classList.toggle('sc-modal-open', openModals.length > 0);
      if (lastFocus && lastFocus.focus) { try { lastFocus.focus(); } catch (e) {} }
      if (m.onclose) m.onclose();
    };
    x.addEventListener('click', m.close);
    back.addEventListener('mousedown', function (ev) { if (ev.target === back) m.close(); });
    document.body.appendChild(back);
    document.body.classList.add('sc-modal-open');
    openModals.push(m);
    x.focus();
    return m;
  }
  document.addEventListener('keydown', function (ev) {
    var m = openModals[openModals.length - 1];
    if (!m) return;
    if (ev.key === 'Escape') { ev.preventDefault(); m.close(); return; }
    if (ev.key === 'Tab') {
      var f = m.box.querySelectorAll('button, a[href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
      f = Array.prototype.filter.call(f, function (n) { return !n.disabled && n.offsetParent !== null; });
      if (!f.length) return;
      var first = f[0], last = f[f.length - 1];
      if (ev.shiftKey && document.activeElement === first) { ev.preventDefault(); last.focus(); }
      else if (!ev.shiftKey && document.activeElement === last) { ev.preventDefault(); first.focus(); }
    }
  });

  // ---- report: validation errors, deck problems, soft notes ---------------------------------------------------------
  function showReport(res) {
    var m = modal(res.title || 'Scenario', 'sc-report');
    var S = BB.state();
    if (res.soft) m.box.classList.add('sc-soft');
    if (res.needDeck) {
      var p = el('p', null, 'Choose that deck, then ' + (res.id ? 'open the scenario again.' : 'load the file again.'));
      m.body.appendChild(p);
      var row = el('div', 'sc-actions');
      if (res.id) {
        var a = el('a', 'sc-btn sc-btn-orange', 'Open with ' + (BB.DECK_NAMES[res.needDeck] || res.needDeck));
        a.href = '?deck=' + encodeURIComponent(res.needDeck) + '&scenario=' + encodeURIComponent(res.id);
        row.appendChild(a);
      } else {
        var b = el('button', 'sc-btn sc-btn-orange', 'Choose deck');
        b.type = 'button';
        b.addEventListener('click', function () { m.close(); root.opendeckselector(); });
        row.appendChild(b);
      }
      m.body.appendChild(row);
    }
    function list(title, items, cls) {
      if (!items || !items.length) return;
      m.body.appendChild(heading(title));
      var ul = el('ul', 'sc-list ' + cls);
      items.slice(0, 40).forEach(function (it) {
        var li = el('li');
        li.appendChild(el('code', null, it.path));
        li.appendChild(document.createTextNode(' ' + it.msg));
        ul.appendChild(li);
      });
      m.body.appendChild(ul);
    }
    list(res.soft ? 'Notes' : 'What is wrong', res.errors, 'sc-err');
    list(res.errors && res.errors.length ? 'Notes' : 'Notes on the cards', res.warnings, 'sc-warn');
    if (!res.errors || !res.errors.length) { if (!res.warnings || !res.warnings.length) m.body.appendChild(el('p', null, 'Nothing to report.')); }
    return m;
  }

  // ---- banner, controls -------------------------------------------------------------------------------------------
  var uiOpen = {}; // story sections the Incident Master opened by hand or by a flip
  var tab = 'story';

  function renderBanner() {
    var S = BB.state(), b = $id('scbanner');
    if (!S.active) { b.hidden = true; return; }
    var m = S.model;
    empty(b);
    b.hidden = false;
    var label = el('span', 'sc-banner-label', 'Scenario:');
    var title = rt('strong', m.meta.title, 'sc-banner-title');
    add(b, label, title);
    if (S.source === 'team') b.appendChild(el('span', 'sc-chip sc-chip-orange', 'TEAM: not for a shared screen'));
    var cl = m.meta.classification;
    if (cl && cl !== 'public') b.appendChild(el('span', 'sc-chip sc-chip-orange', cl.toUpperCase() + ': not for a shared screen'));
    if (m.kind === 'public') b.appendChild(el('span', 'sc-chip', 'Briefing and cards'));
    var langs = m.meta.languages || [];
    if (langs.length > 1) {
      var sel = el('select', 'sc-lang');
      sel.setAttribute('aria-label', 'Scenario language');
      langs.forEach(function (l) { var o = el('option', null, l.toUpperCase()); o.value = l; if (l === S.lang) o.selected = true; sel.appendChild(o); });
      sel.addEventListener('change', function () { BB.setLang(sel.value); });
      b.appendChild(sel);
    }
    var reset = el('button', 'sc-btn', 'Reset');
    reset.type = 'button';
    reset.title = S.source === 'team' ? 'Leave the scenario. The page reloads, so the team scenarios lock again' : 'Leave the scenario and start a normal game';
    reset.addEventListener('click', function () {
      if (S.source === 'team' && !root.confirm('Reset reloads the page, so the team scenarios lock again and you need the team phrase to open one. Continue?')) return;
      BB.reset();
    });
    b.appendChild(el('span', 'sc-banner-dot', '·'));
    b.appendChild(reset);
  }

  function togglePanel(id, force) {
    var p = $id(id);
    var show = force === undefined ? p.hidden : force;
    p.hidden = !show;
    if (show && phone.matches) p.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function setPresent(on) {
    document.body.classList.toggle('sc-present', on);
    var b = $id('sc-btn-present');
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
    b.textContent = on ? 'Exit present mode' : 'Present mode';
    if (on) { $id('gmpanel').hidden = true; $id('stpanel').hidden = true; if (detectWin) detectWin.close(); }
    BB.state().present = on;
  }

  // ---- storyline panel (for the facilitator: the attack as a story, step by step) -----------------------------------
  // The four steps of the attack with their card, in the words of the scenario. It is the master layer, so a public
  // scenario has none and present mode hides it.
  function renderStory() {
    var S = BB.state();
    var body = empty($id('stpanelbody'));
    var has = !!(S.active && S.model.master);
    $id('sc-btn-story').hidden = !has;
    if (!has) { $id('stpanel').hidden = true; return; }
    var A = S.model.master.attack;
    body.appendChild(el('p', 'sc-hint', 'The whole attack, step by step. For the facilitator: present mode hides this panel.'));
    PHASES.forEach(function (p, i) {
      var ph = A[p];
      if (!ph) return;
      var h = el('h4', 'sc-h sc-story-step');
      add(h, el('span', null, (i + 1) + ' · ' + NAMES[p]), el('span', 'sc-phase-card', cardName(ph.card)));
      body.appendChild(h);
      if (ph.timeframe) body.appendChild(rt('p', ph.timeframe, 'sc-time'));
      body.appendChild(rt('p', ph.narrative, 'sc-read'));
    });
  }

  // a magnifying glass with a plus, as SVG nodes
  function magnifier() {
    var NS = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('width', '18'); svg.setAttribute('height', '18'); svg.setAttribute('aria-hidden', 'true');
    [['circle', { cx: 10, cy: 10, r: 6.5 }], ['line', { x1: 15, y1: 15, x2: 21, y2: 21 }], ['line', { x1: 10, y1: 7, x2: 10, y2: 13 }], ['line', { x1: 7, y1: 10, x2: 13, y2: 10 }]]
      .forEach(function (d) {
        var n = document.createElementNS(NS, d[0]);
        Object.keys(d[1]).forEach(function (k) { n.setAttribute(k, d[1][k]); });
        n.setAttribute('fill', 'none'); n.setAttribute('stroke', 'currentColor'); n.setAttribute('stroke-width', '2.4'); n.setAttribute('stroke-linecap', 'round');
        svg.appendChild(n);
      });
    return svg;
  }

  // ---- changing the detections ("Custom" in the Scenario Tools): a window of its own ---------------------------------
  // Three groups of cards. A click moves a card: established -> other, other -> established (four at most), not
  // available -> other. The page behind follows at once. The attack cards are not in it: the scenario sets them.
  var detectWin = null;
  function openDetections() {
    var S = BB.state();
    if (!S.active) return;
    if (detectWin) { detectWin.close(); return; }
    var m = modal('Detections for this scenario', 'sc-detect');
    detectWin = m;
    m.onclose = function () { detectWin = null; };
    var intro = el('p', 'sc-hint', 'Click a card to move it. The attack cards stay as the scenario sets them. The change is for this session: Reset or a reload brings the scenario\'s own choice back.');
    var msg = el('p', 'sc-detect-msg');
    msg.setAttribute('role', 'status');
    var groups = el('div');
    add(m.body, intro, msg, groups);
    var foot = el('div', 'sc-detect-foot');
    var back = el('button', 'sc-btn sc-btn-line', 'Back to the scenario\'s choice');
    back.type = 'button';
    var done = el('button', 'sc-btn sc-btn-orange', 'Done');
    done.type = 'button';
    add(foot, back, done);
    m.box.appendChild(foot);
    done.addEventListener('click', m.close);
    back.addEventListener('click', function () { BB.resetDetections(); say(''); });

    function say(text) { msg.textContent = text; msg.className = 'sc-detect-msg' + (text ? ' on' : ''); }

    function move(group, c) {
      var r = BB.moveDetection(group, c.ref);
      say(r === 'full' ? 'Four detections are established already. Click one of them first to take it out.' : '');
    }

    // The card, large, in the middle: the whole card can be read. From there the same move can be made.
    function zoom(group, c, hint) {
      var z = modal(c.name, 'sc-zoom');
      var img = document.createElement('img');
      img.src = c.image; img.alt = c.name; img.className = 'sc-zoom-img';
      z.body.appendChild(img);
      var zf = el('div', 'sc-detect-foot');
      var act = el('button', 'sc-btn sc-btn-orange', hint.replace(/^Click to /, '').replace(/^./, function (ch) { return ch.toUpperCase(); }));
      act.type = 'button';
      var shut = el('button', 'sc-btn sc-btn-line', 'Close');
      shut.type = 'button';
      add(zf, shut, act);
      z.box.appendChild(zf);
      shut.addEventListener('click', z.close);
      act.addEventListener('click', function () { z.close(); move(group, c); });
      // a click on the card itself closes it too, as in the game
      img.addEventListener('click', z.close);
    }

    // A tile has two buttons: the card itself (a click moves it) and a round one at the top right (enlarge).
    function tile(group, c, hint) {
      var card = el('div', 'sc-detect-card sc-detect-' + group);
      var b = el('button', 'sc-detect-move');
      b.type = 'button';
      b.title = hint;
      var frame = el('span', 'sc-detect-frame');
      var img = document.createElement('img');
      img.src = c.image; img.alt = ''; img.loading = 'lazy';
      frame.appendChild(img);
      add(b, frame, el('span', 'sc-detect-name', c.name), el('span', 'sc-detect-do', hint));
      b.setAttribute('aria-label', c.name + '. ' + hint);
      b.addEventListener('click', function () { move(group, c); });
      var zb = el('button', 'sc-detect-zoom');
      zb.type = 'button';
      zb.title = 'Enlarge the card';
      zb.setAttribute('aria-label', 'Enlarge ' + c.name);
      zb.appendChild(magnifier());
      zb.addEventListener('click', function () { zoom(group, c, hint); });
      add(card, b, zb);
      return card;
    }

    function section(title, note, group, list, hint) {
      var h = el('h3', 'sc-detect-h');
      add(h, el('span', null, title), el('span', 'sc-detect-note', note));
      var grid = el('div', 'sc-detect-grid');
      list.forEach(function (c) { grid.appendChild(tile(group, c, hint)); });
      if (!list.length) grid.appendChild(el('p', 'sc-hint', 'None.'));
      add(groups, h, grid);
    }

    m.draw = function () {
      var d = BB.detections(), top = m.body.scrollTop;
      empty(groups);
      section('Established', d.established.length + ' of ' + BB.MAX_ESTABLISHED + ' · +3 to the roll', 'established', d.established, 'Click to take out');
      section('Other detections', d.other.length + ' cards', 'other', d.other, 'Click to make established');
      if (d.excluded.length) section('Not available in this organisation', 'as the scenario says', 'excluded', d.excluded, 'Click to make available');
      back.disabled = !BB.detectionsChanged();
      m.body.scrollTop = top;
    };
    m.draw();
  }

  function renderDue() {
    var n = BB.dueCount(), d = $id('sc-due');
    d.hidden = n === 0;
    d.textContent = n ? String(n) : '';
    d.setAttribute('aria-label', n + ' injects due');
  }

  // ---- briefing panel (player safe) --------------------------------------------------------------------------------
  function renderBrief() {
    var S = BB.state();
    var body = empty($id('scpanelbody'));
    if (!S.active) return;
    var m = S.model, sc = m.scene;
    add(body, rt('h3', m.meta.title, 'sc-title'));
    if (m.meta.subtitle) body.appendChild(rt('p', m.meta.subtitle, 'sc-sub'));
    body.appendChild(metaChips(m.meta));

    if (sc.lead_in) { add(body, heading('Read aloud'), rt('p', sc.lead_in, 'sc-read')); }
    var org = sc.organisation;
    if (org) {
      body.appendChild(heading('The organisation'));
      if (org.name) body.appendChild(el('p', 'sc-orgname', org.name));
      ['profile', 'environment', 'constraints'].forEach(function (k) {
        if (org[k]) {
          var row = el('div', 'sc-kv');
          add(row, el('span', 'sc-k', k.charAt(0).toUpperCase() + k.slice(1)), rt('span', org[k], 'sc-v'));
          body.appendChild(row);
        }
      });
    }
    if (sc.starting_situation) { add(body, heading('Starting situation'), rt('p', sc.starting_situation, 'sc-start')); }
    if (sc.known_at_start && sc.known_at_start.length) {
      body.appendChild(heading('Known at the start'));
      body.appendChild(bullets(sc.known_at_start, function (t) { return rt('span', t); }));
    }
    if (sc.roles && sc.roles.length) {
      body.appendChild(heading('Roles at the table'));
      body.appendChild(bullets(sc.roles, function (r) {
        var w = el('span');
        w.appendChild(rt('strong', r.role));
        var j = r.joins_at, when = j === 'start' ? 'from the start' : j === 'on_request' ? 'joins on request' : (j && j.indexOf('roll:') === 0) ? 'joins at roll ' + j.slice(5) : '';
        if (when) w.appendChild(el('span', 'sc-when', ' (' + when + ')'));
        if (r.plays) { w.appendChild(el('br')); w.appendChild(rt('span', r.plays)); }
        if (r.knows) { w.appendChild(el('br')); w.appendChild(el('em', null, 'Knows: ')); w.appendChild(rt('span', r.knows)); }
        return w;
      }));
    }
    if (sc.stakeholders && sc.stakeholders.length) {
      body.appendChild(heading('Stakeholders'));
      body.appendChild(bullets(sc.stakeholders, function (r) {
        var w = el('span'); w.appendChild(rt('strong', r.role));
        if (r.why) { w.appendChild(document.createTextNode(': ')); w.appendChild(rt('span', r.why)); }
        return w;
      }));
    }
    if (m.meta.exercise_objectives && m.meta.exercise_objectives.length) {
      body.appendChild(heading('Objectives of this exercise'));
      body.appendChild(bullets(m.meta.exercise_objectives, function (t) { return rt('span', t); }));
    }
    var ex = m.sel.excluded.filter(function (x) { return x.why; });
    if (ex.length) {
      body.appendChild(heading('This organisation cannot do'));
      body.appendChild(bullets(ex, function (x) {
        var w = el('span'); w.appendChild(el('strong', null, x.card.name)); w.appendChild(document.createTextNode(': ')); w.appendChild(rt('span', x.why)); return w;
      }));
    }
    if (sc.rules_note) { add(body, heading('Rules'), rt('p', sc.rules_note)); }
    var foot = el('p', 'sc-foot');
    foot.textContent = (m.meta.license ? 'Licence: ' + m.meta.license + '. ' : '') + 'Scenario text by ' + (m.meta.authors || ['Wildcard Group']).join(', ') + ', version ' + m.version + '. Card art: Black Hills InfoSec and the deck partners.';
    body.appendChild(foot);
  }

  function metaChips(meta) {
    var c = [];
    if (meta.duration_minutes) c.push(meta.duration_minutes + ' min');
    if (meta.players) c.push(meta.players.min + (meta.players.max && meta.players.max !== meta.players.min ? '–' + meta.players.max : '') + ' players');
    if (meta.difficulty) c.push({ t: 'Level ' + meta.difficulty + '/5', cls: 'sc-chip-teal' });
    if (meta.threat_actor) c.push(meta.threat_actor.replace(/-/g, ' '));
    (meta.audience || []).forEach(function (a) { c.push(a); });
    return chips(c);
  }

  // ---- Incident Master panel ----------------------------------------------------------------------------------------
  function describeTrigger(t) {
    var p = [];
    if (!t) return 'by hand';
    if (t.roll) p.push('at roll ' + t.roll);
    if (t.after_reveal) p.push('once ' + NAMES[t.after_reveal] + ' is revealed');
    if (t.on_roll) p.push({ natural_1: 'on a natural 1', natural_20: 'on a natural 20', three_fails: 'after three failed rolls in a row' }[t.on_roll]);
    if (t.on_procedure) p.push('when the team uses ' + t.on_procedure.name);
    if (t.manual) p.push(p.length ? 'or by hand' : 'by hand');
    return p.join(', ') || 'by hand';
  }

  function renderGM() {
    var S = BB.state();
    var body = empty($id('gmpanelbody'));
    if (!S.active) return;
    var m = S.model;
    if (!m.master) {
      add(body, el('p', 'sc-lead', 'This is a public scenario: the briefing and the card selection. The Incident Master layer (what each card means, what every detection finds, planned injects, handouts, debrief) is not part of it.'),
              el('p', null, 'The team has the full version of this scenario under "Choose scenario", tab "Team".'));
      var ex = m.sel.excluded.filter(function (x) { return x.why; });
      if (ex.length) { body.appendChild(heading('If the team asks for')); body.appendChild(bullets(ex, function (x) { return el('span', null, x.card.name + ': ' + BB.text(x.why)); })); }
      return;
    }
    var tabs = el('div', 'sc-tabs');
    tabs.setAttribute('role', 'tablist');
    var defs = [['story', 'Story'], ['injects', 'Injects'], ['artifacts', 'Handouts'], ['debrief', 'Debrief'], ['notes', 'Notes']];
    defs.forEach(function (d) {
      var b = el('button', 'sc-tab' + (tab === d[0] ? ' on' : ''), d[1]);
      b.type = 'button';
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', tab === d[0] ? 'true' : 'false');
      if (d[0] === 'injects' && BB.dueCount()) { b.appendChild(el('span', 'sc-due', String(BB.dueCount()))); }
      b.addEventListener('click', function () { tab = d[0]; renderGM(); });
      tabs.appendChild(b);
    });
    body.appendChild(tabs);
    var pane = el('div', 'sc-pane');
    pane.setAttribute('role', 'tabpanel');
    body.appendChild(pane);
    ({ story: tabStory, injects: tabInjects, artifacts: tabArtifacts, debrief: tabDebrief, notes: tabNotes })[tab](pane, m, S);
  }

  function cardName(c) { return c && c.name ? c.name : ''; }

  function tabStory(pane, m, S) {
    var A = m.master.attack;
    var est = {};
    m.sel.established.forEach(function (c) { est[BB.stripQ(c.ref)] = true; });
    pane.appendChild(el('p', 'sc-hint', 'Sections open when the team flips the card. "Team used this" marks a detection the team has named.'));
    PHASES.forEach(function (p, i) {
      phaseSection(pane, S, est, p, A[p], i + 1 + ' · ' + NAMES[p], p, true);
      ((A.addons && A.addons[p]) || []).forEach(function (ph, j) {
        phaseSection(pane, S, est, p, ph, 'Add-on ' + (j + 1) + ' · ' + NAMES[p], p + '#' + (j + 1), false);
      });
    });
  }

  function phaseSection(pane, S, est, p, ph, label, key, main) {
    var d = el('details', 'sc-phase' + (S.now[key] ? ' revealed' : '') + (main ? '' : ' addon'));
    d.setAttribute('data-key', key);
    if (S.now[key] || uiOpen[key]) d.open = true;
    d.addEventListener('toggle', function () { uiOpen[key] = d.open; });
    var sum = el('summary');
    add(sum, el('span', 'sc-phase-name', label), el('span', 'sc-phase-card', cardName(ph.card)),
        el('span', 'sc-state' + (S.now[key] ? ' on' : ''), S.now[key] ? 'Revealed' : 'Face down'));
    d.appendChild(sum);
    var inner = el('div', 'sc-phase-body');
    if (ph.timeframe) { var tf = rt('p', ph.timeframe, 'sc-time'); inner.appendChild(tf); }
    inner.appendChild(heading('What the attacker does'));
    inner.appendChild(rt('p', ph.narrative, 'sc-read'));
    if (ph.mitre_attack && ph.mitre_attack.length) inner.appendChild(chips(ph.mitre_attack));
    if (ph.findings && ph.findings.length) {
      inner.appendChild(heading('What each detection finds'));
      ph.findings.forEach(function (f, i) {
        var fk = key + ':' + i;
        var row = el('div', 'sc-find' + (S.found[fk] ? ' done' : ''));
        var head = el('div', 'sc-find-head');
        head.appendChild(el('strong', null, f.procedure.name));
        if (est[BB.stripQ(f.procedure.ref)]) head.appendChild(el('span', 'sc-chip sc-chip-teal', 'Established +3'));
        var btn = el('button', 'sc-btn sc-btn-small', S.found[fk] ? 'Used' : 'Team used this');
        btn.type = 'button';
        btn.disabled = !!S.found[fk];
        btn.addEventListener('click', function () { BB.useFinding(fk, f); });
        head.appendChild(btn);
        row.appendChild(head);
        row.appendChild(rt('p', f.result));
        if (f.artifact) row.appendChild(el('p', 'sc-hint', 'Handout: ' + f.artifact));
        if (f.reveals_card === false) row.appendChild(el('p', 'sc-hint', 'Does not reveal the card.'));
        inner.appendChild(row);
      });
    }
    if (ph.default_finding) { add(inner, heading('Any other successful detection'), rt('p', ph.default_finding)); }
    if (ph.on_fail) { add(inner, heading('On a failed roll'), rt('p', ph.on_fail)); }
    if (ph.hints && ph.hints.length) { inner.appendChild(heading('Hints')); inner.appendChild(bullets(ph.hints, function (t) { return rt('span', t); })); }
    d.appendChild(inner);
    pane.appendChild(d);
  }

  function tabInjects(pane, m, S) {
    if (!S.injects.length) { pane.appendChild(el('p', null, 'This scenario has no planned injects. The DRAW INJECT button draws from the deck.')); return; }
    pane.appendChild(el('p', 'sc-hint', 'The DRAW INJECT button plays the next due inject. Planned injects are played in the order you choose; the deck’s random inject pile is not used while this scenario is loaded.'));
    S.injects.forEach(function (it, i) {
      var c = it.def.content;
      var row = el('div', 'sc-inj ' + it.state);
      var head = el('div', 'sc-find-head');
      head.appendChild(el('span', 'sc-state ' + (it.state === 'due' ? 'due' : it.state === 'played' ? 'on' : ''), it.state === 'due' ? 'Due' : it.state === 'played' ? 'Played' : 'Waiting'));
      head.appendChild(c.card ? el('strong', null, c.card.name) : rt('strong', c.custom.title));
      var btn = el('button', 'sc-btn sc-btn-small' + (it.state === 'due' ? ' sc-btn-orange' : ''), it.state === 'played' ? 'Show again' : 'Play now');
      btn.type = 'button';
      btn.addEventListener('click', function () { BB.playInject(i); });
      head.appendChild(btn);
      row.appendChild(head);
      row.appendChild(el('p', 'sc-hint', 'Trigger: ' + describeTrigger(it.def.trigger)));
      if (c.custom) {
        row.appendChild(rt('p', c.custom.text));
        if (c.custom.effect) { var ef = rt('p', c.custom.effect, 'sc-effect'); ef.insertBefore(el('strong', null, 'Effect (you apply it): '), ef.firstChild); row.appendChild(ef); }
      }
      if (it.def.facilitator_note) { var fn = rt('p', it.def.facilitator_note, 'sc-note'); fn.insertBefore(el('strong', null, 'Note: '), fn.firstChild); row.appendChild(fn); }
      pane.appendChild(row);
    });
  }

  function tabArtifacts(pane, m, S) {
    if (!S.artifacts.length) { pane.appendChild(el('p', null, 'This scenario has no handouts.')); return; }
    pane.appendChild(el('p', 'sc-hint', 'A handout is released by its trigger or by a finding. "Show to players" opens it large, for the shared screen.'));
    S.artifacts.forEach(function (a) {
      var row = el('div', 'sc-art' + (a.released ? ' released' : ''));
      var head = el('div', 'sc-find-head');
      head.appendChild(el('span', 'sc-state' + (a.released ? ' on' : ''), a.released ? 'Released' : 'Not yet'));
      head.appendChild(rt('strong', a.def.title));
      head.appendChild(el('span', 'sc-chip', a.def.kind));
      if (a.def.time) head.appendChild(el('span', 'sc-when', a.def.time));
      var btn = el('button', 'sc-btn sc-btn-small' + (a.released ? ' sc-btn-orange' : ''), 'Show to players');
      btn.type = 'button';
      btn.addEventListener('click', function () { BB.releaseArtifact(a.def.id, 'manual'); BB.showArtifact(a.def.id); });
      head.appendChild(btn);
      row.appendChild(head);
      row.appendChild(el('p', 'sc-hint', 'Release: ' + describeTrigger(a.def.release)));
      pane.appendChild(row);
    });
  }

  function tabDebrief(pane, m) {
    var d = m.master.debrief;
    if (!d) { pane.appendChild(el('p', null, 'This scenario has no debrief section.')); return; }
    if (d.questions && d.questions.length) {
      pane.appendChild(heading('Questions'));
      var ol = el('ol', 'sc-list');
      d.questions.forEach(function (q) {
        var li = el('li'); li.appendChild(rt('span', q.text));
        var meta = [q.phase, q.audience, q.framework_ref].filter(Boolean);
        if (meta.length) li.appendChild(el('span', 'sc-when', ' (' + meta.join(' · ') + ')'));
        ol.appendChild(li);
      });
      pane.appendChild(ol);
    }
    (d.analysis || []).forEach(function (a) { pane.appendChild(rt('h4', a.element, 'sc-h')); pane.appendChild(bullets(a.points, function (t) { return rt('span', t); })); });
    if (d.key_lessons && d.key_lessons.length) { pane.appendChild(heading('Key lessons')); pane.appendChild(bullets(d.key_lessons, function (t) { return rt('span', t); })); }
    if (d.recommendations && d.recommendations.length) { pane.appendChild(heading('Recommendations')); pane.appendChild(bullets(d.recommendations, function (t) { return rt('span', t); })); }
  }

  function tabNotes(pane, m) {
    var f = m.master.facilitator || {};
    if (f.summary) { add(pane, heading('Summary'), rt('p', f.summary)); }
    if (f.ground_truth) { add(pane, heading('The hidden story'), rt('p', f.ground_truth)); }
    if (f.agenda && f.agenda.length) {
      var total = f.agenda.reduce(function (n, a) { return n + a.minutes; }, 0);
      pane.appendChild(heading('Agenda (' + total + ' min)'));
      pane.appendChild(bullets(f.agenda, function (a) { var w = el('span'); w.appendChild(el('strong', null, a.minutes + ' min ')); w.appendChild(rt('span', a.step)); return w; }));
    }
    if (f.setup_checklist && f.setup_checklist.length) { pane.appendChild(heading('Before you start')); pane.appendChild(bullets(f.setup_checklist, function (t) { return rt('span', t); })); }
    if (f.pitfalls && f.pitfalls.length) { pane.appendChild(heading('Pitfalls')); pane.appendChild(bullets(f.pitfalls, function (t) { return rt('span', t); })); }
    if (f.red_herrings && f.red_herrings.length) { pane.appendChild(heading('Red herrings')); pane.appendChild(bullets(f.red_herrings, function (t) { return rt('span', t); })); }
    var ex = m.sel.excluded.filter(function (x) { return x.response || x.why; });
    if (ex.length) {
      pane.appendChild(heading('If the team asks for a detection the organisation cannot do'));
      pane.appendChild(bullets(ex, function (x) {
        var w = el('span'); w.appendChild(el('strong', null, x.card.name + ': ')); w.appendChild(rt('span', x.response || x.why)); return w;
      }));
    }
    if (m.master.rationale) { add(pane, heading('Why these four are established'), rt('p', m.master.rationale)); }
    if (m.master.humanIndicators.length) {
      pane.appendChild(heading('Human indicators'));
      pane.appendChild(bullets(m.master.humanIndicators, function (h) {
        var w = el('span');
        var tag = [h.phase, h.category, h.seen_by && 'seen by ' + h.seen_by].filter(Boolean).join(' · ');
        if (tag) w.appendChild(el('span', 'sc-when', '[' + tag + '] '));
        w.appendChild(rt('span', h.text));
        return w;
      }));
    }
    if (!pane.childNodes.length) pane.appendChild(el('p', null, 'This scenario has no facilitator notes.'));
  }

  // ---- handout on the shared screen ---------------------------------------------------------------------------------
  function showHandout() {
    var S = BB.state();
    var a = S.artifacts.filter(function (x) { return x.def.id === S.shown; })[0];
    if (!a) return;
    var m = modal(BB.text(a.def.title) || 'Handout', 'sc-handout');
    var meta = [a.def.kind, a.def.time].filter(Boolean).join(' · ');
    if (meta) m.body.appendChild(el('p', 'sc-hint', meta));
    if (a.def.body) m.body.appendChild(el('pre', 'sc-pre', a.def.body));
    if (a.def.body_i18n) m.body.appendChild(rt('p', a.def.body_i18n, 'sc-read'));
    if (a.def.image) m.body.appendChild(el('p', 'sc-hint', 'Image: ' + a.def.image + ' (images are not part of a scenario file)'));
  }

  // ---- picker -----------------------------------------------------------------------------------------------------
  var indexData = null;

  function loadIndex() {
    if (indexData) return Promise.resolve(indexData);
    return fetch('scenarios/index.json', { cache: 'no-cache' }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then(function (j) { indexData = j; return j; });
  }

  var COVER_OK = /^data:image\/webp;base64,[A-Za-z0-9+\/=]+$/;

  // Two tabs: the public library (scenarios/index.json) and the team scenarios (one encrypted file, App/scenario-team.js).
  function openPicker() {
    var m = modal('Choose a scenario', 'sc-picker');
    var tabs = el('div', 'sc-tabs');
    tabs.setAttribute('role', 'tablist');
    var tPub = el('button', 'sc-tab on', 'Library'), tTeam = el('button', 'sc-tab', 'Team 🔒');
    [tPub, tTeam].forEach(function (t) { t.type = 'button'; t.setAttribute('role', 'tab'); });
    add(tabs, tPub, tTeam);
    var bar = el('div', 'sc-picker-bar');
    var intro = el('p', 'sc-hint');
    var grid = el('div', 'sc-grid');
    add(m.body, tabs, bar, intro, grid);

    function select(which) {
      tPub.classList.toggle('on', which === 'pub'); tTeam.classList.toggle('on', which === 'team');
      tPub.setAttribute('aria-selected', which === 'pub' ? 'true' : 'false'); tTeam.setAttribute('aria-selected', which === 'team' ? 'true' : 'false');
      empty(bar); empty(grid); empty(intro);
      if (which === 'pub') showLibrary(); else showTeam();
    }

    // entries: index-like objects; draws a language choice and the cards
    function fill(list) {
      var langs = [];
      list.forEach(function (s) { (s.languages || []).forEach(function (l) { if (langs.indexOf(l) < 0) langs.push(l); }); });
      var lang = BB.defaultLang(langs);
      if (langs.length > 1) {
        var sel = el('select', 'sc-lang');
        sel.setAttribute('aria-label', 'Language');
        langs.forEach(function (l) { var o = el('option', null, l.toUpperCase()); o.value = l; if (l === lang) o.selected = true; sel.appendChild(o); });
        sel.addEventListener('change', function () { lang = sel.value; BB.setLang(lang); draw(); });
        bar.appendChild(sel);
      }
      function draw() {
        empty(grid);
        list.sort(function (a, b) { return (a.order || 100) - (b.order || 100) || (a.id < b.id ? -1 : 1); });
        list.forEach(function (s) { grid.appendChild(pickerCard(s, lang, m)); });
      }
      draw();
    }

    function showLibrary() {
      intro.textContent = 'Each card is a ready-made incident. Click a card to read the briefing, then press Play: the game loads the right deck, the four attack cards and the four established detections.';
      grid.appendChild(el('p', null, 'Loading the library...'));
      loadIndex().then(function (idx) {
        var list = (idx.scenarios || []).slice();
        empty(grid);
        if (!list.length) { grid.appendChild(el('p', 'sc-lead', 'No public scenarios yet.')); return; }
        fill(list);
      }).catch(function (e) {
        empty(grid);
        grid.appendChild(el('p', 'sc-lead', 'The scenario library could not be loaded (' + (e.message || e) + ').'));
      });
    }

    function showTeam() {
      var T = root.BBTeam;
      if (T && T.isUnlocked()) return showTeamCards();
      intro.textContent = 'The team scenarios are for the Wildcard Group team: our own library, with the master layer, also the concepts. No client scenarios: those are never on this site. They are encrypted on this site and open in your browser with the team phrase. Nothing is stored: a reload locks them again.';
      var box = el('div', 'sc-unlock');
      var lab = el('label', null, 'Team phrase');
      var input = document.createElement('input');
      input.type = 'password'; input.id = 'sc-team-phrase'; input.className = 'sc-input';
      input.autocomplete = 'off'; input.spellcheck = false; input.setAttribute('autocapitalize', 'off'); input.setAttribute('autocorrect', 'off');
      lab.setAttribute('for', 'sc-team-phrase');
      var go = el('button', 'sc-btn sc-btn-orange', 'Unlock');
      go.type = 'button';
      var msg = el('p', 'sc-unlock-msg');
      msg.setAttribute('role', 'alert');
      add(box, lab, input, go, msg);
      grid.appendChild(box);
      var busy = false;
      function submit() {
        if (busy) return;
        var phrase = input.value;
        busy = true; go.disabled = true; msg.textContent = 'Opening...'; msg.className = 'sc-unlock-msg';
        T.unlock(phrase).then(function () {
          input.value = '';
          select('team');
        }, function (e) {
          // only our own messages are shown (e.team); the field is emptied whatever went wrong
          msg.textContent = (e && typeof e.team === 'string' && e.message) || 'The team scenarios could not be opened.';
          msg.className = 'sc-unlock-msg bad';
          input.value = '';
          input.focus();
        }).then(function () { busy = false; go.disabled = false; phrase = null; });
      }
      go.addEventListener('click', submit);
      input.addEventListener('keydown', function (ev) { if (ev.key === 'Enter') { ev.preventDefault(); submit(); } });
      setTimeout(function () { input.focus(); }, 0);
    }

    function showTeamCards() {
      var items = root.BBTeam.list();
      var builtOn = root.BBTeam.builtOn ? root.BBTeam.builtOn() : '';
      intro.textContent = items.length + ' team scenarios' + (builtOn ? ' (file of ' + builtOn + ')' : '') + ', unlocked in this page only. Not for a shared screen: use Present mode when the room can see your screen.';
      var lock = el('button', 'sc-btn sc-btn-ghost', 'Lock again');
      lock.type = 'button';
      lock.addEventListener('click', function () {
        // A team scenario that is in play stays in the page (panel, cards) after the list is locked. So locking with one
        // in play means leaving it: the page reloads, as with Reset.
        var S = BB.state();
        if (S.active && S.source === 'team') {
          if (!root.confirm('A team scenario is in play. Locking leaves it: the page reloads and you need the team phrase to open one again. Continue?')) return;
          BB.reset();
          return;
        }
        root.BBTeam.lock(); select('team');
      });
      bar.appendChild(lock);
      var list = items.map(function (it) {
        var j = it.json || {}, meta = j.meta || {}, pr = j.presentation || {};
        return { id: String(it.id || j.id), version: j.version || '', title: meta.title, subtitle: meta.subtitle, teaser: pr.teaser, cover_alt: pr.cover_alt,
                 accent: pr.accent, order: pr.order, deck: meta.deck, languages: meta.languages || ['en'], duration_minutes: meta.duration_minutes,
                 difficulty: meta.difficulty, coverUri: (typeof it.cover === 'string' && COVER_OK.test(it.cover)) ? it.cover : null,
                 team: { json: j, status: meta.status, classification: meta.classification } };
      });
      fill(list);
    }

    tPub.addEventListener('click', function () { select('pub'); });
    tTeam.addEventListener('click', function () { select('team'); });
    select('pub');
  }

  function playTeam(s, m) {
    if (typeof root.turn !== 'undefined' && root.turn < 10 && !root.confirm('A game is already in progress. The scenario starts a new game. Continue?')) return;
    m.close();
    BB.loadTeam(s.team.json).then(function (res) {
      if (!res.ok) showReport(res);
      else if (res.warnings.length) showReport({ title: 'Scenario loaded, with notes', errors: [], warnings: res.warnings, soft: true });
    }, function (e) {
      showReport({ title: 'The scenario could not be loaded', errors: [{ path: s.id, msg: String(e && e.message || e) }], warnings: [] });
    });
  }

  function pickerCard(s, lang, m) {
    var P = function (o) { return BB.pickIn(o, lang, s.languages); };
    var card = el('div', 'sc-card sc-' + (s.accent || 'teal'));
    var inner = el('div', 'sc-card-inner');
    var front = el('div', 'sc-face sc-front');
    var cover = el('div', 'sc-cover');
    if (s.team && !s.coverUri) cover.classList.add('sc-cover-none');
    if (s.cover || s.coverUri) {
      var img = el('img');
      img.src = s.coverUri || ('scenarios/' + s.cover + '?v=' + encodeURIComponent(s.version));
      img.alt = P(s.cover_alt).text;
      img.loading = 'lazy';
      img.addEventListener('error', function () { img.remove(); });
      cover.appendChild(img);
    }
    front.appendChild(cover);
    var main = el('div', 'sc-card-main');
    add(main, el('h3', null, P(s.title).text));
    if (s.subtitle) main.appendChild(el('p', 'sc-sub', P(s.subtitle).text));
    main.appendChild(el('p', 'sc-teaser', P(s.teaser).text));
    var c = [];
    if (s.duration_minutes) c.push(s.duration_minutes + ' min');
    if (s.difficulty) { var d = el('span', 'sc-chip sc-chip-teal', dots(s.difficulty)); d.title = 'Level ' + s.difficulty + ' of 5'; d.setAttribute('aria-label', 'Level ' + s.difficulty + ' of 5'); c.push(d); }
    c.push(BB.DECK_NAMES[s.deck] || s.deck || '');
    if (s.team) {
      var st = s.team.status, cl = s.team.classification;
      if (st && st !== 'approved') c.push(el('span', 'sc-chip sc-chip-orange', String(st).toUpperCase()));
      if (cl && cl !== 'public') c.push(el('span', 'sc-chip sc-chip-orange', String(cl).toUpperCase()));
    }
    var cw = el('div', 'sc-chips');
    c.forEach(function (x) { cw.appendChild(typeof x === 'string' ? el('span', 'sc-chip', x) : x); });
    main.appendChild(cw);
    var flip = el('button', 'sc-btn sc-flip', 'Read the briefing');
    flip.type = 'button';
    main.appendChild(flip);
    front.appendChild(main);

    var back = el('div', 'sc-face sc-backface');
    var backBody = el('div', 'sc-back-body');
    var actions = el('div', 'sc-actions');
    var play = el('button', 'sc-btn sc-btn-orange', 'Play');
    play.type = 'button';
    play.addEventListener('click', function () {
      if (s.team) { playTeam(s, m); return; }
      root.location.href = '?deck=' + encodeURIComponent(s.deck) + '&scenario=' + encodeURIComponent(s.id);
    });
    var again = el('button', 'sc-btn sc-btn-ghost', 'Back');
    again.type = 'button';
    add(actions, play, again);
    add(back, backBody, actions);
    add(inner, front, back);
    card.appendChild(inner);

    var loaded = false;
    function setFlipped(on) {
      card.classList.toggle('flipped', on);
      front.setAttribute('aria-hidden', on ? 'true' : 'false');
      back.setAttribute('aria-hidden', on ? 'false' : 'true');
      front.inert = on; back.inert = !on;
      (on ? play : flip).focus();
      if (on && !loaded) { loaded = true; loadBriefing(); }
    }
    setFlipped(false);
    function loadBriefing() {
      backBody.appendChild(el('p', null, 'Loading the briefing...'));
      (s.team ? Promise.resolve(s.team.json) : fetch('scenarios/' + s.public_file + '?v=' + encodeURIComponent(s.version), { cache: 'no-cache' })
        .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }))
        .then(function (j) {
          j.scene = j.scene || {}; j.meta = j.meta || {};
          empty(backBody);
          var langs = j.meta.languages || ['en'];
          function R(tag, obj, cls) { return rtIn(tag, obj, cls, lang, langs); }
          backBody.appendChild(el('h3', null, P(s.title).text));
          if (j.scene.lead_in) backBody.appendChild(R('p', j.scene.lead_in, 'sc-read'));
          var org = j.scene.organisation;
          if (org && (org.name || org.profile)) {
            var o = el('p', 'sc-orgline');
            if (org.name) o.appendChild(el('strong', null, org.name + '. '));
            if (org.profile) o.appendChild(R('span', org.profile));
            backBody.appendChild(o);
          }
          if (j.scene.starting_situation) { backBody.appendChild(el('h4', 'sc-h', 'Starting situation')); backBody.appendChild(R('p', j.scene.starting_situation)); }
          var obj = j.meta.exercise_objectives;
          if (obj && obj.length) { backBody.appendChild(el('h4', 'sc-h', 'Objectives')); backBody.appendChild(bullets(obj, function (t) { return R('span', t); })); }
          if (j.scene.roles && j.scene.roles.length) {
            backBody.appendChild(el('h4', 'sc-h', 'Roles'));
            var rw = el('div', 'sc-chips');
            j.scene.roles.forEach(function (r) { var ch = R('span', r.role, 'sc-chip'); rw.appendChild(ch); });
            backBody.appendChild(rw);
          }
        })
        .catch(function (e) { empty(backBody); backBody.appendChild(el('p', null, 'The briefing could not be loaded (' + (e.message || e) + ').')); });
    }
    flip.addEventListener('click', function () { setFlipped(true); });
    front.addEventListener('click', function (ev) { if (ev.target.closest('button')) return; setFlipped(true); });
    again.addEventListener('click', function () { setFlipped(false); });
    return card;
  }

  // ---- wiring ------------------------------------------------------------------------------------------------------
  function renderAll() { renderBanner(); renderBrief(); renderGM(); renderStory(); renderDue(); }

  // The round tokens (1, 2, 3 and x) start at the top left, where the scenario banner now is. A token that is still up
  // there is put just below the banner, once; after that it is the player's to drag anywhere, as in a game without a scenario.
  function moveTokens() {
    var tokens = document.querySelectorAll('.counter, .xcounter');
    for (var i = 0; i < tokens.length; i++) {
      if (tokens[i].offsetTop < 200) tokens[i].style.top = '200px';
    }
  }

  BB.on(function (type, d) {
    var S = BB.state();
    switch (type) {
      case 'loaded':
        $id('sc-controls').hidden = false;
        $id('sc-btn-gm').hidden = false;
        document.body.classList.add('sc-active');
        if (detectWin) detectWin.close();
        moveTokens();
        tab = 'story';
        uiOpen = {};
        renderAll();
        // the briefing opens by itself on a wide screen; on a smaller one it would cover the cards, so it waits for the button
        togglePanel('scpanel', root.innerWidth >= 1100);
        if (S.present) setPresent(true);
        break;
      case 'reveal':
        uiOpen[d.key] = true;
        renderGM();
        break;
      case 'flip':
        renderGM();
        break;
      case 'queue':
        renderDue();
        renderGM();
        break;
      case 'lang':
        renderAll();
        break;
      case 'custom': openDetections(); break;
      case 'detections':
        // the panels name the established and the unavailable detections
        renderBrief(); renderGM();
        if (detectWin) detectWin.draw();
        break;
      case 'toast': toast(d.msg); break;
      case 'report': showReport(d); break;
      case 'handout': showHandout(); break;
      case 'present': S.present = d.on; if (S.active) setPresent(d.on); break;
    }
  });

  function init() {
    $id('scenarioselectoropen').addEventListener('click', openPicker);
    $id('sc-btn-brief').addEventListener('click', function () { togglePanel('scpanel'); });
    $id('sc-btn-gm').addEventListener('click', function () { togglePanel('gmpanel'); });
    $id('sc-btn-story').addEventListener('click', function () { togglePanel('stpanel'); });
    $id('sc-btn-present').addEventListener('click', function () { setPresent(!document.body.classList.contains('sc-present')); });
    Array.prototype.forEach.call(document.querySelectorAll('[data-close]'), function (b) {
      b.addEventListener('click', function () { $id(b.getAttribute('data-close')).hidden = true; });
    });
    // draggable like the other panels (ui-script.js); the panels exist in index.html before ui-script.js runs
    if (root.dragElement) { root.dragElement($id('scpanel')); root.dragElement($id('gmpanel')); root.dragElement($id('stpanel')); }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();

  root.BBScenarioUI = { openPicker: openPicker, showReport: showReport, setPresent: setPresent };
})(window);
