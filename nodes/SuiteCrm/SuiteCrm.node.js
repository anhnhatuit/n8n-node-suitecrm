'use strict';
const { NodeOperationError } = require('n8n-workflow');
const {
	session, normalizeBase, fetchToken, moduleFields, moduleFieldsSafe, listModules,
	isLink, writable, queryable, fieldTitle, typeOf, isNumberField, isMulti,
	toCrmAttributes, toFilterValue, cleanAttributes, CREDENTIAL,
} = require('./shared');
const files = require('./files');
const { guessRelates } = require('./relate');
const { formAttributes, formLayoutCells } = require('./template');

/* ───────────────────────── metadata helpers ───────────────────────── */

/** Dropdown options built only from the module's metadata, by label. */
function fieldOptions(fields, filter) {
	return Object.entries(fields)
		.filter(([name, def]) => filter(name, def || {}))
		.map(([name, def]) => ({
			name: fieldTitle(name, def),
			value: name,
			description: [def.type || def.dbType, def.len && `max ${def.len}`, def.options && `list ${def.options}`, def.comment].filter(Boolean).join(' · '),
		}))
		.sort((a, b) => a.name.localeCompare(b.name));
}

/** Relate fields of a module with their target module, from the V8 metadata. */
async function relateTargets(ctx, module, req) {
	const fields = await moduleFieldsSafe(ctx, module, req);
	const names = (await listModules(req)).map((o) => o.value);
	return guessRelates(fields, names);
}

/** Example value for a field type, used in the Get Fields JSON template (in the format SuiteCRM stores). */
function sampleValue(def) {
	const t = typeOf(def);
	if (isNumberField(def)) return 0;
	if (t === 'bool') return false;
	if (t === 'date') return 'YYYY-MM-DD';
	if (/^datetime/.test(t)) return 'YYYY-MM-DD HH:mm:ss';
	if (t === 'multienum') return [];
	return '';
}

/** Get Fields (simplified): a ready-to-edit JSON body, a reference table of the writable fields, and the links. */
function fieldsReference(module, fields, formCells = null) {
	const rows = Object.entries(fields)
		.filter(([n, d]) => writable(n, d))
		.map(([name, d]) => ({
			name, label: d.label, type: d.type || d.dbType,
			...(d.len ? { maxLength: Number(d.len) || d.len } : {}),
			...(d.options ? { dropdownList: d.options } : {}),
			...(d.source === 'non-db' ? { filterable: false } : {}),
			...(d.comment ? { comment: d.comment } : {}),
		}))
		.sort((a, b) => a.name.localeCompare(b.name));
	const links = Object.entries(fields).filter(([, d]) => isLink(d))
		.map(([name, d]) => ({ name, label: d.label, ...(d.relationship ? { relationship: d.relationship } : {}) }))
		.sort((a, b) => a.name.localeCompare(b.name));

	// starter body: the create/edit form in its order when it can be read (web login, SuiteCRM 8)
	const fromForm = formCells ? formAttributes(formCells, fields, writable) : [];
	let names = fromForm;
	let templateFrom = 'create/edit form';
	if (!fromForm.length) {
		// otherwise the list-view fields that hold their own value (no display-only relate/computed fields, no audit
		// timestamps the CRM fills in itself)
		const ownValue = (d) => d.type !== 'relate' && (d.source !== 'non-db' || ['varchar', 'email', 'phone'].includes(d.type));
		names = Object.entries(fields).filter(([n, d]) => writable(n, d) && d.inListView && ownValue(d) && !/^datetime/.test(d.type)).map(([n]) => n);
		templateFrom = 'list view (add the web login to the credential to follow the create/edit form)';
	}
	const template = Object.fromEntries(names.map((n) => [n, sampleValue(fields[n])]));
	return { module, templateFrom, template, fields: rows, links };
}

/* ───────────────────────── parameters ───────────────────────── */

const ops = [
	['Get Record', 'get', 'Retrieve one record by ID'],
	['Get Many', 'list', 'Search records with filters, sorting and paging'],
	['Create Record', 'create', 'Create a new record'],
	['Update Record', 'update', 'Change fields of an existing record'],
	['Delete Record', 'delete', 'Delete a record by ID'],
	['Get Modules', 'modules', 'List the modules the API user can access'],
	['Get Fields', 'fields', 'List the fields of a module'],
	['Get Related Records', 'related', 'List records linked through a relationship'],
	['Link Records', 'link', 'Relate two records'],
	['Unlink Records', 'unlink', 'Remove the relation between two records'],
	['Custom API', 'custom', 'Call any SuiteCRM V8 endpoint'],
	['Upsert Record', 'upsert', 'Update the record matching a field, or create it'],
	['Upload File', 'uploadFile', 'Attach a file to a record (Notes, Documents or any file field), or create a record with it'],
	['Download File', 'downloadFile', 'Get the file attached to a record as binary data'],
];
const recordOps = ['get', 'list', 'create', 'update', 'delete', 'fields', 'related', 'link', 'unlink', 'upsert', 'uploadFile', 'downloadFile'];
const fileOps = ['uploadFile', 'downloadFile'];
const writeOps = ['create', 'update', 'upsert'];
const readOps = ['get', 'list', 'create', 'update', 'upsert', 'related'];
const AUTO = '__auto__';
const PAGE = 100;

const VERSIONS = { 1: [1], 2: [2, 3], text: [1, 2], 3: [3] };
/** Parameter shown for some operations, optionally only for some node versions (see VERSIONS). */
const field = (displayName, name, type, def, operations, extra = {}, version) => ({
	displayName, name, type, default: def, ...extra,
	displayOptions: {
		show: { operation: operations, ...(version ? { '@version': VERSIONS[version] } : {}), ...(extra.displayOptions?.show || {}) },
		...(extra.displayOptions?.hide ? { hide: extra.displayOptions.hide } : {}),
	},
});
/** Option inside the Options collection, shown for some operations. */
const opt = (displayName, name, type, def, operations, extra = {}) => ({
	displayName, name, type, default: def, ...extra, displayOptions: { show: { '/operation': operations } },
});

/** Resource mapper ("form") for the module's fields; `mode` is the n8n mapper mode. */
const mapper = (operations, mode) => field('Fields', 'columns', 'resourceMapper', { mappingMode: 'defineBelow', value: null }, operations, {
	noDataExpression: true,
	required: true,
	typeOptions: {
		loadOptionsDependsOn: ['module', 'operation'],
		resourceMapper: {
			resourceMapperMethod: 'getMappingColumns',
			mode,
			fieldWords: { singular: 'field', plural: 'fields' },
			addAllFields: false,
			multiKeyMatch: mode === 'upsert',
			supportAutoMap: true,
			...(mode === 'upsert' ? { matchingFieldsLabels: { title: 'Fields to Match On', description: 'Update the record whose values in these fields equal the ones below; create it if none matches', hint: 'Use fields whose values are unique, such as an email or an external ID' } } : {}),
		},
	},
	displayOptions: { show: { inputMode: ['form'] } },
}, 2);

const v1Properties = [
	field('Relationship Link Name', 'linkName', 'string', '', ['related', 'link', 'unlink'], { required: true }, 1),
	field('Related Module', 'relatedModule', 'string', '', ['link'], { required: true }, 1),
	field('Attributes (JSON)', 'attributes', 'json', '{}', writeOps, {}, 1),
	field('Match Field', 'matchField', 'string', 'name', ['upsert'], {}, 1),
	field('Match Value', 'matchValue', 'string', '', ['upsert'], {}, 1),
	field('Query Parameters (JSON)', 'query', 'json', '{}', ['get', 'list', 'related', 'custom'], {}, 1),
];

