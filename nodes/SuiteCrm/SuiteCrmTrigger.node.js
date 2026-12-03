'use strict';
const { NodeOperationError } = require('n8n-workflow');
const { session, listModules, moduleFieldsSafe, toDate, dbDateTime, cleanAttributes, toFilterValue } = require('./shared');

const PAGE = 100;

/** `date_modified` as SuiteCRM filters it (UTC `yyyy-MM-dd HH:mm:ss`), from the ISO value the API returns. */
const dbTime = (v) => { const d = toDate(v); return d ? dbDateTime(d) : ''; };

const shift = (t, seconds) => { const d = toDate(t); d.setUTCSeconds(d.getUTCSeconds() + seconds); return dbDateTime(d); };
const EPOCH = '2000-01-01 00:00:00';

/**
 * Records of one module whose date_modified is at or after `from`, oldest first, each version once.
 * A change is identified by `id|date_modified`, so re-reading a period never repeats an event while a newer edit of
 * the same record is a new event. Pages are read by keyset on date_modified (each request starts at the newest second
 * already read), falling back to page numbers only when a whole page shares one second.
 */
async function readChanges(req, module, from, seen, extraQs, maxPages) {
	const rows = [];
	let cursor = from;
	let page = 1;
	let newest = '';
	for (let n = 0; n < maxPages; n++) {
		const r = await req('GET', 'module/' + encodeURIComponent(module), {
			...extraQs, 'filter[date_modified][gte]': cursor, sort: 'date_modified', 'page[size]': PAGE, 'page[number]': page,
		});
		if (!Array.isArray(r?.data)) throw new Error('Unexpected list response from SuiteCRM');
		let last = cursor;
		for (const row of r.data) {
			const t = dbTime(row.attributes?.date_modified);
			if (!t) continue;
			if (t > newest) newest = t;
			if (t > last) last = t;
			const key = row.id + '|' + t;
			if (seen.has(key)) continue;
			seen.set(key, t);
			rows.push(row);
		}
		if (r.data.length < PAGE) return { rows, newest, done: true };
		if (last > cursor) { cursor = last; page = 1; } else page++;
	}
	return { rows, newest, done: false }; // the rest comes on the next poll
}

class SuiteCrmTrigger {
	description = {
		displayName: 'SuiteCRM Trigger by Nhat Thieu',
		name: 'mtsSuiteCrmTrigger',
		icon: 'file:mts.svg',
		group: ['trigger'],
		version: 1,
		subtitle: '={{ ($parameter["modules"] || []).join(", ") }}',
		description: 'Starts the workflow when SuiteCRM records are created or updated',
		defaults: { name: 'SuiteCRM Trigger by Nhat Thieu' },
		inputs: [],
		outputs: ['main'],
		polling: true,
		credentials: [{ name: 'mtsSuiteCrmApi', required: true }],
		properties: [
			{
				displayName: 'Module Names or IDs', name: 'modules', type: 'multiOptions', default: [], required: true,
				description: 'Choose from the list, or specify IDs using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
				typeOptions: { loadOptionsMethod: 'getModules' },
			},
			{
				displayName: 'Events', name: 'events', type: 'multiOptions', default: ['created', 'updated'], required: true,
				options: [
					{ name: 'Created', value: 'created', description: 'Records created since the last check' },
					{ name: 'Updated', value: 'updated', description: 'Existing records changed since the last check' },
				],
			},
			{
				displayName: 'Options', name: 'options', type: 'collection', placeholder: 'Add Option', default: {},
				options: [
					{
						displayName: 'Ignore Changes by the API User', name: 'ignoreOwn', type: 'boolean', default: false,
						description: 'Whether to skip records last modified by the API user, so workflows that write back to SuiteCRM do not trigger themselves',
					},
					{
						displayName: 'Filters', name: 'filters', type: 'fixedCollection', default: {}, placeholder: 'Add Filter',
						typeOptions: { multipleValues: true },
						description: 'Only records matching all of these (applied to every selected module)',
						options: [{
							name: 'condition', displayName: 'Condition', values: [
								{ displayName: 'Field', name: 'field', type: 'string', default: '', placeholder: 'status' },
								{
									displayName: 'Operator', name: 'operator', type: 'options', default: 'eq',
									options: ['eq', 'neq', 'like', 'gt', 'gte', 'lt', 'lte'].map((x) => ({ name: x.toUpperCase(), value: x })),
								},
								{ displayName: 'Value', name: 'value', type: 'string', default: '' },
							],
						}],
					},
					{
						displayName: 'Fields to Return', name: 'fields', type: 'string', default: '', placeholder: 'name,status,assigned_user_id',
						description: 'Comma-separated; empty returns every field. date_entered, date_modified and modified_user_id are always added.',
					},
					{
						displayName: 'Clean Values', name: 'cleanValues', type: 'boolean', default: true,
						description: 'Whether to decode HTML entities and return numbers, checkboxes and multi-select lists as typed values',
					},
					{
						displayName: 'Safety Window (Seconds)', name: 'lookback', type: 'number', default: 60, typeOptions: { minValue: 0, maxValue: 3600 },
						description: 'Each check re-reads this many seconds before the last change seen, to catch records saved late or with a slightly older time. Already-sent changes are never sent twice.',
					},
					{
						displayName: 'Max Pages per Check', name: 'maxPages', type: 'number', default: 20, typeOptions: { minValue: 1, maxValue: 1000 },
						description: 'Pages of 100 records read per module and check; the remainder is picked up by the next check',
					},
				],
			},
		],
	};

