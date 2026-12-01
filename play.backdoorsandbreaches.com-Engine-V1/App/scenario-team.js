// Wildcard Group, 1 December 2026. The team scenarios: the whole private library (with the master layer) as ONE encrypted
// file, team/bundle.json. It opens in this browser with the team phrase (WebCrypto: PBKDF2-SHA256, AES-GCM 256). No login,
// no server. The decrypted scenarios live in the memory of this page only: nothing goes to localStorage, sessionStorage,
// IndexedDB or a cookie, and a reload locks them again. Built by tools/build_team_bundle.mjs.
(function (root) {
  'use strict';
  var FORMAT = 'bnb-team-bundle', AAD = 'bnb-team-bundle/v1', MIN_ITER = 600000, MAX_ITER = 5000000;
  var bundle = null;      // [{id, json, cover}] once unlocked, in memory only

  function unb64(s) {
    var bin = atob(s), u = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return u;
  }

  function supported() {
    return !!(root.crypto && root.crypto.subtle && root.TextEncoder && root.DecompressionStream && root.Blob && root.Response);
  }

  function gunzip(buf) {
    var stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Response(stream).text();
  }

  // Resolves with the number of scenarios. Rejects with Error whose .code is 'unsupported', 'missing', 'format' or 'phrase'.
  function unlock(phrase) {
    function fail(code, msg) { var e = new Error(msg); e.code = code; return e; }
    if (!supported()) return Promise.reject(fail('unsupported', 'This browser cannot open the team scenarios (WebCrypto is needed, on https).'));
    phrase = String(phrase || '').normalize('NFKC').trim();
    if (!phrase) return Promise.reject(fail('phrase', 'Type the team phrase.'));
    return fetch('team/bundle.json', { cache: 'no-cache' }).then(function (r) {
      if (!r.ok) throw fail('missing', 'The team scenarios are not available on this site.');
      return r.json();
    }).then(function (env) {
      if (!env || env.format !== FORMAT || env.v !== 1 || env.kdf !== 'PBKDF2' || env.hash !== 'SHA-256' ||
          typeof env.iter !== 'number' || env.iter < MIN_ITER || env.iter > MAX_ITER || env.aad !== AAD) {
        throw fail('format', 'The team file is not in the expected format.');
      }
      var salt = unb64(env.salt), iv = unb64(env.iv), ct = unb64(env.ct);
      return crypto.subtle.importKey('raw', new TextEncoder().encode(phrase), 'PBKDF2', false, ['deriveKey']).then(function (km) {
        return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: salt, iterations: env.iter }, km,
          { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
      }).then(function (key) {
        return crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv, additionalData: new TextEncoder().encode(env.aad) }, key, ct)
          .catch(function () { throw fail('phrase', 'That is not the team phrase.'); });
      });
    }).then(function (plain) {
      return gunzip(plain);
    }).then(function (text) {
      var data = JSON.parse(text);
      if (!data || !Array.isArray(data.scenarios)) throw fail('format', 'The team file is not in the expected format.');
      bundle = data.scenarios;
      return bundle.length;
    }, function (e) {
      if (e && e.code) throw e;
      throw fail('format', 'The team file could not be read.');
    });
  }

  function lock() { bundle = null; }
  function isUnlocked() { return !!bundle; }
  // list of {id, json, cover}, or [] while locked
  function list() { return bundle ? bundle.slice() : []; }

  root.BBTeam = { unlock: unlock, lock: lock, isUnlocked: isUnlocked, list: list, supported: supported };
})(window);