const FILTER_OPERATORS = [
	{ name: 'Equals', value: 'eq' },
	{ name: 'Not Equals', value: 'neq' },
	{ name: 'Contains', value: 'contains', description: 'LIKE %value%' },
	{ name: 'Starts With', value: 'starts', description: 'LIKE value%' },
	{ name: 'Ends With', value: 'ends', description: 'LIKE %value' },
	{ name: 'Like (Use % Yourself)', value: 'like' },
	{ name: 'Greater Than', value: 'gt' },
	{ name: 'Greater Than or Equal', value: 'gte' },
	{ name: 'Less Than', value: 'lt' },
	{ name: 'Less Than or Equal', value: 'lte' },
];

const v2Properties = [
	field('Relationship Name or ID', 'linkName', 'options', '', ['related', 'link', 'unlink'], {
		required: true,
		description: 'Link field of the module. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
		typeOptions: { loadOptionsMethod: 'getLinks', loadOptionsDependsOn: ['module'] },
	}, 2),
	field('Related Module Name or ID', 'relatedModule', 'options', AUTO, ['link'], {
		description: 'Module of the record to link. Auto-detect reads it from the relationship, so a wrong type can never be written. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
		typeOptions: { loadOptionsMethod: 'getRelatedModules' },
	}, 2),
	field('Input Mode', 'inputMode', 'options', 'form', writeOps, {
		options: [
			{ name: 'Form (Map Fields)', value: 'form', description: 'Fill in the module\'s fields, loaded from SuiteCRM' },
			{ name: 'JSON', value: 'json', description: 'Write the attributes as a JSON object' },
		],
	}, 2),
	mapper(['create', 'update'], 'add'),
	mapper(['upsert'], 'upsert'),
	field('Attributes (JSON)', 'attributes', 'json', '{}', writeOps, {
		hint: 'Need a template? Run the Get Fields operation on this module and copy its "template" output.',
		displayOptions: { show: { inputMode: ['json'] } },
	}, 2),
	field('Match Field Name or ID', 'matchField', 'options', '', ['upsert'], {
		description: 'Field used to find the existing record. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
		typeOptions: { loadOptionsMethod: 'getQueryFields', loadOptionsDependsOn: ['module'] },
		displayOptions: { show: { inputMode: ['json'] } },
	}, 2),
	field('Match Value', 'matchValue', 'string', '', ['upsert'], {
		description: 'Value of the match field; it is also written to the record',
		displayOptions: { show: { inputMode: ['json'] } },
	}, 2),
	field('Query Mode', 'queryMode', 'options', 'form', ['get', 'list', 'related'], {
		options: [
			{ name: 'Form', value: 'form', description: 'Build filters, fields and sorting from lists' },
			{ name: 'JSON', value: 'json', description: 'Write raw JSON:API query parameters' },
		],
	}, 2),
	field('Filters', 'filters', 'fixedCollection', {}, ['list'], {
		placeholder: 'Add Filter',
		typeOptions: { multipleValues: true },
		displayOptions: { show: { queryMode: ['form'] } },
		options: [{
			name: 'condition', displayName: 'Condition', values: [
				{
					displayName: 'Field Name or ID', name: 'field', type: 'options', default: '',
					description: 'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
					typeOptions: { loadOptionsMethod: 'getQueryFields', loadOptionsDependsOn: ['module'] },
				},
				{ displayName: 'Operator', name: 'operator', type: 'options', default: 'eq', options: FILTER_OPERATORS },
				{
					displayName: 'Value', name: 'value', type: 'string', default: '',
					hint: 'Dates may be ISO or n8n DateTime values (converted to UTC); true/false works for checkboxes',
				},
			],
		}],
	}, 2),
	field('Match', 'filterLogic', 'options', 'and', ['list'], {
		options: [{ name: 'All Filters (AND)', value: 'and' }, { name: 'Any Filter (OR)', value: 'or' }],
		displayOptions: { show: { queryMode: ['form'] } },
	}, 2),
	field('Fields to Return Names or IDs', 'returnFields', 'multiOptions', [], ['get', 'list'], {
		description: 'Leave empty to return every field. Choose from the list, or specify IDs using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
		typeOptions: { loadOptionsMethod: 'getQueryFields', loadOptionsDependsOn: ['module'] },
		displayOptions: { show: { queryMode: ['form'] } },
	}, 2),
	field('Sort By Name or ID', 'sortField', 'options', '', ['list', 'related'], {
		description: 'For Get Related Records, type a field of the related module. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
		typeOptions: { loadOptionsMethod: 'getSortFields', loadOptionsDependsOn: ['module', 'operation'] },
		displayOptions: { show: { queryMode: ['form'] } },
	}, 2),
	field('Sort Direction', 'sortDirection', 'options', 'desc', ['list', 'related'], {
		options: [{ name: 'Ascending', value: 'asc' }, { name: 'Descending', value: 'desc' }],
		displayOptions: { show: { queryMode: ['form'] } },
	}, 2),
	field('Limit', 'limit', 'number', 50, ['list', 'related'], {
		description: 'Max number of results to return',
		typeOptions: { minValue: 1, maxValue: 10000 },
		displayOptions: { show: { queryMode: ['form'], returnAll: [false] } },
	}, 2),
	field('Additional Query Parameters (JSON)', 'query', 'json', '{}', ['get', 'list', 'related'], {
		description: 'Optional raw JSON:API parameters merged into the query, e.g. {"filter[date_modified][gt]": "2026-01-01 00:00:00"}',
	}, 2),
];

/* ───────────────────────── helpers ───────────────────────── */

function parse(s, label) {
	let v;
	try { v = typeof s === 'string' ? JSON.parse(s || '{}') : s; } catch (e) { throw new Error(`${label || 'JSON'} is not valid JSON: ${e.message}`); }
	if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`${label || 'JSON'} must be a JSON object`);
	return v;
}
const enc = encodeURIComponent;

const mapperType = (d) => (isNumberField(d) ? 'number' : d.type === 'bool' ? 'boolean' : /^datetime|^date$/.test(typeOf(d)) ? 'dateTime' : 'string');

/** Attributes from the resource mapper: the fields filled in below, or the input item's matching keys. */
function mapperAttributes(p, item) {
	const schema = p('columns.schema', []) || [];
	const types = Object.fromEntries(schema.map((f) => [f.id, f.type]));
	const source = p('columns.mappingMode', 'defineBelow') === 'autoMapInputData'
		? Object.fromEntries(Object.entries(item.json || {}).filter(([k]) => k in types))
		: p('columns.value', {}) || {};
	const attrs = {};
	for (const [k, v] of Object.entries(source)) {
		if (v === undefined || v === null) continue;
		attrs[k] = types[k] === 'boolean' && typeof v === 'boolean' ? (v ? '1' : '0') : v;
	}
	return attrs;
}

function formQuery(p, op, module, fields) {
	const qs = {};
	if (op === 'list') {
		const conditions = (p('filters', {})?.condition || []).filter((c) => c.field);
		if (conditions.length) {
			qs['filter[operator]'] = p('filterLogic', 'and');
			for (const { field: f, operator, value } of conditions) {
				const v = toFilterValue(fields[f], value);
				const [opName, x] = { contains: ['like', `%${v}%`], starts: ['like', `${v}%`], ends: ['like', `%${v}`] }[operator] || [operator, v];
				qs[`filter[${f}][${opName}]`] = x;
			}
		}
	}
	if (op === 'list' || op === 'related') {
		const sort = p('sortField', '');
		if (sort) qs.sort = (p('sortDirection', 'desc') === 'desc' ? '-' : '') + sort;
	}
	if (op === 'get' || op === 'list') {
		const f = p('returnFields', []);
		if (f.length) qs[`fields[${module}]`] = [...new Set(f)].join(',');
	}
	return { ...qs, ...parse(p('query', '{}'), 'Additional Query Parameters') };
}