	methods = {
		loadOptions: {
			async getModules() {
				return listModules(await session(this));
			},
		},
	};

	async poll() {
		const modules = this.getNodeParameter('modules', []);
		const events = new Set(this.getNodeParameter('events', []));
		const o = this.getNodeParameter('options', {}) || {};
		const state = this.getWorkflowStaticData('node');
		const manual = this.getMode() === 'manual';
		const req = await session(this);
		state.modules ??= {};

		let apiUser = '';
		if (o.ignoreOwn) {
			apiUser = state.apiUser || (await req('GET', 'current-user'))?.data?.id || '';
			state.apiUser = apiUser;
		}

		const out = [];
		for (const module of modules) {
			const fields = o.cleanValues === false && !o.filters ? {} : await moduleFieldsSafe(this, module, req);
			const qs = {};
			for (const c of o.filters?.condition || []) {
				if (!c.field) continue;
				qs[`filter[${c.field}][${c.operator || 'eq'}]`] = toFilterValue(fields[c.field], c.value);
			}
			if (o.fields) {
				const list = new Set(String(o.fields).split(',').map((s) => s.trim()).filter(Boolean));
				for (const f of ['date_entered', 'date_modified', 'modified_user_id']) list.add(f);
				qs[`fields[${module}]`] = [...list].join(',');
			}
			const emit = (row, event) => out.push({
				json: {
					...(o.cleanValues === false ? row.attributes : cleanAttributes(fields, row.attributes)),
					id: row.id, _module: module, _event: event,
				},
			});

			const s = state.modules[module];
			const lookback = Math.max(0, Number(o.lookback ?? 60));
			if (manual) {
				// test run: show the latest records without moving the cursor
				const r = await req('GET', 'module/' + encodeURIComponent(module), { ...qs, sort: '-date_modified', 'page[size]': 3, 'page[number]': 1 });
				for (const row of r?.data || []) {
					const event = dbTime(row.attributes?.date_entered) === dbTime(row.attributes?.date_modified) ? 'created' : 'updated';
					emit(row, event);
				}
				continue;
			}
			const fail = (e) => { throw new NodeOperationError(this.getNode(), `${module}: ${e.message}`, { description: e.description }); };
			if (!s?.since) {
				// first activation: start at the newest change SuiteCRM holds (its own clock, not n8n's) and remember
				// what is inside the safety window, so nothing that exists now is replayed
				let since = EPOCH;
				try {
					const r = await req('GET', 'module/' + encodeURIComponent(module), { ...qs, sort: '-date_modified', 'page[size]': 1, 'page[number]': 1 });
					since = dbTime(r?.data?.[0]?.attributes?.date_modified) || EPOCH;
				} catch (e) { fail(e); }
				const seen = new Map();
				if (since !== EPOCH) await readChanges(req, module, shift(since, -lookback), seen, qs, o.maxPages || 20).catch(fail);
				state.modules[module] = { since, seen: Object.fromEntries(seen) };
				continue;
			}
			// re-read a safety window before the cursor: catches records committed late or written with a slightly
			// older timestamp; versions already sent are recognised by id|date_modified
			const seen = new Map(Object.entries(s.seen || {}));
			const seenIds = new Set([...seen.keys()].map((k) => k.split('|')[0]));
			const from = s.since === EPOCH ? EPOCH : shift(s.since, -lookback);
			let result;
			try { result = await readChanges(req, module, from, seen, qs, o.maxPages || 20); } catch (e) { fail(e); }
			for (const row of result.rows) {
				if (apiUser && row.attributes?.modified_user_id === apiUser) continue;
				// created = first time this record is seen and it was entered inside the period being read
				const event = !seenIds.has(row.id) && dbTime(row.attributes?.date_entered) >= from ? 'created' : 'updated';
				seenIds.add(row.id);
				if (events.has(event)) emit(row, event);
			}
			const since = result.newest > s.since ? result.newest : s.since;
			// keep only the versions still inside the window (bounded)
			const floor = since === EPOCH ? EPOCH : shift(since, -lookback);
			const kept = [...seen.entries()].filter(([, t]) => t >= floor).slice(-20000);
			state.modules[module] = { since, seen: Object.fromEntries(kept) };
		}
		return out.length ? [out] : null;
	}
}

module.exports = { SuiteCrmTrigger };
