'use strict';
/**
 * Shared by the SuiteCRM by Nhat Thieu node and its Trigger: API session (OAuth token cache, retries,
 * readable errors), module metadata (fields, labels, links) and the value conversions SuiteCRM's V8 API needs.
 */
const crypto = require('crypto');

const CREDENTIAL = 'mtsSuiteCrmApi';

/* ───────────────────────── API session ───────────────────────── */

// OAuth tokens shared by every node run in this n8n process, keyed by a hash of the credential.
const tokenCache = new Map();

function normalizeBase(baseUrl) {
	const base = String(baseUrl || '').replace(/\/+$/, '');
	if (!/^https?:\/\//i.test(base)) throw new Error('Invalid base URL: it must start with http:// or https://');
	return base;
}

function cacheKey(c) {
	return crypto.createHash('sha256')
		.update([c.baseUrl, c.auth, c.clientId, c.clientSecret, c.username, c.password, c.token, c.headerValue].join('\u0000'))
		.digest('hex');
}

/** Request an OAuth2 token. `post(url, body)` abstracts the HTTP client (n8n helpers or fetch). */
async function fetchToken(c, base, post) {
	const auth = c.auth || 'client_credentials';
	const token = await post(base + '/Api/access_token', {
		grant_type: auth,
		client_id: c.clientId,
		client_secret: c.clientSecret,
		...(auth === 'password' ? { username: c.username, password: c.password } : {}),
	});
	if (!token || !token.access_token) throw new Error('SuiteCRM did not return an access token');
	return { header: 'Bearer ' + token.access_token, expiry: Date.now() + Math.max(1, Number(token.expires_in || 300) - 30) * 1000 };
}

const statusOf = (e) => Number(e?.statusCode || e?.httpCode || e?.response?.status || e?.response?.statusCode || e?.cause?.response?.status) || 0;

/** The `errors.detail` SuiteCRM puts in its error responses, wherever the HTTP client left the body. */
function errorDetail(e) {
	for (let b of [e?.response?.data, e?.response?.body, e?.error, e?.cause?.response?.data, e?.description]) {
		if (typeof b === 'string') { try { b = JSON.parse(b); } catch (x) { if (b.trim()) return b.slice(0, 500); continue; } }
		const err = b?.errors;
		const one = Array.isArray(err) ? err[0] : err;
		if (one?.detail || one?.title) return String(one.detail || one.title);
		if (b?.message || b?.error_description || b?.hint) return String(b.error_description || b.message || b.hint);
	}
	return '';
}

/** Hints for the errors people hit most, from the V8 error table. */
function errorHint(detail, status) {
	if (/Not Allowed|does not have access to this module/i.test(detail)) return 'The module must be shown as a tab for the API user (Admin → Display Modules and Subpanels, the user\'s hidden tabs, and roles). Use the module name, e.g. Accounts or AOS_Quotes.';
	if (/Database failure/i.test(detail)) return 'Filtering or sorting on a non-database field (e.g. a relate or *_name field) is not supported by SuiteCRM.';
	if (/option "sort"/i.test(detail)) return 'SuiteCRM sorts by one field only.';
	if (/Cannot load relationship/i.test(detail)) return 'The relationship (link) name does not exist on this module; pick it from the list.';
	if (/is not found/i.test(detail)) return 'The record does not exist, was deleted, or the API user cannot see it.';
	if (status === 405) return 'Wrong method for this URL (SuiteCRM updates through PATCH /module with the id in the body).';
	if (status === 401) return 'Check the credential (client ID, secret and grant type of the OAuth2 client).';
	return '';
}

/** Turns an HTTP failure into an Error carrying SuiteCRM's own message. */
function apiError(e, method, path) {
	const status = statusOf(e);
	const detail = errorDetail(e);
	if (!status && !detail) return e;
	const err = new Error(`SuiteCRM ${status || ''} on ${method} ${path}: ${detail || e.message}`.replace('SuiteCRM  on', 'SuiteCRM error on'));
	err.statusCode = status;
	err.detail = detail;
	err.description = errorHint(detail, status) || undefined;
	return err;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Returns req(method, path, qs, body) bound to the node's SuiteCRM credential. GET requests are retried on
 * 429/502/503/504; any request is retried once on 401 with a fresh token (the request was not processed).
 * Writes are never retried on other errors, so a create cannot run twice.
 */
async function session(ctx) {
	const c = await ctx.getCredentials(CREDENTIAL);
	const base = normalizeBase(c.baseUrl);
	const auth = c.auth || 'client_credentials';
	const timeout = c.timeout || 30000;
	const oauth = auth === 'client_credentials' || auth === 'password';
	const key = oauth ? cacheKey(c) : null;
	const headers = { Accept: 'application/vnd.api+json', 'Content-Type': 'application/vnd.api+json' };
	const post = (url, body) => ctx.helpers.httpRequest({ method: 'POST', url, body, json: true, disableFollowRedirect: true, timeout });

	let pending = null; // one token request at a time when items run in parallel
	async function authorize(force) {
		if (auth === 'bearer') headers.Authorization = 'Bearer ' + c.token;
		else if (auth === 'basic') headers.Authorization = 'Basic ' + Buffer.from(c.username + ':' + c.password).toString('base64');
		else if (auth === 'header') headers[c.headerName] = c.headerValue;
		else {
			let t = tokenCache.get(key);
			if (force || !t || Date.now() >= t.expiry) {
				pending ??= fetchToken(c, base, post).catch((e) => { throw apiError(e, 'POST', 'access_token'); }).finally(() => { pending = null; });
				t = await pending;
				tokenCache.set(key, t);
			}
			headers.Authorization = t.header;
		}
	}
	await authorize(false);

	const req = async (method, path, qs = {}, body) => {
		if (oauth && Date.now() >= (tokenCache.get(key)?.expiry || 0)) await authorize(true);
		for (let attempt = 0; ; attempt++) {
			try {
				return await ctx.helpers.httpRequest({
					method, url: base + '/Api/V8/' + path, qs, headers: { ...headers },
					...(body === undefined ? {} : { body }),
					json: true, disableFollowRedirect: true, timeout,
				});
			} catch (e) {
				const status = statusOf(e);
				if (attempt === 0 && status === 401 && oauth) { await authorize(true); continue; }
				if (attempt < 3 && (status === 429 || (method === 'GET' && [502, 503, 504].includes(status)))) {
					await sleep(500 * 2 ** attempt);
					continue;
				}
				throw apiError(e, method, path);
			}
		}
	};
	req.credentialKey = cacheKey(c);
	return req;
}

/* ───────────────────────── metadata ───────────────────────── */

const metaCache = new Map(); // `${credential}|${module}` → { at, fields }
const META_TTL = 5 * 60 * 1000;

/** Turns a label key into words when SuiteCRM has no translated label for it: LBL_BILLING_CITY → "Billing City". */
const labelFromKey = (key, name) => {
	const words = String(key || name).replace(/^LBL_/i, '').replace(/_c$/i, '').split(/[_\s]+/).filter(Boolean);
	return words.map((w) => w[0].toUpperCase() + w.slice(1).toLowerCase()).join(' ');
};

/**
 * Translated labels the API user can see, in their CRM language, from the list view columns and search
 * definitions of the module. Endpoints missing on older SuiteCRM versions are skipped.
 */
async function translatedLabels(req, module) {
	const labels = {};
	const listView = new Set();
	const clean = (s) => String(s || '').replace(/\s*:\s*$/, '').trim();
	try {
		const cols = await req('GET', 'listview/columns/' + encodeURIComponent(module));
		for (const c of Array.isArray(cols) ? cols : cols?.data || []) {
			const name = String(c.fieldName || c.name || '').toLowerCase();
			if (!name) continue;
			if (clean(c.label)) labels[name] = clean(c.label);
			if (c.default !== false) listView.add(name);
		}
	} catch (e) { /* not available */ }
	try {
		const defs = (await req('GET', 'search-defs/module/' + encodeURIComponent(module)))?.data?.attributes || {};
		for (const group of ['basic', 'advanced']) {
			for (const f of defs[group] || []) {
				const name = String(f.name || '').toLowerCase();
				if (name && clean(f.label) && !labels[name]) labels[name] = clean(f.label);
			}
		}
	} catch (e) { /* not available */ }
	return { labels, listView };
}

/** Field definitions of a module, each with `label` (translated when SuiteCRM exposes it) and `inListView`. */
async function moduleFields(ctx, module, req) {
	if (!module) return {};
	const c = await ctx.getCredentials(CREDENTIAL);
	const k = cacheKey(c) + '|' + module;
	const hit = metaCache.get(k);
	if (hit && Date.now() - hit.at < META_TTL) return hit.fields;
	req ??= await session(ctx);
	const r = await req('GET', 'meta/fields/' + encodeURIComponent(module));
	const { labels, listView } = await translatedLabels(req, module);
	const fields = {};
	for (const [name, def] of Object.entries(r?.data?.attributes || {})) {
		fields[name] = { ...def, label: labels[name] || labelFromKey(def?.vname, name), inListView: listView.has(name) };
	}
	metaCache.set(k, { at: Date.now(), fields });
	return fields;
}

/** Same as moduleFields, but returns {} instead of failing (conversions are best effort). */
async function moduleFieldsSafe(ctx, module, req) {
	try { return await moduleFields(ctx, module, req); } catch (e) { return {}; }
}

// Modules V8 can call that GET /meta/modules does not list.
const UNLISTED_MODULES = ['Users', 'Employees', 'Prospects', 'ProspectLists'];

async function listModules(req) {
	const r = await req('GET', 'meta/modules');
	const d = r.data || r;
	const entries = Array.isArray(d)
		? d.map((x) => [typeof x === 'string' ? x : x.attributes?.name || x.id || x.name, {}])
		: Object.entries(d.attributes || d);
	const names = new Set(entries.map(([n]) => n));
	for (const n of UNLISTED_MODULES) if (!names.has(n)) entries.push([n, { label: n, unlisted: true }]);
	return entries.filter(([n]) => n)
		.map(([n, m]) => ({
			name: m?.label && m.label !== n ? `${m.label} (${n})` : n,
			value: n,
			...(m?.unlisted ? { description: 'Not listed by SuiteCRM; works if the API user may access it' } : {}),
		}))
		.sort((a, b) => a.name.localeCompare(b.name));
}

const isLink = (d) => d.type === 'link';
// every field but links and the record's own id (foreign keys such as account_id stay writable)
const writable = (n, d) => !isLink(d) && n !== 'id';
const queryable = (n, d) => !isLink(d) && d.source !== 'non-db';
const fieldTitle = (name, def) => (def.label ? `${def.label} (${name})` : name);

/* ───────────────────────── value conversions ───────────────────────── */

const NUMBER_TYPES = new Set(['int', 'integer', 'float', 'double', 'decimal', 'currency', 'long', 'ulong', 'tinyint', 'short']);
const typeOf = (d) => (d && (d.type || d.dbType)) || '';
const isNumberField = (d) => NUMBER_TYPES.has(d?.type) || NUMBER_TYPES.has(d?.dbType);
const isDateTime = (d) => /^datetime/.test(typeOf(d));
const isDate = (d) => typeOf(d) === 'date';
const isBool = (d) => typeOf(d) === 'bool';
const isMulti = (d) => typeOf(d) === 'multienum';

const pad = (n) => String(n).padStart(2, '0');
const dbDateTime = (dt) => `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())} ${pad(dt.getUTCHours())}:${pad(dt.getUTCMinutes())}:${pad(dt.getUTCSeconds())}`;

/** A Date from a JS Date, a Luxon DateTime, epoch millis or an ISO-like string (no zone = UTC); null otherwise. */
function toDate(v) {
	if (v instanceof Date) return isNaN(v) ? null : v;
	if (v && typeof v === 'object' && typeof v.toJSDate === 'function') return v.toJSDate();
	if (typeof v === 'number' && v > 1e11) return new Date(v);
	if (typeof v !== 'string') return null;
	const s = v.trim();
	const m = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2})?)(\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i.exec(s);
	if (!m) return null;
	const zone = m[4] ? (m[4].toUpperCase() === 'Z' ? 'Z' : m[4].replace(/^([+-]\d{2})(\d{2})$/, '$1:$2')) : 'Z';
	const d = new Date(`${m[1]}T${m[2] ? (m[2].length === 5 ? m[2] + ':00' : m[2]) : '00:00:00'}${m[3] || ''}${zone}`);
	return isNaN(d) ? null : d;
}