/**
 * Reads a list endpoint. SuiteCRM returns only 20 rows when page[size] is missing and its `links.next` is not
 * reliable, so paging is driven here: by id (keyset, nothing skipped or repeated while data changes) when the
 * query allows it, otherwise by page number until a short page.
 */
async function readList(req, path, qs, { all, limit, maxPages, keyset }) {
	if (qs['page[number]'] !== undefined && !all) return (await req('GET', path, qs)).data || [];
	const size = Number(qs['page[size]']) || PAGE;
	const want = all ? Infinity : limit;
	const useKeyset = keyset && !qs.sort && qs['filter[operator]'] !== 'or' && !Object.keys(qs).some((k) => k.startsWith('filter[id]'));
	const out = [];
	let last = '';
	for (let page = 1; page <= maxPages; page++) {
		const pageSize = Math.min(size, want - out.length);
		const q = { ...qs, 'page[size]': pageSize };
		if (useKeyset) { q.sort = 'id'; q['page[number]'] = 1; if (last) q['filter[id][gt]'] = last; } else q['page[number]'] = (Number(qs['page[number]']) || 1) + page - 1;
		const r = await req('GET', path, q);
		if (!Array.isArray(r?.data)) throw new Error('Unexpected list response from SuiteCRM');
		out.push(...r.data);
		if (r.data.length < pageSize || out.length >= want) return out;
		last = r.data[r.data.length - 1].id;
		if (page === maxPages && all) throw new Error(`Maximum pages (${maxPages}) reached before the end of the results; raise Maximum Pages or add filters`);
	}
	return out;
}

/** A record id known now: not empty and not an unresolved expression. */
const usableId = (id) => /^[^\s{}=]+$/.test(String(id ?? ''));

/** Module a link points to, read from a record's `relationships` block (keyed by target module). Cached. */
const linkTargets = new Map();
const userIds = new Map(); // credential → id of the API user (assigned user of uploaded records)
async function relatedModuleOf(req, module, id, link) {
	const k = `${req.credentialKey}|${module}|${link}`;
	if (linkTargets.has(k)) return linkTargets.get(k);
	// the target does not depend on the record: without a usable id (e.g. an expression at design time) any record will do
	if (!usableId(id)) {
		const any = await req('GET', `module/${enc(module)}`, { [`fields[${module}]`]: 'id', 'page[size]': 1, 'page[number]': 1 });
		id = any?.data?.[0]?.id;
		if (!id) throw new Error(`No ${module} record to read the relationships from. Choose the Related Module.`);
	}
	let r;
	try { r = await req('GET', `module/${enc(module)}/${enc(id)}`, { [`fields[${module}]`]: 'id' }); } catch (e) { r = await req('GET', `module/${enc(module)}/${enc(id)}`); }
	const found = (target) => { linkTargets.set(k, target); return target; };
	const suffix = '/relationships/' + String(link).toLowerCase();
	for (const [target, rel] of Object.entries(r?.data?.relationships || {})) {
		if (String(rel?.links?.related || '').toLowerCase().endsWith(suffix)) return found(target);
	}
	// that block keeps one link per target module, so a module with several links to the same module (Accounts →
	// Documents) misses some: next, a link named like a module ("documents" → Documents)
	const modules = (await listModules(req)).map((o) => o.value);
	const byName = modules.find((n) => n.toLowerCase() === String(link).toLowerCase());
	if (byName) return found(byName);
	// last: the type of a record already linked ("Document" → Documents)
	try {
		const rel = await req('GET', `module/${enc(module)}/${enc(id)}/relationships/${enc(link)}`, { 'page[size]': 1, 'page[number]': 1 });
		const type = String(rel?.data?.[0]?.type || '').toLowerCase();
		const byType = type && modules.find((n) => [type, type + 's', type + 'es', type.replace(/y$/, 'ies')].includes(n.toLowerCase()));
		if (byType) return found(byType);
	} catch (e) { /* fall through */ }
	throw new Error(`Could not detect the module behind link "${link}" (SuiteCRM lists one link per target module). Choose the Related Module.`);
}

const toList = (v) => (Array.isArray(v) ? v : String(v ?? '').split(',')).map((x) => String(x).trim()).filter(Boolean);
const isNotFound = (e) => e?.statusCode === 400 && /is not found|does not exist/i.test(e.detail || e.message);

/* ───────────────────────── record search (resource locator) ───────────────────────── */

const ID_OPS = ['get', 'update', 'delete', 'related', 'link', 'unlink', 'downloadFile'];
const UPLOAD_ID_HINT = 'Record to attach the file to. Leave empty to create a new record holding the file (e.g. a Note or a Document).';
const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';

/** "From list" with search, "By ID" and "By URL" (a SuiteCRM 7/8 record URL). */
const recordModes = (searchListMethod) => [
	{ displayName: 'From List', name: 'list', type: 'list', typeOptions: { searchListMethod, searchable: true } },
	{ displayName: 'By ID', name: 'id', type: 'string', placeholder: 'e.g. 1b7d2c3e-…' },
	{
		displayName: 'By URL', name: 'url', type: 'string', placeholder: 'Paste the record\'s address from SuiteCRM',
		validation: [{ type: 'regex', properties: { regex: `.*(?:record=|/record/)(${UUID}).*`, errorMessage: 'Not a SuiteCRM record URL' } }],
		extractValue: { type: 'regex', regex: `(?:record=|/record/)(${UUID})` },
	},
];

/** Value of a resource locator (or a plain string from v1/v2 nodes). */
function rlValue(v) {
	if (!v || typeof v !== 'object') return v ?? '';
	if (v.mode === 'url') return new RegExp(`(?:record=|/record/)(${UUID})`).exec(String(v.value))?.[1] || '';
	return v.value ?? '';
}

/**
 * How records of a module are searched and labelled, from its metadata only: the database name field (`name`,
 * `document_name`…), first/last name for people, a number field (case_number…) for numeric text, email1 for text
 * with @, and the id for a UUID. Non-database fields are never filtered (SuiteCRM answers 400).
 */
function searchPlan(fields) {
	const db = (n) => fields[n] && fields[n].source !== 'non-db' && fields[n].type !== 'link';
	const label = ['name', 'document_name', 'subject'].filter(db).slice(0, 1);
	const person = ['first_name', 'last_name'].filter(db);
	// people before `title`: on Contacts/Leads/Users `title` is the job title, not the record's name
	const textFields = label.length ? label : person.length ? person : db('title') ? ['title'] : Object.keys(fields).filter((n) => db(n) && fields[n].type === 'name').slice(0, 1);
	const numberFields = Object.keys(fields).filter((n) => db(n) && /(^|_)number$/.test(n) && isNumberField(fields[n]));
	const display = [...new Set([...textFields, ...person, ...numberFields])];
	return { textFields, numberFields, display, email: !!fields.email1 };
}

function searchQuery(plan, filter) {
	const qs = {};
	const f = String(filter || '').trim();
	if (!f) return qs;
	if (new RegExp(`^${UUID}$`).test(f)) return { 'filter[id][eq]': f };
	if (f.includes('@') && plan.email) return { 'filter[email1][like]': `%${f}%` };
	const words = f.split(/\s+/);
	if (words.length > 1 && plan.textFields.join() === 'first_name,last_name') {
		// "John Smith" on a person module: first name AND last name
		return { 'filter[first_name][like]': `%${words[0]}%`, 'filter[last_name][like]': `%${words.slice(1).join(' ')}%` };
	}
	for (const n of plan.textFields) qs[`filter[${n}][like]`] = `%${f}%`;
	if (/^\d+$/.test(f)) for (const n of plan.numberFields) qs[`filter[${n}][eq]`] = f;
	if (Object.keys(qs).length > 1) qs['filter[operator]'] = 'or';
	return qs;
}

