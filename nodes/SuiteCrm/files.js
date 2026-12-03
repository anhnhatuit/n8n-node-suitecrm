'use strict';
/**
 * File attachments (Notes, Documents and any module with a `file` field).
 *
 * SuiteCRM 8.10+ keeps files as "media objects" that only its web API (Symfony, session login + CSRF) can create;
 * files written through V8 (`filename` + base64 `filecontents`) land in legacy/upload only and do not show in the UI.
 * Two methods are offered:
 *   - media: web login → POST /api/<storage>-media-objects (multipart) → GraphQL saveRecord {field: {id}} links it.
 *   - v8:    POST/PATCH /Api/V8/module with filename + filecontents (SuiteCRM 7 and 8 before media objects).
 * Download needs the web session: GraphQL record → attributes[field].contentUrl → GET with the session cookies.
 */
const crypto = require('crypto');
const { normalizeBase, CREDENTIAL } = require('./shared');

// SuiteCRM's default upload_badext: never accepted, whatever the options say
const BLOCKED_EXT = ['php', 'php3', 'php4', 'php5', 'php6', 'php7', 'php8', 'phtml', 'phar', 'pl', 'cgi', 'py', 'asp', 'aspx', 'cfm', 'js', 'vbs', 'html', 'htm', 'shtml', 'sh', 'exe', 'bat', 'cmd'];

const STORAGE_PATH = {
	'private-documents': 'private-document-media-objects',
	'private-images': 'private-image-media-objects',
	'public-documents': 'public-document-media-objects',
	'public-images': 'public-image-media-objects',
	'archived-documents': 'archived-document-media-objects',
};

/* ───────────────────────── constraints ───────────────────────── */

const extOf = (name) => { const m = /\.([A-Za-z0-9]+)$/.exec(String(name || '')); return m ? m[1].toLowerCase() : ''; };

/** Throws a clear error when the file breaks a rule; checked before anything is sent to SuiteCRM. */
function checkFile({ fileName, size, maxSizeMb, allowedExtensions }) {
	if (!fileName) throw new Error('The file has no name; set File Name');
	const ext = extOf(fileName);
	if (!ext) throw new Error(`"${fileName}" has no extension; SuiteCRM rejects files without one. Set File Name, e.g. report.pdf`);
	if (BLOCKED_EXT.includes(ext)) throw new Error(`".${ext}" files are blocked by SuiteCRM for security`);
	const allowed = String(allowedExtensions || '').split(',').map((s) => s.trim().replace(/^\./, '').toLowerCase()).filter(Boolean);
	if (allowed.length && !allowed.includes(ext)) throw new Error(`".${ext}" is not in Allowed Extensions (${allowed.join(', ')})`);
	if (!size) throw new Error('The file is empty');
	const max = Number(maxSizeMb || 0) * 1024 * 1024;
	if (max && size > max) throw new Error(`The file is ${size < 1048576 ? `${Math.ceil(size / 1024)} KB` : `${(size / 1048576).toFixed(1)} MB`}; the limit is ${maxSizeMb} MB (Max File Size option; SuiteCRM's own upload_maxsize also applies)`);
}

/**
 * File fields of a module. V8 does not expose a field's storage, so media objects are assumed for `type: file` fields
 * when the CRM uses them (`media` = SuiteCRM 8.10+, recognised by the Notes `file` field it introduced).
 */
function fileFields(fields, media) {
	return Object.entries(fields)
		.filter(([n, d]) => d?.type === 'file' || (n === 'filename' && d?.type !== 'link'))
		.map(([n, d]) => ({ name: n, label: d?.label || n, storage: media && d?.type === 'file' ? 'private-documents' : '' }));
}

/** File fields worth offering: on SuiteCRM 8.10+ only the media ones when the module has any (Notes: `file`, not the
 * old `filename` text field). Media fields first. */
function usableFileFields(fields, media) {
	const all = fileFields(fields, media);
	const withStorage = all.filter((f) => f.storage);
	return media && withStorage.length ? withStorage : all;
}

/** Whether the CRM stores files as media objects (SuiteCRM 8.10+). */
async function usesMediaObjects(loadFields) {
	try { return (await loadFields('Notes'))?.file?.type === 'file'; } catch (e) { return false; }
}

/* ───────────────────────── web session (Symfony) ───────────────────────── */

const webSessions = new Map(); // credential hash → { jar, xsrf, at }
const SESSION_TTL = 20 * 60 * 1000;

