'use strict';
/**
 * Fields of the SuiteCRM 8 create/edit form, in form order, used only to build the Get Fields JSON template.
 * The form is the `recordView` (detailviewdefs panels, with the edit view's displayParams merged); the web API returns
 * it through GraphQL moduleMetadata, so it needs the credential's web login. Returns null when it cannot be read.
 */
const crypto = require('crypto');
const { CREDENTIAL } = require('./shared');
const files = require('./files');

const cache = new Map();
const TTL = 5 * 60 * 1000;
const truthy = (v) => v === true || v === 1 || v === '1' || v === 'true';

/** [{ name, readOnly, def }] of the form cells, panels then tab sections, in order. */
function formCells(recordView) {
	const cells = [];
	const seen = new Set();
	const panels = [...(recordView?.panels || []), ...Object.values(recordView?.sections || {}).flatMap((s) => s?.panels || [])];
	for (const panel of panels) {
		for (const row of panel?.rows || []) {
			for (const col of row?.cols || []) {
				const name = col?.name || col?.fieldDefinition?.name;
				if (!name || seen.has(name)) continue;
				seen.add(name);
				const def = { ...(recordView.vardefs?.[name] || {}), ...(col.fieldDefinition || {}) };
				cells.push({ name, readOnly: truthy(def.readOnly) || truthy(col.readOnly), def });
			}
		}
	}
	return cells;
}

/**
 * Attribute names to write for the form, in order: relate cells become their id field (the name is ignored on
 * write), parent cells become parent_type + parent_id; read-only cells and fields V8 cannot write are left out.
 */
// set by SuiteCRM itself, or not settable through JSON (files and photos go through Upload File; full name is computed)
const AUTO_FIELDS = new Set(['date_entered', 'date_modified', 'created_by', 'modified_user_id', 'deleted', 'full_name']);
const NOT_JSON_TYPES = new Set(['file', 'image', 'photo', 'fullname', 'function', 'password']);

function formAttributes(cells, v8Fields, writable) {
	const out = [];
	const add = (n) => {
		const d = v8Fields[n];
		if (!d || AUTO_FIELDS.has(n) || NOT_JSON_TYPES.has(d.type) || !writable(n, d) || out.includes(n)) return;
		out.push(n);
	};
	for (const { name, readOnly, def } of cells) {
		if (readOnly || NOT_JSON_TYPES.has(def.type)) continue;
		if (def.type === 'relate' && def.id_name) add(def.id_name);
		else if (def.type === 'parent') { add(def.type_name || 'parent_type'); add(def.id_name || 'parent_id'); }
		else if (def.type !== 'relate') add(name);
	}
	return out;
}

async function formLayoutCells(ctx, module) {
	const c = await ctx.getCredentials(CREDENTIAL);
	const login = files.webLoginOf(c);
	if (!module || !login.user || !login.password) return null;
	const k = crypto.createHash('sha256').update([c.baseUrl, login.user, module].join('\u0000')).digest('hex');
	const hit = cache.get(k);
	if (hit && Date.now() - hit.at < TTL) return hit.cells;
	let cells = null;
	try {
		const web = await files.webSession(ctx);
		const data = await web.graphql('query moduleMetadata($id: ID!) { moduleMetadata(id: $id) { id _id recordView } }', { id: '/api/module-metadata/' + module });
		const view = data?.moduleMetadata?.recordView;
		if (view?.panels) cells = formCells(view);
	} catch (e) { cells = null; }
	cache.set(k, { at: Date.now(), cells });
	return cells;
}

module.exports = { formCells, formAttributes, formLayoutCells };