/**
 * A value as SuiteCRM's V8 API stores it. ISO 8601 datetimes are saved EMPTY by SuiteCRM, so datetime fields
 * get `yyyy-MM-dd HH:mm:ss` in UTC and date fields `yyyy-MM-dd`; multienum arrays become `^a^,^b^`.
 */
function toCrmValue(def, v) {
	if (v === undefined || v === null || !def) return v;
	if (isDateTime(def)) {
		if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(v.trim())) return v.trim();
		const d = toDate(v);
		return d ? dbDateTime(d) : v;
	}
	if (isDate(def)) {
		if (typeof v === 'string') { const m = /^(\d{4}-\d{2}-\d{2})/.exec(v.trim()); if (m) return m[1]; }
		const d = toDate(v);
		return d ? dbDateTime(d).slice(0, 10) : v;
	}
	if (isMulti(def)) {
		const list = Array.isArray(v) ? v : typeof v === 'string' && !v.includes('^') && v.includes(',') ? v.split(',') : null;
		return list ? list.map((x) => String(x).trim()).filter((x) => x !== '').map((x) => `^${x}^`).join(',') : v;
	}
	if (isBool(def) && typeof v === 'boolean') return v ? '1' : '0';
	return v;
}

/** Attributes converted with the module's field types (unknown fields untouched). */
function toCrmAttributes(fields, attrs) {
	const out = {};
	for (const [k, v] of Object.entries(attrs)) out[k] = toCrmValue(fields[k], v);
	return out;
}