function recordLabel(attrs, plan, id) {
	const a = attrs || {};
	const person = [a.first_name, a.last_name].filter(Boolean).join(' ');
	const main = a.name || a.document_name || a.subject || person || a.title || a.user_name || '';
	const num = plan.numberFields.map((n) => a[n]).find((x) => x !== undefined && x !== '' && x !== null);
	return decodeLabel([num !== undefined ? `#${num}` : '', main || id].filter(Boolean).join(' '));
}
const decodeLabel = (s) => String(s).replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

const SEARCH_PAGE = 25;

/** One page of search results for a list-mode resource locator. */
async function searchModule(ctx, req, module, filter, token, path, extraFields = true) {
	if (!module) return { results: [] };
	const fields = await moduleFieldsSafe(ctx, module, req);
	const plan = searchPlan(fields);
	const page = Number(token) || 1;
	const qs = { ...searchQuery(plan, filter), sort: '-date_modified', 'page[size]': SEARCH_PAGE, 'page[number]': page };
	if (extraFields && plan.display.length) qs[`fields[${module}]`] = [...plan.display, 'date_modified'].join(',');
	const r = await req('GET', path || 'module/' + enc(module), qs);
	const rows = Array.isArray(r?.data) ? r.data : [];
	const c = await ctx.getCredentials('mtsSuiteCrmApi');
	const site = String(c.baseUrl || '').replace(/\/+$/, '').replace(/\/legacy$/i, '');
	return {
		results: rows.map((row) => ({
			name: recordLabel(row.attributes, plan, row.id),
			value: row.id,
			url: `${site}/index.php?module=${enc(module)}&action=DetailView&record=${enc(row.id)}`,
		})),
		...(rows.length === SEARCH_PAGE ? { paginationToken: page + 1 } : {}),
	};
}

/* ───────────────────────── node ───────────────────────── */