const siteOf = (baseUrl) => normalizeBase(baseUrl).replace(/\/legacy$/i, '');

function webLoginOf(c) {
	const user = c.fileUsername || (c.auth === 'password' ? c.username : '');
	const password = c.filePassword || (c.auth === 'password' ? c.password : '');
	return { user, password };
}

class WebSession {
	constructor(c) {
		this.site = siteOf(c.baseUrl);
		this.timeout = c.timeout || 30000;
		this.login = webLoginOf(c);
		this.key = crypto.createHash('sha256').update([this.site, this.login.user, this.login.password].join('\u0000')).digest('hex');
		this.jar = new Map();
		this.xsrf = '';
	}

	keep(res) {
		const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [res.headers.get('set-cookie')].filter(Boolean);
		for (const line of list) {
			const [pair] = line.split(';');
			const i = pair.indexOf('=');
			if (i < 1) continue;
			const k = pair.slice(0, i).trim();
			const v = pair.slice(i + 1).trim();
			if (!v || v === 'deleted') this.jar.delete(k); else this.jar.set(k, v);
			if (k === 'XSRF-TOKEN') this.xsrf = decodeURIComponent(v); // rotates after responses
		}
	}

	async fetch(path, init = {}) {
		const headers = { ...init.headers, Cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ') };
		if (this.xsrf) headers['X-XSRF-TOKEN'] = this.xsrf;
		const res = await fetch(this.site + path, { ...init, headers, redirect: 'manual', signal: AbortSignal.timeout(this.timeout) });
		this.keep(res);
		return res;
	}

	async open() {
		const hit = webSessions.get(this.key);
		if (hit && Date.now() - hit.at < SESSION_TTL) { this.jar = new Map(hit.jar); this.xsrf = hit.xsrf; return; }
		await this.signIn();
	}

	async signIn() {
		if (!this.login.user || !this.login.password) {
			throw Object.assign(new Error('Files on SuiteCRM 8 need the web login: fill in "Web Login Username / Password" in the credential'), {
				description: 'SuiteCRM 8.10+ stores files as media objects that only its web API can create; OAuth tokens are not accepted there.',
			});
		}
		this.jar = new Map(); this.xsrf = '';
		await this.fetch('/', { method: 'GET' });
		if (!this.xsrf) throw new Error(`No XSRF-TOKEN cookie from ${this.site}/ — check the Base URL (SuiteCRM 8: https://your-crm/legacy)`);
		const res = await this.fetch('/login', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
			body: JSON.stringify({ username: this.login.user, password: this.login.password }),
		});
		const text = await res.text();
		let body = {};
		try { body = JSON.parse(text); } catch (e) { /* html */ }
		if (res.status === 429 || /too many/i.test(text)) throw new Error('SuiteCRM web login is rate limited (5 attempts / 30 minutes); wait and retry');
		if (!res.ok) throw new Error(`SuiteCRM web login failed (HTTP ${res.status}): ${body.error || body.message || text.slice(0, 200)}`);
		if (body.redirect) {
			// two-factor authentication, a forced password change or SSO: a workflow cannot complete it
			throw new Error(`The file transfer user cannot sign in without the browser (SuiteCRM asks to go to "${typeof body.redirect === 'string' ? body.redirect : JSON.stringify(body.redirect)}"). Use a dedicated user without 2FA/SSO.`);
		}
		if (body.active === false) throw new Error('SuiteCRM web login failed: ' + (body.message || 'wrong username or password'));
		this.save();
	}

	save() { webSessions.set(this.key, { jar: new Map(this.jar), xsrf: this.xsrf, at: Date.now() }); }

	/** Runs a request; signs in again once if the session expired. */
	async call(path, init, parse = 'json') {
		await this.open();
		for (let attempt = 0; ; attempt++) {
			const res = await this.fetch(path, typeof init === 'function' ? init() : init);
			if ((res.status === 401 || res.status === 403 || (res.status >= 300 && res.status < 400)) && attempt === 0) {
				webSessions.delete(this.key);
				await this.signIn();
				continue;
			}
			this.save();
			if (parse === 'raw') {
				if (!res.ok) throw new Error(`SuiteCRM ${res.status} on GET ${path}: ${(await res.text()).slice(0, 200)}`);
				return res;
			}
			const text = await res.text();
			let body;
			try { body = text ? JSON.parse(text) : {}; } catch (e) { body = { raw: text.slice(0, 300) }; }
			if (!res.ok) {
				const v = body?.violations?.map((x) => x.message).join('; ');
				throw new Error(`SuiteCRM ${res.status} on ${path}: ${v || body?.detail || body?.['hydra:description'] || body?.message || body.raw || ''}`);
			}
			return body;
		}
	}

