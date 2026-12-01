// Scenario schema validator for the Wildcard Group edition (new file, 1 December 2026, GNU GPL v3).
//
// A small JSON Schema checker for the scenario files (schema/scenario.v0.2.json and schema/scenario-public.v0.2.json),
// written for the subset of keywords those schemas use. It runs in the browser so that a scenario file chosen with
// "Load your own scenario" is checked without leaving the page. tools/build_scenarios.py has the same checks in Python.
//
// Supported: type, enum, const, pattern, minLength, maxLength, minimum, maximum, required, properties, additionalProperties
// (false or a schema), propertyNames (enum), minProperties, items, minItems, maxItems, uniqueItems, $ref ("#/..."),
// allOf, oneOf, if/then, format "date". Annotations (title, description, default, x-*) are ignored.
(function (root) {
  'use strict';

  var MAX_ERRORS = 40;

  function typeOf(v) {
    if (v === null) return 'null';
    if (Array.isArray(v)) return 'array';
    if (typeof v === 'number') return Math.floor(v) === v ? 'integer' : 'number';
    return typeof v;
  }
  function typeOk(t, v) {
    var a = typeOf(v);
    return a === t || (t === 'number' && a === 'integer');
  }
  function deepEqual(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

  function deref(rootSchema, ref) {
    if (ref.indexOf('#/') !== 0) throw new Error('Unsupported $ref: ' + ref);
    var node = rootSchema;
    ref.slice(2).split('/').forEach(function (part) {
      node = node[decodeURIComponent(part).replace(/~1/g, '/').replace(/~0/g, '~')];
      if (node === undefined) throw new Error('Unresolved $ref: ' + ref);
    });
    return node;
  }

  function show(v) {
    var s = JSON.stringify(v);
    return s && s.length > 60 ? s.slice(0, 57) + '...' : s;
  }

  function check(rootSchema, s, v, path, errs) {
    if (errs.length >= MAX_ERRORS) return;
    if (s === true || s === undefined) return;
    if (s === false) { errs.push({ path: path, msg: 'is not allowed' }); return; }

    function fail(msg) { if (errs.length < MAX_ERRORS) errs.push({ path: path || '(file)', msg: msg }); }

    if (s.$ref) check(rootSchema, deref(rootSchema, s.$ref), v, path, errs);

    if (s.type !== undefined) {
      var types = Array.isArray(s.type) ? s.type : [s.type];
      var ok = types.some(function (t) { return typeOk(t, v); });
      if (!ok) { fail('should be ' + types.join(' or ') + ', not ' + typeOf(v)); return; }
    }
    if (s.const !== undefined && !deepEqual(s.const, v)) fail('should be ' + show(s.const));
    if (s.enum && !s.enum.some(function (e) { return deepEqual(e, v); })) fail('should be one of ' + show(s.enum) + ', not ' + show(v));

    var t = typeOf(v);
    if (t === 'string') {
      if (s.minLength !== undefined && v.length < s.minLength) fail('is too short (minimum ' + s.minLength + ' characters)');
      if (s.maxLength !== undefined && v.length > s.maxLength) fail('is too long (' + v.length + ' characters, maximum ' + s.maxLength + ')');
      if (s.pattern && !new RegExp(s.pattern).test(v)) fail('has an invalid format: ' + show(v));
      if (s.format === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(v)) fail('should be a date (YYYY-MM-DD)');
    }
    if (t === 'integer' || t === 'number') {
      if (s.minimum !== undefined && v < s.minimum) fail('should be at least ' + s.minimum);
      if (s.maximum !== undefined && v > s.maximum) fail('should be at most ' + s.maximum);
    }
    if (t === 'array') {
      if (s.minItems !== undefined && v.length < s.minItems) fail('needs at least ' + s.minItems + ' items');
      if (s.maxItems !== undefined && v.length > s.maxItems) fail('has more than ' + s.maxItems + ' items');
      if (s.uniqueItems) {
        var seen = {};
        v.forEach(function (it) { var k = JSON.stringify(it); if (seen[k]) fail('has a duplicate item ' + show(it)); seen[k] = true; });
      }
      if (s.items) v.forEach(function (it, i) { check(rootSchema, s.items, it, path + '[' + i + ']', errs); });
    }
    if (t === 'object') {
      var keys = Object.keys(v);
      if (s.minProperties !== undefined && keys.length < s.minProperties) fail('needs at least ' + s.minProperties + ' property');
      (s.required || []).forEach(function (k) { if (!(k in v)) fail('is missing "' + k + '"'); });
      if (s.propertyNames && s.propertyNames.enum) {
        keys.forEach(function (k) { if (s.propertyNames.enum.indexOf(k) < 0) errs.length < MAX_ERRORS && errs.push({ path: path || '(file)', msg: 'has an unknown key "' + k + '" (allowed: ' + s.propertyNames.enum.join(', ') + ')' }); });
      }
      var props = s.properties || {};
      keys.forEach(function (k) {
        var p = path ? path + '.' + k : k;
        if (Object.prototype.hasOwnProperty.call(props, k)) {
          check(rootSchema, props[k], v[k], p, errs);
        } else if (s.additionalProperties === false) {
          if (errs.length < MAX_ERRORS) errs.push({ path: path || '(file)', msg: 'has an unknown property "' + k + '"' });
        } else if (s.additionalProperties && typeof s.additionalProperties === 'object') {
          check(rootSchema, s.additionalProperties, v[k], p, errs);
        }
      });
    }
    (s.allOf || []).forEach(function (sub) { check(rootSchema, sub, v, path, errs); });
    if (s.oneOf) {
      var n = s.oneOf.filter(function (sub) { var e = []; check(rootSchema, sub, v, path, e); return e.length === 0; }).length;
      if (n !== 1) fail(n === 0 ? 'does not match any of the allowed shapes' : 'matches more than one of the allowed shapes (use only one)');
    }
    if (s.if) {
      var e2 = [];
      check(rootSchema, s.if, v, path, e2);
      if (e2.length === 0 && s.then) check(rootSchema, s.then, v, path, errs);
      else if (e2.length > 0 && s.else) check(rootSchema, s.else, v, path, errs);
    }
  }

  // validate(schema, data) -> array of {path, msg}; empty when the data is valid
  function validate(schema, data) {
    var errs = [];
    check(schema, schema, data, '', errs);
    return errs;
  }

  root.BBSchema = { validate: validate };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.BBSchema;
})(typeof window !== 'undefined' ? window : globalThis);