/** A filter value as SuiteCRM compares it: bool as 1/0 (`true` would match 0), datetimes in UTC db format. */
function toFilterValue(def, v) {
	if (isBool(def)) {
		if (v === true || /^(true|yes|on)$/i.test(String(v))) return '1';
		if (v === false || /^(false|no|off)$/i.test(String(v))) return '0';
	}
	if (isDateTime(def) || isDate(def)) return toCrmValue(def, v);
	return v;
}

const decodeHtml = (s) => s.replace(/&(lt|gt|quot|#0?39|apos|nbsp|#(\d+));/g, (m, n, code) => (
	{ lt: '<', gt: '>', quot: '"', '#039': "'", '#39': "'", apos: "'", nbsp: ' ' }[n] ?? (code ? String.fromCharCode(Number(code)) : m)
)).replace(/&amp;/g, '&');

/**
 * Cleans the values SuiteCRM returns: HTML entities decoded, numbers and booleans typed, multienum as arrays.
 * `fields` may be empty (related records of an unknown module): then only entities and ^a^,^b^ lists are handled.
 */
function cleanAttributes(fields, attrs) {
	const out = {};
	for (const [k, v] of Object.entries(attrs || {})) {
		const d = fields[k];
		let x = v;
		if (typeof x === 'string') {
			x = decodeHtml(x);
			if (/^\^.*\^$/.test(x) && (!d || isMulti(d))) x = x.split(',').map((s) => s.replace(/^\^|\^$/g, ''));
			else if (d && isNumberField(d) && x.trim() !== '' && !isNaN(Number(x))) x = Number(x);
			else if (d && isBool(d) && /^(0|1)$/.test(x)) x = x === '1';
		}
		out[k] = x;
	}
	return out;
}

module.exports = {
	CREDENTIAL, session, normalizeBase, fetchToken, cacheKey, apiError,
	moduleFields, moduleFieldsSafe, listModules, labelFromKey,
	isLink, writable, queryable, fieldTitle, typeOf, isNumberField, isDateTime, isDate, isBool, isMulti,
	toDate, dbDateTime, toCrmValue, toCrmAttributes, toFilterValue, cleanAttributes, decodeHtml, sleep,
};