	async graphql(query, variables) {
		const body = await this.call('/api/graphql', {
			method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ query, variables }),
		});
		if (body.errors?.length) throw new Error('SuiteCRM GraphQL: ' + body.errors.map((e) => e.debugMessage || e.message).join('; '));
		return body.data;
	}
}

const webSession = async (ctx) => new WebSession(await ctx.getCredentials(CREDENTIAL));

/* ───────────────────────── operations ───────────────────────── */

/** Uploads a buffer as a media object and links it to the record's file field through saveRecord. */
async function uploadMedia(web, { module, id, field, storage, buffer, fileName, mimeType }) {
	const path = STORAGE_PATH[storage || 'private-documents'];
	if (!path) throw new Error(`Unknown storage type "${storage}" on field ${field}`);
	const media = await web.call('/api/' + path, () => {
		const form = new FormData();
		form.append('parentType', module);
		form.append('parentField', field);
		form.append('file', new Blob([buffer], { type: mimeType || 'application/octet-stream' }), fileName);
		return { method: 'POST', headers: { Accept: 'application/ld+json' }, body: form };
	});
	const mediaId = media.id || String(media['@id'] || '').split('/').pop();
	if (!mediaId) throw new Error('SuiteCRM did not return the uploaded file id');
	const data = await web.graphql(
		'mutation saveRecord($input: saveRecordInput!) { saveRecord(input: $input) { record { id _id module attributes } } }',
		{ input: { module, _id: id, attributes: { id, [field]: { id: mediaId } } } },
	);
	const linked = data?.saveRecord?.record?.attributes?.[field];
	return { mediaId, contentUrl: linked?.contentUrl || media.contentUrl || '', file: linked || null };
}

/** Reads a record's file through the web session; returns { buffer, fileName, mimeType, info }. */
async function downloadMedia(web, { module, id, field }) {
	const data = await web.graphql(
		'query record($module: String!, $record: String!) { record(module: $module, record: $record) { id _id module attributes } }',
		{ module, record: id },
	);
	const attrs = data?.record?.attributes;
	if (!attrs) throw new Error(`${module} record ${id} was not found or the file transfer user cannot see it`);
	const f = attrs[field];
	const url = f && typeof f === 'object' ? f.contentUrl || f.attributes?.contentUrl : '';
	if (!url) return null;
	const path = /^https?:\/\//i.test(url) ? url.replace(web.site, '') : '/' + String(url).replace(/^\.?\/+/, '');
	const res = await web.call(path, { method: 'GET' }, 'raw');
	const buffer = Buffer.from(await res.arrayBuffer());
	const fromHeader = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(res.headers.get('content-disposition') || '')?.[1];
	const fileName = f.originalName || f.original_name || f.name || (fromHeader && decodeURIComponent(fromHeader)) || attrs.filename || 'file';
	return { buffer, fileName, mimeType: mimeOf(f, res.headers.get('content-type'), fileName), info: f };
}

/** A real MIME type: `f.type` is the JSON:API type ("media-objects"), and the content route may send a generic one. */
const MIME_BY_EXT = {
	pdf: 'application/pdf', txt: 'text/plain', csv: 'text/csv', html: 'text/html', json: 'application/json', xml: 'application/xml',
	png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
	doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
	xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
	ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
	zip: 'application/zip', mp3: 'audio/mpeg', mp4: 'video/mp4', eml: 'message/rfc822',
};
function mimeOf(f, header, fileName) {
	const real = (v) => typeof v === 'string' && /^[a-z]+\/[\w.+-]+/i.test(v) && !/octet-stream/i.test(v) ? v.split(';')[0].trim() : '';
	return real(f?.mimeType) || real(f?.mime_type) || real(f?.attributes?.mimeType) || real(header) || MIME_BY_EXT[extOf(fileName)] || 'application/octet-stream';
}

module.exports = { webLoginOf, checkFile, fileFields, usableFileFields, usesMediaObjects, webSession, uploadMedia, downloadMedia, extOf, BLOCKED_EXT, siteOf };