class SuiteCrm {
	description = {
		displayName: 'SuiteCRM by Nhat Thieu',
		name: 'mtsSuiteCrm',
		icon: 'file:mts.svg',
		group: ['transform'],
		version: [1, 2, 3],
		defaultVersion: 3,
		subtitle: '={{ $parameter["operation"] + ($parameter["module"] ? ": " + $parameter["module"] : "") }}',
		description: 'Work with SuiteCRM 8 through the REST API V8',
		defaults: { name: 'SuiteCRM by Nhat Thieu' },
		inputs: ['main'],
		outputs: ['main'],
		usableAsTool: true,
		credentials: [{ name: 'mtsSuiteCrmApi', required: true, testedBy: 'mtsSuiteCrmApiTest' }],
		properties: [
			{
				displayName: 'Operation', name: 'operation', type: 'options', noDataExpression: true, default: 'list',
				options: ops.map(([name, value, description]) => ({ name, value, description, action: name })),
			},
			field('Module Name or ID', 'module', 'options', '', recordOps, {
				required: true,
				description: 'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
				typeOptions: { loadOptionsMethod: 'getModules' },
			}),
			field('Record ID', 'id', 'string', '', ID_OPS, { required: true }, 'text'),
			field('Record ID', 'id', 'string', '', ['uploadFile'], { description: UPLOAD_ID_HINT }, 'text'),
			field('Record', 'id', 'resourceLocator', { mode: 'list', value: '' }, ID_OPS, { required: true, modes: recordModes('searchRecords') }, 3),
			field('What to Do', 'uploadTo', 'options', 'new', ['uploadFile'], {
				options: [
					{ name: 'Create a New Record With the File', value: 'new', description: 'E.g. a new Note or Document holding the file' },
					{ name: 'Put the File on an Existing Record', value: 'existing', description: 'Replaces the file the record has now' },
				],
			}, 3),
			field('Record', 'id', 'resourceLocator', { mode: 'list', value: '' }, ['uploadFile'], {
				required: true, description: 'The record that gets the file', modes: recordModes('searchRecords'), displayOptions: { show: { uploadTo: ['existing'] } },
			}, 3),
			field('Title', 'recordName', 'string', '', ['uploadFile'], {
				placeholder: 'Leave empty to use the file name', description: 'Subject of the Note / name of the Document',
				displayOptions: { show: { uploadTo: ['new'] } },
			}, 3),
			field('Attach To', 'attachModule', 'options', '', ['uploadFile'], {
				description: 'Show the new record under another record: a Note under an Account, Contact, Case…; a Document in the Documents of an Account, Contact, Opportunity…',
				typeOptions: { loadOptionsMethod: 'getAttachModules' },
				displayOptions: { show: { uploadTo: ['new'] } },
			}, 3),
			field('Attach To Record', 'attachRecord', 'resourceLocator', { mode: 'list', value: '' }, ['uploadFile'], {
				required: true, modes: recordModes('searchAttachTarget'),
				displayOptions: { show: { uploadTo: ['new'] }, hide: { attachModule: [''] } },
			}, 3),
			field('Description', 'recordDescription', 'string', '', ['uploadFile'], {
				typeOptions: { rows: 3 }, displayOptions: { show: { uploadTo: ['new'] } },
			}, 3),
			field('File Field Name or ID', 'fileField', 'options', '', fileOps, {
				description: 'File field of the module, loaded from SuiteCRM. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
				typeOptions: { loadOptionsMethod: 'getFileFields', loadOptionsDependsOn: ['module'] },
			}, 'text'),
			field('File Field Name or ID', 'fileField', 'options', AUTO, fileOps, {
				description: 'Leave on Automatic: the node picks the file field of the module (Notes: Attachment, Documents: File). Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
				typeOptions: { loadOptionsMethod: 'getFileFields', loadOptionsDependsOn: ['module'] },
			}, 3),
			field('Upload Method', 'uploadMethod', 'options', 'auto', ['uploadFile'], {
				options: [
					{ name: 'Auto', value: 'auto', description: 'Media object when the field has one (SuiteCRM 8.10+), V8 otherwise' },
					{ name: 'Media Object (SuiteCRM 8.10+)', value: 'media', description: 'Web login; the file shows in the SuiteCRM 8 UI' },
					{ name: 'V8 API (SuiteCRM 7 / 8 Before 8.10)', value: 'v8', description: 'OAuth only; Notes and new Documents; not shown in the 8.10+ UI' },
				],
			}, 'text'),
			field('Input Binary Field', 'binaryProperty', 'string', 'data', ['uploadFile'], {
				required: true,
				description: 'Which file of the input item to upload. Usually leave "data": when the item has only one file it is used whatever its name. Several names separated by commas, or * for every file of the item (e.g. all e-mail attachments): one output item per file.',
			}),
			field('Output Binary Field', 'binaryProperty', 'string', 'data', ['downloadFile'], { required: true }),
			field('File Name', 'fileName', 'string', '', ['uploadFile'], { description: 'Leave empty to keep the name of the file' }),
			field('Attributes for New Record (JSON)', 'newRecordAttributes', 'json', '{}', ['uploadFile'], {
				description: 'Used only when Record ID is empty, e.g. {"parent_type":"Accounts","parent_id":"..."} for a Note. The name defaults to the file name.',
			}, 'text'),
			...v1Properties,
			...v2Properties,
			field('Relate Fields', 'relateFields', 'fixedCollection', {}, writeOps, {
				placeholder: 'Add Relate Field',
				typeOptions: { multipleValues: true },
				description: 'Pick the related record by searching (account of a contact, assigned user…); its ID is written to the field. Overrides the same field set above.',
				options: [{
					name: 'relate', displayName: 'Relate Field', values: [
						{
							displayName: 'Field Name or ID', name: 'field', type: 'options', default: '',
							description: 'Relate fields of the module with their target module. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
							typeOptions: { loadOptionsMethod: 'getRelateFields', loadOptionsDependsOn: ['module'] },
						},
						{
							displayName: 'Record', name: 'record', type: 'resourceLocator', default: { mode: 'list', value: '' },
							description: 'Leave empty to clear the relation',
							modes: recordModes('searchRelateTarget'),
						},
					],
				}],
			}, 3),
			field('Related Record ID', 'relatedId', 'string', '', ['link', 'unlink'], {
				required: true,
				description: 'One ID, several separated by commas, or an array: each one is linked / unlinked',
			}, 'text'),
			field('Related Record', 'relatedId', 'resourceLocator', { mode: 'list', value: '' }, ['link', 'unlink'], {
				required: true,
				description: 'Link: records of the related module. Unlink: only the records linked now. By ID also takes several IDs separated by commas.',
				modes: recordModes('searchRelated'),
			}, 3),
			field('Return All', 'returnAll', 'boolean', false, ['list', 'related'], { description: 'Whether to fetch every page instead of stopping at the limit' }),
			field('Maximum Pages', 'maxPages', 'number', 100, ['list', 'related'], {
				description: 'Safety stop: pages of 100 records read at most',
				typeOptions: { minValue: 1, maxValue: 10000 },
				displayOptions: { show: { returnAll: [true] } },
			}),
			field('Output', 'output', 'options', 'simplified', readOps, {
				options: [
					{ name: 'Simplified', value: 'simplified', description: 'One item per record with its fields at the top level' },
					{ name: 'Raw', value: 'raw', description: 'The JSON:API response as returned by SuiteCRM' },
				],
			}),
			field('Output', 'fieldsOutput', 'options', 'simplified', ['fields'], {
				options: [
					{ name: 'Simplified', value: 'simplified', description: 'A JSON template to copy into Attributes, plus each field\'s label, type, length and the links' },
					{ name: 'Raw', value: 'raw', description: 'The metadata as returned by SuiteCRM' },
				],
			}, 2),
			field('Method', 'method', 'options', 'GET', ['custom'], { options: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((x) => ({ name: x, value: x })) }),
			// v1 nodes saved without `path` relied on the 2.0.0 default, so version 1 keeps it
			field('Relative API Path', 'path', 'string', 'module/Accounts', ['custom'], {}, 1),
			field('Relative API Path', 'path', 'string', '', ['custom'], { required: true, placeholder: 'module/Accounts', description: 'Path after /Api/V8/' }, 2),
			field('Query Parameters (JSON)', 'customQuery', 'json', '{}', ['custom'], {}, 2),
			field('Body (JSON)', 'body', 'json', '{}', ['custom'], { displayOptions: { show: { method: ['POST', 'PUT', 'PATCH'] } } }),
			{
				displayName: 'Options', name: 'options', type: 'collection', placeholder: 'Add Option', default: {},
				options: [
					opt('Clean Values', 'cleanValues', 'boolean', false, readOps, {
						description: 'Whether to decode HTML entities (&amp;quot; → ") and return numbers, checkboxes and multi-select lists as numbers, booleans and arrays instead of strings',
					}),
					opt('Convert Values for SuiteCRM', 'convertValues', 'boolean', true, writeOps, {
						description: 'Whether to write dates in the format SuiteCRM stores (it silently saves ISO dates as empty) and multi-select arrays as ^a^,^b^',
					}),
					opt('If Several Records Match', 'onMultiple', 'options', 'error', ['upsert'], {
						options: [
							{ name: 'Fail', value: 'error' },
							{ name: 'Update the Most Recently Modified', value: 'first' },
							{ name: 'Update All of Them', value: 'all' },
						],
					}),
					opt('If Not Found', 'notFound', 'options', 'error', ['get', 'update', 'delete', 'unlink'], {
						options: [
							{ name: 'Fail', value: 'error' },
							{ name: 'Output Nothing', value: 'skip', description: 'Continue without an item' },
							{ name: 'Output Not Found Item', value: 'item', description: 'Output {"found": false, "id": ...}' },
						],
					}),
					opt('Max File Size (MB)', 'maxSizeMb', 'number', 30, ['uploadFile'], {
						description: 'Files above this size are refused before upload (SuiteCRM\'s default upload_maxsize is 30 MB)',
						typeOptions: { minValue: 0 },
					}),
					opt('Allowed Extensions', 'allowedExtensions', 'string', '', ['uploadFile'], {
						placeholder: 'pdf,docx,xlsx,png,jpg',
						description: 'Comma-separated; empty accepts any extension except the ones SuiteCRM blocks (php, js, html, exe…)',
					}),
					opt('Assigned To (User ID)', 'assignedUserId', 'string', '', ['uploadFile'], {
						description: 'User responsible for the new record. Empty: the user of the credential (as when you create it in SuiteCRM).',
					}),
					opt('Other Fields (JSON)', 'otherFields', 'json', '{}', ['uploadFile'], {
						description: 'More fields of the new record, e.g. {"category_id": "Marketing"}. Use Get Fields on the module to see their names.',
					}),
					opt('Upload Method', 'uploadMethod', 'options', 'auto', ['uploadFile'], {
						description: 'Leave on Auto',
						options: [
							{ name: 'Auto', value: 'auto', description: 'Media object on SuiteCRM 8.10+, V8 API on older versions' },
							{ name: 'Media Object (SuiteCRM 8.10+)', value: 'media', description: 'Needs the Web Login of the credential' },
							{ name: 'V8 API (SuiteCRM 7 / 8 Before 8.10)', value: 'v8', description: 'Notes and new Documents only' },
						],
					}),
					opt('If No File', 'noFile', 'options', 'error', ['downloadFile'], {
						options: [
							{ name: 'Fail', value: 'error' },
							{ name: 'Pass the Item Through', value: 'pass', description: 'Output the record without binary data' },
						],
					}),
					opt('Parallel Requests', 'concurrency', 'number', 1, ['get', 'create', 'update', 'delete', 'related', 'link', 'unlink', 'upsert', 'custom', 'uploadFile', 'downloadFile'], {
						description: 'How many input items are sent to SuiteCRM at the same time. Keep 1 for upserts on the same key.',
						typeOptions: { minValue: 1, maxValue: 20 },
					}),
				],
			},
		],
	};

