// Wildcard Group, 1 December 2026; hardened 10 December 2026. The team scenarios: our own library (with the master layer)
// as ONE encrypted file, team/bundle.json. It opens in this browser with the team phrase (WebCrypto: PBKDF2-SHA256,
// AES-GCM 256). No login, no server. The decrypted scenarios live in the memory of this page only: nothing goes to
// localStorage, sessionStorage, IndexedDB or a cookie, and a reload locks them again. No client scenarios are in the file.
// Built by tools/build_team_bundle.mjs, which runs the same checks (checkEnvelope, aadOf).
(function (root) {
  'use strict';
  var FORMAT = 'bnb-team-bundle', VERSION = 2, MIN_ITER = 600000, MAX_ITER = 5000000;
  var MAX_PLAIN = 20 * 1024 * 1024;   // the unpacked payload
  var B64 = /^[A-Za-z0-9+/]+={0,2}$/;
  var BUILT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
  var bundle = null;      // [{id, json, cover}] once unlocked, in memory only
  var built = null;       // when the open bundle was built

  // Our own errors carry .team (the code): a DOMException has a .code of its own, so that name cannot be trusted.
  function fail(code, msg) { var e = new Error(msg); e.team = code; e.code = code; return e; }
  function badFormat() { return fail('format', 'The team file is not in the expected format.'); }

  function unb64(s) {
    if (typeof s !== 'string' || s.length % 4 !== 0 || !B64.test(s)) throw badFormat();
    var bin = atob(s), u = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return u;
  }

  // the header as the AAD: the same string as aadOf in tools/build_team_bundle.mjs
  function aadOf(env) {
    return [env.format, 'v' + env.v, env.kdf, env.hash, env.iter, env.salt, env.iv, env.built].join('|');
  }

  function supported() {
    return !!(root.crypto && root.crypto.subtle && root.TextEncoder && root.DecompressionStream && root.Blob && root.Response);
  }

  // gunzip with a limit on what comes out
  function gunzip(buf) {
    var reader = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
    var chunks = [], size = 0;
    function pump() {
      return reader.read().then(function (r) {
        if (r.done) return new Blob(chunks).text();
        size += r.value.byteLength;
        if (size > MAX_PLAIN) { reader.cancel(); throw badFormat(); }
        chunks.push(r.value);
        return pump();
      });
    }
    return pump();
  }

  function isItem(it) {
    return !!it && typeof it === 'object' && typeof it.id === 'string' && /^[a-z0-9-]{1,80}$/.test(it.id) &&
      !!it.json && typeof it.json === 'object' && !Array.isArray(it.json) && (it.cover === null || typeof it.cover === 'string');
  }

  // Resolves with the number of scenarios. Rejects with Error whose .team is 'unsupported', 'missing', 'format' or 'phrase'.
  function unlock(phrase) {
    if (!supported()) return Promise.reject(fail('unsupported', 'This browser cannot open the team scenarios (WebCrypto is needed, on https).'));
    phrase = String(phrase || '').normalize('NFKC').trim();
    if (!phrase) return Promise.reject(fail('phrase', 'Type the team phrase.'));
    var when = null;
    return fetch('team/bundle.json', { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw fail('missing', 'The team scenarios are not available on this site.');
      return r.json();
    }).then(function (env) {
      if (!env || typeof env !== 'object' || Array.isArray(env) || env.format !== FORMAT || env.v !== VERSION ||
          env.kdf !== 'PBKDF2' || env.hash !== 'SHA-256' || typeof env.iter !== 'number' || Math.floor(env.iter) !== env.iter ||
          env.iter < MIN_ITER || env.iter > MAX_ITER || typeof env.built !== 'string' || !BUILT.test(env.built)) throw badFormat();
      var salt = unb64(env.salt), iv = unb64(env.iv), ct = unb64(env.ct);
      if (salt.length !== 16 || iv.length !== 12 || ct.length < 17) throw badFormat();
      when = env.built;
      return crypto.subtle.importKey('raw', new TextEncoder().encode(phrase), 'PBKDF2', false, ['deriveKey']).then(function (km) {
        return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: salt, iterations: env.iter }, km,
          { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
      }).then(function (key) {
        return crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv, additionalData: new TextEncoder().encode(aadOf(env)) }, key, ct)
          .catch(function () { throw fail('phrase', 'That is not the team phrase.'); });
      });
    }).then(function (plain) {
      return gunzip(plain);
    }).then(function (text) {
      var data = JSON.parse(text);
      if (!data || typeof data !== 'object' || !Array.isArray(data.scenarios) || !data.scenarios.every(isItem)) throw badFormat();
      bundle = data.scenarios;
      built = when;
      return bundle.length;
    }).catch(function (e) {
      // one place for every error: our own pass, anything else (a parse error, a browser error) gets a plain message that
      // shows nothing of the file or of what was typed
      if (e && typeof e.team === 'string') throw e;
      throw fail('format', 'The team file could not be read.');
    });
  }

  function lock() { bundle = null; built = null; }
  function isUnlocked() { return !!bundle; }
  // list of {id, json, cover}, or [] while locked
  function list() { return bundle ? bundle.slice() : []; }
  // the day the open bundle was built (YYYY-MM-DD), or '' while locked
  function builtOn() { return built ? built.slice(0, 10) : ''; }

  root.BBTeam = { unlock: unlock, lock: lock, isUnlocked: isUnlocked, list: list, builtOn: builtOn, supported: supported };
})(window);
