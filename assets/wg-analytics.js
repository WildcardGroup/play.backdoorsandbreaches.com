/* Visit statistics for play.wildcardgroup.be (Wildcard Group, 20 October 2026; not part of the BHIS code).
   Plausible Analytics: EU-hosted, no cookies, no personal data.

   Since 10 December 2026 no script of Plausible is loaded. The team phrase is typed on the game page, and a script of a
   third party on that page could read it. This file sends the events itself, to Plausible's events endpoint, in the same
   form as Plausible's own script: a POST of {n, u, d, r, p, i} as text/plain. It only ever sends the address of the page,
   the referrer, the deck and the source of the visit. It reads nothing of the page and it never runs on another host than
   the site itself (not on localhost, not on a preview of a deploy).

   Every page: one pageview. ?src= is not a Plausible parameter, so it is passed on as utm_source (Plausible shows it under
   Sources). After a step inside the game (start page or /wildcard/ to the game) the referrer is our own domain, so the
   source of the visit is passed on from sessionStorage. A click on a link to another site is counted as
   "Outbound Link: Click", as Plausible's script did. Not sent any more: Plausible's engagement events (time on page and
   scroll depth) and file downloads.

   The game page also sends three custom events (they are goals in Plausible):
     "Game opened"           the game page loads, with either deck
     "Wildcard deck chosen"  the game page loads with Core V3.1 + Wildcard Group expansion
                             (start page, /wildcard/, or "Choose deck" in the game)
     "First card revealed"   the first card turned over, once per game page load
   Properties on all three: deck (CoreV3.1 or WildcardGroup) and source (?src=, ?utm_source=, ?ref=, the referring site,
   or "direct"). The BHIS engine is not changed: the card click is read in the capture phase, before flipCard() in
   App/index.html marks the card as flipped. */
(function () {
  var ENDPOINT = 'https://plausible.io/api/event', DOMAIN = 'play.wildcardgroup.be';

  function send(name, o) {
    o = o || {};
    if (location.hostname !== DOMAIN || navigator.webdriver) return;
    try { if (localStorage.getItem('plausible_ignore') === 'true') return; } catch (e) { /* storage blocked: count the visit */ }
    var body = { n: name, u: o.u || location.href, d: DOMAIN, r: document.referrer || null };
    if (o.props) body.p = o.props;
    if (o.interactive === false) body.i = false;
    try {
      fetch(ENDPOINT, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, keepalive: true, body: JSON.stringify(body) })
        .catch(function () { /* statistics never break the page */ });
    } catch (e) { /* no fetch: no statistics */ }
  }

  function clean(v) { return (v || '').replace(/[^a-z0-9_.-]/gi, '').slice(0, 60); }
  function remember(v) {
    try {
      if (v) sessionStorage.setItem('wg_play_src', v);
      else v = sessionStorage.getItem('wg_play_src') || '';
    } catch (e) { /* storage blocked: the value of this page alone still works */ }
    return v;
  }

  var url = new URL(location.href);
  var q = url.searchParams;
  var refHost = '';
  try { refHost = document.referrer ? new URL(document.referrer).hostname : ''; } catch (e) {}
  if (refHost === location.hostname) refHost = '';
  var src = clean(q.get('src'));
  var given = src || clean(q.get('utm_source')) || clean(q.get('ref')) || clean(q.get('source'));
  var source = remember(given || refHost) || 'direct';

  if (!q.has('utm_source') && (src || (!given && !refHost && source !== 'direct'))) q.set('utm_source', src || source);
  send('pageview', { u: url.href });

  // a click on a link to another site (also with the middle button)
  function outbound(e) {
    if (e.type === 'auxclick' && e.button !== 1) return;
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (a && a.host && a.host !== location.host && /^https?:$/.test(a.protocol)) send('Outbound Link: Click', { props: { url: a.href } });
  }
  document.addEventListener('click', outbound);
  document.addEventListener('auxclick', outbound);

  if (!document.querySelector('.cards__single')) return; // start page: pageview only

  // same choice and fallback as loaddeck() in deck-script.js
  var deck = q.get('deck');
  if (!deck) { try { deck = localStorage.getItem('deckKey'); } catch (e) {} }
  deck = deck === 'WildcardGroup' ? 'WildcardGroup' : 'CoreV3.1';
  var props = { deck: deck, source: source };

  // non-interactive: opening the page alone should not count as engagement (bounce rate)
  send('Game opened', { props: props, interactive: false });
  if (deck === 'WildcardGroup') send('Wildcard deck chosen', { props: props, interactive: false });

  var revealed = false;
  document.addEventListener('click', function (e) {
    if (revealed || !e.target.closest) return;
    var card = e.target.closest('[class^="cards__single"]');
    if (!card || card.getAttribute('state') === 'flipped') return;
    revealed = true;
    send('First card revealed', { props: props });
  }, true);
})();