	methods = {
		listSearch: {
			async searchRecords(filter, paginationToken) {
				const req = await session(this);
				return searchModule(this, req, this.getCurrentNodeParameter('module'), filter, paginationToken);
			},
			async searchAttachTarget(filter, paginationToken) {
				const target = this.getCurrentNodeParameter('attachModule');
				if (!target) throw new Error('Choose the module in Attach To first');
				return searchModule(this, await session(this), target, filter, paginationToken);
			},
			async searchRelateTarget(filter, paginationToken) {
				const target = String(this.getCurrentNodeParameter('&field') || '').split('|')[1];
				if (!target) throw new Error('Choose the relate field first');
				return searchModule(this, await session(this), target, filter, paginationToken);
			},
			async searchRelated(filter, paginationToken) {
				const req = await session(this);
				const module = this.getCurrentNodeParameter('module');
				const op = this.getCurrentNodeParameter('operation');
				const id = rlValue(this.getCurrentNodeParameter('id'));
				const link = this.getCurrentNodeParameter('linkName');
				let target = op === 'link' ? this.getCurrentNodeParameter('relatedModule') : AUTO;
				if (!module || !link) throw new Error('Choose the Module and the Relationship first');
				if (op === 'unlink' && !usableId(id)) throw new Error('Pick the Record (From List or By ID) to list what is linked to it; an expression is only known when the workflow runs');
				if (!target || target === AUTO) target = await relatedModuleOf(req, module, id, link);
				// unlink: only what is linked now (the relationship endpoint filters on the related module's fields)
				const path = op === 'unlink' ? `module/${enc(module)}/${enc(id)}/relationships/${enc(link)}` : undefined;
				return searchModule(this, req, target, filter, paginationToken, path, op !== 'unlink');
			},
		},
		loadOptions: {
			async getModules() {
				return listModules(await session(this));
			},
			async getRelatedModules() {
				return [{ name: 'Auto-Detect From the Relationship', value: AUTO }, ...await listModules(await session(this))];
			},
			async getQueryFields() {
				return fieldOptions(await moduleFields(this, this.getCurrentNodeParameter('module')), queryable);
			},
			async getSortFields() {
				const first = { name: '(Default Order)', value: '' };
				if (this.getCurrentNodeParameter('operation') === 'related') return [first, { name: 'Date Modified (date_modified)', value: 'date_modified' }, { name: 'Date Created (date_entered)', value: 'date_entered' }];
				return [first, ...fieldOptions(await moduleFields(this, this.getCurrentNodeParameter('module')), queryable)];
			},
			async getFileFields() {
				const media = await files.usesMediaObjects((mod) => moduleFields(this, mod));
				const list = files.usableFileFields(await moduleFields(this, this.getCurrentNodeParameter('module')), media);
				const auto = this.getNode().typeVersion >= 3 ? [{ name: 'Automatic', value: AUTO, description: list[0] ? `${list[0].label} (${list[0].name})` : 'This module has no file field' }] : [];
				return [...auto, ...list.map((f) => ({
					name: `${f.label} (${f.name})`,
					value: f.name,
					description: f.storage ? 'Shown in SuiteCRM 8' : 'Older SuiteCRM file field',
				}))];
			},
			async getAttachModules() {
				return [{ name: '- Nothing -', value: '' }, ...await listModules(await session(this))];
			},
			async getRelateFields() {
				const req = await session(this);
				const list = await relateTargets(this, this.getCurrentNodeParameter('module'), req);
				return list.map((r) => ({
					name: `${r.label} (${r.idField} → ${r.module})`,
					value: `${r.idField}|${r.module}`,
					description: `Search ${r.module} records`,
				})).sort((a, b) => a.name.localeCompare(b.name));
			},
			async getLinks() {
				return fieldOptions(await moduleFields(this, this.getCurrentNodeParameter('module')), (n, d) => isLink(d))
					.map((o) => ({ ...o, description: o.description.replace(/^link/, 'relationship') }));
			},
		},
		resourceMapping: {
			async getMappingColumns() {
				const fields = await moduleFields(this, this.getCurrentNodeParameter('module'));
				const list = Object.entries(fields)
					.filter(([n, d]) => writable(n, d || {}))
					.map(([id, d]) => ({
						id,
						displayName: fieldTitle(id, d) + (isMulti(d) ? ' – list or a,b' : ''),
						required: false,
						defaultMatch: false,
						canBeUsedToMatch: d.source !== 'non-db' || /^email[12]$/.test(id),
						display: true,
						type: mapperType(d),
						removed: true,
					}))
					.sort((a, b) => a.displayName.localeCompare(b.displayName));
				return { fields: list };
			},
		},
		credentialTest: {
			async mtsSuiteCrmApiTest(credential) {
				const c = credential.data;
				try {
					const base = normalizeBase(c.baseUrl);
					const timeout = c.timeout || 30000;
					const call = async (url, init) => {
						const res = await fetch(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(timeout) });
						const text = await res.text();
						if (!res.ok) throw new Error(`HTTP ${res.status} from ${url.replace(base, '')}: ${text.slice(0, 200)}`);
						return text ? JSON.parse(text) : {};
					};
					const headers = { Accept: 'application/vnd.api+json' };
					const auth = c.auth || 'client_credentials';
					if (auth === 'bearer') headers.Authorization = 'Bearer ' + c.token;
					else if (auth === 'basic') headers.Authorization = 'Basic ' + Buffer.from(c.username + ':' + c.password).toString('base64');
					else if (auth === 'header') headers[c.headerName] = c.headerValue;
					else {
						const t = await fetchToken(c, base, (url, body) => call(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body) }));
						headers.Authorization = t.header;
					}
					const r = await call(base + '/Api/V8/meta/modules', { headers });
					const count = Object.keys(r?.data?.attributes || {}).length;
					let who = '';
					try { const u = await call(base + '/Api/V8/current-user', { headers }); who = u?.data?.attributes?.user_name ? ` as ${u.data.attributes.user_name}` : ''; } catch (e) { /* older SuiteCRM */ }
					return { status: 'OK', message: `Connected to SuiteCRM${who} – ${count} modules available` };
				} catch (e) {
					return { status: 'Error', message: e.message };
				}
			},
		},
	};

	async execute() {
		const items = this.getInputData();
		const version = this.getNode().typeVersion;
		const req = await session(this);
		const node = this;
		const site = files.siteOf((await this.getCredentials(CREDENTIAL)).baseUrl || '');

		/** Upload File: every chosen file of the item, one output item per file. */
		async function uploadFile(i, p, o, m, outItem) {
			const names = binaryNames(items[i], p('binaryProperty', 'data'));
			const existing = version >= 3 ? p('uploadTo', 'new') === 'existing' : !!String(p('id', '') || '').trim();
			if (existing && names.length > 1) throw new Error(`A record holds one file, and this item has ${names.length} (${names.join(', ')}). Choose one in Input Binary Field, or create a new record per file.`);
			const out = [];
			for (const prop of names) out.push(...await uploadOne(i, p, o, m, outItem, prop, existing));
			return out;
		}

		async function uploadOne(i, p, o, m, outItem, prop, existing) {
			const bin = items[i].binary[prop];
			const buffer = await node.helpers.getBinaryDataBuffer(i, prop);
			const fileName = String(p('fileName', '') || bin.fileName || '').trim() || `${prop}${bin.fileExtension ? '.' + bin.fileExtension : ''}`;
			files.checkFile({ fileName, size: buffer.length, maxSizeMb: o.maxSizeMb ?? 30, allowedExtensions: o.allowedExtensions });
			const fields = await moduleFields(node, m, req);
			const media = await files.usesMediaObjects((mod) => moduleFields(node, mod, req));
			const requested = p('fileField', '');
			const def = !requested || requested === AUTO
				? files.usableFileFields(fields, media)[0]
				: files.fileFields(fields, media).find((f) => f.name === requested);
			if (!def) {
				throw new Error(!requested || requested === AUTO
					? `${m} has no file field. Files go on Notes or Documents (or a module with a file field); use Attach To to show them under ${m}.`
					: `${m} has no file field "${requested}". Pick one from the File Field list.`);
			}
			const field = def.name;
			let method = o.uploadMethod || p('uploadMethod', 'auto');
			if (method === 'auto') method = def.storage ? 'media' : 'v8';
			if (method === 'media' && !def.storage) {
				throw new Error(media
					? `"${field}" is an old file field; pick the other file field of ${m} (e.g. "file" on Notes) or set Upload Method to V8`
					: 'This SuiteCRM is older than 8.10 and has no media objects; set Upload Method to V8 (or Auto)');
			}

			let id = existing ? String(p('id', '') || '').trim() : '';
			if (existing && !id) throw new Error('Choose the Record that gets the file');
			let attrs = {};
			let attach = null;
			if (!existing) {
				const extra = version >= 3 ? parse(o.otherFields ?? '{}', 'Other Fields') : parse(p('newRecordAttributes', '{}'), 'Attributes for New Record');
				const nameField = fields.document_name ? 'document_name' : 'name';
				const title = version >= 3 ? String(p('recordName', '') || '').trim() : '';
				const description = version >= 3 ? String(p('recordDescription', '') || '') : '';
				attrs = { [nameField]: title || fileName, ...(description && fields.description ? { description } : {}), ...extra };
				if (version >= 3 && fields.assigned_user_id && !attrs.assigned_user_id) {
					const who = o.assignedUserId || await currentUserId();
					if (who) attrs.assigned_user_id = who;
				}
				if (version >= 3 && p('attachModule', '')) {
					attach = await attachPlan(m, fields, p('attachModule', ''), String(rlValue(p('attachRecord', '')) || '').trim());
					Object.assign(attrs, attach.attributes);
				}
				attrs = toCrmAttributes(fields, attrs);
			}

			let created = false;
			let mediaId;
			if (method === 'v8') {
				if (!['Notes', 'Documents'].includes(m)) throw new Error('The V8 method only stores files on Notes and Documents; use Media Object');
				if (m === 'Documents' && id) throw new Error('SuiteCRM\'s V8 API cannot replace the file of an existing Document; create a new Document, or use Media Object');
				const fileAttrs = { filename: fileName, filecontents: buffer.toString('base64'), ...(m === 'Notes' ? { file_mime_type: bin.mimeType } : {}) };
				const r = id
					? await req('PATCH', 'module', {}, { data: { type: m, id, attributes: fileAttrs } })
					: await req('POST', 'module', {}, { data: { type: m, attributes: { ...attrs, ...fileAttrs } } });
				created = !id;
				id = r?.data?.id || id;
			} else {
				const web = await files.webSession(node);
				// fail before uploading (no orphan file) when the record is missing or not editable
				if (id) await req('GET', `module/${enc(m)}/${enc(id)}`, { [`fields[${m}]`]: 'id' });
				else {
					const r = await req('POST', 'module', {}, { data: { type: m, attributes: attrs } });
					id = r?.data?.id;
					if (!id) throw new Error('SuiteCRM did not return the id of the new record');
					created = true;
				}
				mediaId = (await files.uploadMedia(web, { module: m, id, field, storage: def.storage, buffer, fileName, mimeType: bin.mimeType })).mediaId;
			}
			if (attach?.link) {
				await req('POST', `module/${enc(attach.module)}/${enc(attach.id)}/relationships/${enc(attach.link)}`, {}, { data: { type: m, id } });
			}
			return [outItem({
				id, module: m, ...(created ? { name: attrs.document_name || attrs.name } : {}), fileName, size: buffer.length, created,
				...(attach ? { attachedTo: { module: attach.module, id: attach.id } } : {}),
				url: recordUrl(m, id), field, method, ...(mediaId ? { mediaObjectId: mediaId } : {}),
			})];
		}

		/** How a new record shows under another one: parent fields (Notes, Calls, Tasks…) or a relationship (Documents). */
		async function attachPlan(m, fields, target, targetId) {
			if (!targetId) throw new Error(`Choose the ${target} record in Attach To Record`);
			let rec;
			try { rec = await req('GET', `module/${enc(target)}/${enc(targetId)}`); } catch (e) {
				if (isNotFound(e)) throw new Error(`The ${target} record ${targetId} chosen in Attach To Record does not exist`);
				throw e;
			}
			if (fields.parent_type && fields.parent_id) {
				return { module: target, id: targetId, attributes: { parent_type: target, parent_id: targetId, ...(target === 'Contacts' && fields.contact_id ? { contact_id: targetId } : {}) } };
			}
			// the link named like the module ("documents" on Accounts), else the one V8 lists for that module
			const targetFields = await moduleFieldsSafe(node, target, req);
			const named = Object.keys(targetFields).find((n) => isLink(targetFields[n]) && n.toLowerCase() === m.toLowerCase());
			const listed = /\/relationships\/([^/?]+)/.exec(String(rec?.data?.relationships?.[m]?.links?.related || ''))?.[1];
			const link = named || listed;
			if (!link) throw new Error(`${target} has no relationship to ${m}, so the new record cannot be attached there`);
			return { module: target, id: targetId, link, attributes: {} };
		}

		function binaryNames(item, spec) {
			const have = Object.keys(item.binary || {});
			if (!have.length) throw new Error('The input item has no file. Put a node that reads or receives a file before this one (Read Files From Disk, HTTP Request, Gmail, Form…).');
			const wanted = String(spec || '').trim();
			if (wanted === '*') return have;
			const names = toList(wanted || 'data');
			const found = names.filter((n) => have.includes(n));
			if (found.length) return found;
			if (have.length === 1) return have; // one file: use it whatever it is called
			throw new Error(`The input item has no file named "${names.join(', ')}". Its files are: ${have.join(', ')}. Put one of these names in Input Binary Field, or * for all of them.`);
		}

		async function currentUserId() {
			if (userIds.has(req.credentialKey)) return userIds.get(req.credentialKey);
			let id = '';
			try { id = (await req('GET', 'current-user'))?.data?.id || ''; } catch (e) { /* older SuiteCRM */ }
			userIds.set(req.credentialKey, id);
			return id;
		}

		function recordUrl(module, id) {
			return id && site ? `${site}/index.php?module=${enc(module)}&action=DetailView&record=${enc(id)}` : undefined;
		}

		/** Download File: the record's file as binary data (web session). */
		async function downloadFile(i, p, o, m, outItem) {
			const id = p('id');
			if (!await files.usesMediaObjects((mod) => moduleFields(node, mod, req))) {
				throw new Error('Download File needs SuiteCRM 8.10+ (media objects); older versions have no API that returns file contents');
			}
			let field = p('fileField', '');
			if (!field || field === AUTO) {
				field = files.usableFileFields(await moduleFields(node, m, req), true)[0]?.name;
				if (!field) throw new Error(`${m} has no file field. Files are on Notes or Documents: use Get Related on this record to find them, then download from there.`);
			}
			const web = await files.webSession(node);
			const f = await files.downloadMedia(web, { module: m, id, field });
			if (!f) {
				if (o.noFile === 'pass') return [outItem({ id, module: m, field, hasFile: false })];
				throw new Error(`${m} record ${id} has no file in "${field}"`);
			}
			const binary = await node.helpers.prepareBinaryData(f.buffer, f.fileName, f.mimeType);
			return [{ json: { id, module: m, field, hasFile: true, fileName: f.fileName, mimeType: f.mimeType, size: f.buffer.length }, binary: { [p('binaryProperty', 'data')]: binary }, pairedItem: { item: i } }];
		}

		/** Runs one input item; returns its output items. */
		async function run(i) {
			const p = (n, fallback) => (n === 'id' || n === 'relatedId' ? rlValue(node.getNodeParameter(n, i, fallback)) : node.getNodeParameter(n, i, fallback));
			const o = p('options', {}) || {};
			const op = p('operation');
			const m = recordOps.includes(op) ? p('module') : '';
			const root = 'module/' + enc(m);
			const outItem = (json) => ({ json, pairedItem: { item: i } });
			const simplified = readOps.includes(op) && p('output', 'simplified') === 'simplified';
			const meta = () => moduleFieldsSafe(node, m, req);
			const records = async (data, extra = {}) => {
				const fields = o.cleanValues && op !== 'related' ? await meta() : {};
				return (Array.isArray(data) ? data : [data]).filter(Boolean).map((row) => outItem({
					...(o.cleanValues ? cleanAttributes(fields, row.attributes) : row.attributes), id: row.id, type: row.type, ...extra,
				}));
			};
			const raw = (r) => [outItem(r && typeof r === 'object' && !Array.isArray(r) ? r : { data: r ?? null })];
			const notFound = (e, id) => {
				if (!isNotFound(e) || !o.notFound || o.notFound === 'error') throw e;
				return o.notFound === 'item' ? [outItem({ found: false, id })] : [];
			};

			if (ID_OPS.includes(op) && !String(p('id', '') || '').trim()) throw new Error('The Record ID is empty');
			if (['link', 'unlink'].includes(op) && !toList(p('relatedId', '')).length) throw new Error('The Related Record ID is empty');
			const formWrite = version >= 2 && writeOps.includes(op) && p('inputMode', 'form') === 'form';
			const attributes = async () => {
				const a = formWrite ? mapperAttributes(p, items[i]) : parse(p('attributes'), 'Attributes');
				if (version >= 3) {
					for (const r of p('relateFields', {})?.relate || []) {
						const idField = String(r.field || '').split('|')[0];
						if (idField) a[idField] = rlValue(r.record);
					}
				}
				return o.convertValues === false ? a : toCrmAttributes(await meta(), a);
			};
			const formQ = version >= 2 && p('queryMode', 'form') === 'form';
			const query = async () => (formQ ? formQuery(p, op, m, op === 'list' ? await meta() : {}) : parse(p('query'), version >= 2 ? 'Additional Query Parameters' : 'Query Parameters'));

			switch (op) {
				case 'modules': return raw(await req('GET', 'meta/modules'));
				case 'fields':
					if (version >= 2 && p('fieldsOutput', 'simplified') === 'simplified') return [outItem(fieldsReference(m, await moduleFields(node, m, req), await formLayoutCells(node, m)))];
					return raw(await req('GET', 'meta/fields/' + enc(m)));
				case 'get': {
					const id = p('id');
					try {
						const r = await req('GET', root + '/' + enc(id), await query());
						return simplified ? records(r.data) : raw(r);
					} catch (e) { return notFound(e, id); }
				}
				case 'list':
				case 'related': {
					const qs = await query();
					const path = op === 'list' ? root : `${root}/${enc(p('id'))}/relationships/${enc(p('linkName'))}`;
					const all = p('returnAll', false);
					// v1 and JSON query mode send the query as written unless Return All is on
					if (!all && !formQ) {
						const r = await req('GET', path, qs);
						return simplified ? records(r.data) : raw(r);
					}
					const data = await readList(req, path, qs, { all, limit: p('limit', 50), maxPages: all ? p('maxPages', 100) : Infinity, keyset: op === 'list' });
					return simplified ? records(data) : raw({ data });
				}
				case 'create': {
					const attrs = await attributes();
					const r = await req('POST', 'module', {}, { data: { type: m, attributes: attrs } });
					return simplified ? records(r.data) : raw(r);
				}
				case 'update': {
					const id = p('id');
					try {
						const r = await req('PATCH', 'module', {}, { data: { type: m, id, attributes: await attributes() } });
						return simplified ? records(r.data) : raw(r);
					} catch (e) { return notFound(e, id); }
				}
				case 'upsert': {
					const attrs = await attributes();
					const fields = await meta();
					const matchFields = formWrite ? (p('columns.matchingColumns', []) || []) : [p('matchField')].filter(Boolean);
					if (!matchFields.length) throw new Error('Choose the field to match on');
					const match = {};
					for (const f of matchFields) {
						const v = formWrite ? attrs[f] : (o.convertValues === false ? p('matchValue') : toCrmAttributes(fields, { [f]: p('matchValue') })[f]);
						if (v === undefined || v === null || v === '') throw new Error(`Fill in a value for the match field "${f}"`);
						match[f] = v;
					}
					const qs = { [`fields[${m}]`]: [...new Set(['date_modified', ...matchFields])].join(','), sort: '-date_modified', 'page[size]': o.onMultiple === 'all' ? PAGE : 2, 'page[number]': 1 };
					for (const [f, v] of Object.entries(match)) qs[`filter[${f}][eq]`] = toFilterValue(fields[f], v);
					const found = await req('GET', root, qs);
					if (!Array.isArray(found.data)) throw new Error('Unexpected search response');
					// SuiteCRM's email filter also matches addresses removed from the record: compare again
					const hits = found.data.filter((r) => Object.entries(match).every(([f, v]) => !/^email[12]$/.test(f) || r.attributes?.[f] === undefined
						|| String(r.attributes[f]).toLowerCase() === String(v).toLowerCase()));
					const body = { ...attrs, ...match };
					if (!hits.length) {
						const r = await req('POST', 'module', {}, { data: { type: m, attributes: body } });
						return simplified ? records(r.data, { _action: 'created' }) : raw({ ...r, action: 'created' });
					}
					if (hits.length > 1 && (o.onMultiple || 'error') === 'error') {
						throw new Error(`More than one ${m} record matches ${Object.entries(match).map(([f, v]) => `${f} = "${v}"`).join(' and ')}`);
					}
					const out = [];
					for (const hit of o.onMultiple === 'all' ? hits : hits.slice(0, 1)) {
						const r = await req('PATCH', 'module', {}, { data: { type: m, id: hit.id, attributes: body } });
						out.push(...(simplified ? await records(r.data, { _action: 'updated' }) : raw({ ...r, action: 'updated' })));
					}
					return out;
				}
				case 'delete': {
					const id = p('id');
					try { return raw(await req('DELETE', root + '/' + enc(id))); } catch (e) { return notFound(e, id); }
				}
				case 'link':
				case 'unlink': {
					const id = p('id');
					const link = p('linkName');
					const base = `${root}/${enc(id)}/relationships/${enc(link)}`;
					const ids = toList(p('relatedId'));
					if (!ids.length) throw new Error('Fill in the Related Record ID');
					let type = op === 'link' ? p('relatedModule', AUTO) : '';
					if (op === 'link' && (!type || type === AUTO)) type = await relatedModuleOf(req, m, id, link);
					const out = [];
					for (const rid of ids) {
						try {
							out.push(...raw(op === 'link'
								? await req('POST', base, {}, { data: { type, id: rid } })
								: await req('DELETE', `${base}/${enc(rid)}`)));
						} catch (e) {
							if (op === 'link' || !/is not related|is not found/i.test(e.detail || '')) throw e;
							out.push(...notFound({ statusCode: 400, detail: 'is not found' }, rid));
						}
					}
					return out;
				}
				case 'uploadFile': return uploadFile(i, p, o, m, outItem);
				case 'downloadFile': return downloadFile(i, p, o, m, outItem);
				case 'custom': {
					const path = p('path');
					if (!/^[A-Za-z0-9_-][A-Za-z0-9_./%-]*$/.test(path) || path.includes('..') || path.includes('//') || /%(?:2e|2f|5c)/i.test(path)) throw new Error('Invalid relative path');
					const method = p('method');
					const qs = parse(version >= 2 ? p('customQuery') : p('query'), 'Query Parameters');
					const body = ['POST', 'PUT', 'PATCH'].includes(method) ? parse(p('body'), 'Body') : undefined;
					return raw(await req(method, path, qs, body));
				}
				default: throw new Error('Unsupported operation');
			}
		}

		const results = new Array(items.length);
		let failure = null;
		let next = 0;
		const concurrency = Math.max(1, Math.min(20, Number(this.getNodeParameter('options.concurrency', 0, 1)) || 1));
		const worker = async () => {
			while (!failure && next < items.length) {
				const i = next++;
				try {
					results[i] = await run(i);
				} catch (e) {
					if (this.continueOnFail()) results[i] = [{ json: { error: e.message, ...(e.description ? { hint: e.description } : {}) }, pairedItem: { item: i } }];
					else failure ??= { i, e };
				}
			}
		};
		await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
		if (failure) {
			const err = new NodeOperationError(this.getNode(), failure.e, { itemIndex: failure.i });
			if (failure.e.description) err.description = failure.e.description;
			throw err;
		}
		return [results.flat().filter(Boolean)];
	}
}

module.exports = { SuiteCrm, _test: { searchPlan, searchQuery, recordLabel, rlValue, fieldsReference } };
