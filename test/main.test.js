const assert = require('assert');
const SRC = process.argv[2];
const { SuiteCrm } = require(SRC + '/nodes/SuiteCrm/SuiteCrm.node.js');
const { SuiteCrmTrigger } = require(SRC + '/nodes/SuiteCrm/SuiteCrmTrigger.node.js');
const shared = require(SRC + '/nodes/SuiteCrm/shared.js');

// ---- fake SuiteCRM ----
const FIELDS = { id: { type: 'id' }, name: { type: 'name', required: true, vname: 'LBL_NAME' }, email1: { type: 'varchar', source: 'non-db' },
  date_entered: { type: 'datetime' }, date_modified: { type: 'datetime' }, modified_user_id: { type: 'assigned_user_name' },
  birthdate: { type: 'date' }, do_not_call: { type: 'bool' }, tags_c: { type: 'multienum' }, amount: { type: 'currency' },
  contacts: { type: 'link', relationship: 'accounts_contacts' }, description: { type: 'text' } };
let db = [], calls = [], nextId = 1;
const iso = (s) => s.replace(' ', 'T') + '+00:00';
function seed(n, ts) { for (let k = 0; k < n; k++) db.push({ id: 'id' + String(nextId++).padStart(5, '0'), attributes: { name: 'R' + nextId, date_entered: ts, date_modified: ts, modified_user_id: 'u1', description: 'a &lt;b&gt; &amp;quot;', amount: '12.50', do_not_call: '1', tags_c: '^x^,^y^' } }); }
function list(qs) {
  let rows = db.slice();
  for (const [k, v] of Object.entries(qs)) {
    const m = /^filter\[(\w+)\]\[(\w+)\]$/.exec(k); if (!m) continue;
    const [, f, op] = m; const get = (r) => f === 'id' ? r.id : (/^date/.test(f) ? r.attributes[f] : r.attributes[f]);
    rows = rows.filter((r) => { const a = String(get(r) ?? ''); return { eq: a === String(v), gt: a > v, gte: a >= v, lt: a < v, neq: a !== String(v) }[op] ?? true; });
  }
  if (qs.sort) { const desc = qs.sort[0] === '-'; const f = qs.sort.replace('-', ''); rows.sort((a, b) => { const x = f === 'id' ? a.id : a.attributes[f], y = f === 'id' ? b.id : b.attributes[f]; return (x < y ? -1 : x > y ? 1 : (a.id < b.id ? -1 : 1)) * (desc ? -1 : 1); }); }
  const size = Number(qs['page[size]'] || 20), num = Number(qs['page[number]'] || 1);
  return rows.slice((num - 1) * size, num * size).map((r) => ({ type: 'Account', id: r.id, attributes: { ...r.attributes, date_entered: iso(r.attributes.date_entered), date_modified: iso(r.attributes.date_modified) },
    relationships: { Contacts: { links: { related: `/V8/module/Accounts/${r.id}/relationships/contacts` } }, Cases: { links: { related: `/V8/module/Accounts/${r.id}/relationships/cases` } } } }));
}
async function http(o) {
  calls.push({ method: o.method, url: o.url.replace('https://crm/legacy/Api/', ''), qs: o.qs, body: o.body });
  const u = o.url.replace('https://crm/legacy/Api/', '');
  if (u === 'access_token') return { access_token: 't', expires_in: 3600 };
  if (u === 'V8/meta/fields/Accounts') return { data: { attributes: FIELDS } };
  if (u === 'V8/meta/modules') return { data: { attributes: { Accounts: { label: 'Accounts' }, Documents: { label: 'Documents' } } } };
  if (u.startsWith('V8/listview') || u.startsWith('V8/search-defs')) throw Object.assign(new Error('nf'), { response: { status: 404 } });
  if (u === 'V8/current-user') return { data: { id: 'apiuser' } };
  if (u === 'V8/module/Accounts' && o.method === 'GET') return { data: list(o.qs || {}) };
  if (u === 'V8/module' && o.method === 'POST') return { data: { type: 'Account', id: 'new', attributes: o.body.data.attributes } };
  if (u === 'V8/module' && o.method === 'PATCH') return { data: { type: 'Account', id: o.body.data.id, attributes: o.body.data.attributes } };
  if (/^V8\/module\/Accounts\/missing$/.test(u)) throw Object.assign(new Error('Request failed with status code 400'), { response: { status: 400, data: { errors: { status: 400, detail: 'Accounts module with id missing is not found' } } } });
  if (/^V8\/module\/Accounts\/[\w]+$/.test(u) && o.method === 'GET') return { data: list({})[0] };
  if (/relationships\/(contacts|documents)$/.test(u) && o.method === 'POST') return { meta: { ok: 1, type: o.body.data.type, id: o.body.data.id } };
  if (/relationships\/cases$/.test(u) && o.method === 'GET') return { data: list(o.qs) };
  throw new Error('unmocked ' + o.method + ' ' + u);
}
const cred = { baseUrl: 'https://crm/legacy', auth: 'client_credentials', clientId: 'c', clientSecret: 's' };
function ctx(params, items = [{ json: {} }], version = 2, extra = {}) {
  const get = (path, fb) => { const v = path.split('.').reduce((a, k) => (a == null ? undefined : a[k]), params); return v === undefined ? fb : v; };
  return { getInputData: () => items, getNode: () => ({ typeVersion: version, name: 'x' }), getNodeParameter: (n, i, fb) => { const v = get(n, fb); return typeof v === 'function' ? v(i) : v; },
    getCredentials: async () => cred, helpers: { httpRequest: http }, continueOnFail: () => false, ...extra };
}
const run = async (params, items, version) => (await new SuiteCrm().execute.call(ctx(params, items, version)))[0].map((x) => x.json);
const last = (pred) => calls.filter(pred).pop();

(async () => {
  // conversions
  assert.equal(shared.toCrmValue({ type: 'datetime' }, '2026-12-01T16:30:00+07:00'), '2026-12-01 09:30:00');
  assert.equal(shared.toCrmValue({ type: 'datetimecombo' }, '2026-12-01'), '2026-12-01 00:00:00');
  assert.equal(shared.toCrmValue({ type: 'datetime' }, '2026-12-01 09:30:00'), '2026-12-01 09:30:00');
  assert.equal(shared.toCrmValue({ type: 'date' }, '2026-12-01T23:30:00+07:00'), '2026-12-01');
  assert.equal(shared.toCrmValue({ type: 'multienum' }, ['a', 'b']), '^a^,^b^');
  assert.equal(shared.toCrmValue({ type: 'multienum' }, 'a, b'), '^a^,^b^');
  assert.equal(shared.toFilterValue({ type: 'bool' }, 'true'), '1');
  assert.deepEqual(shared.cleanAttributes(FIELDS, { description: 'a &lt;b&gt; &amp;quot;', amount: '12.50', do_not_call: '1', tags_c: '^x^,^y^' }), { description: 'a <b> &quot;', amount: 12.5, do_not_call: true, tags_c: ['x', 'y'] });

  // get many: return all over 250 records via keyset
  seed(250, '2026-12-01 08:00:00');
  calls = [];
  let r = await run({ operation: 'list', module: 'Accounts', queryMode: 'form', returnAll: true, maxPages: 10, output: 'simplified', query: '{}' });
  assert.equal(r.length, 250); assert.equal(new Set(r.map((x) => x.id)).size, 250);
  assert.ok(calls.some((c) => c.qs?.['filter[id][gt]']), 'keyset used');
  // limit 150 → 2 pages
  calls = [];
  r = await run({ operation: 'list', module: 'Accounts', queryMode: 'form', returnAll: false, limit: 150, output: 'simplified', query: '{}' });
  assert.equal(r.length, 150);
  // filters with bool + datetime conversion + clean values
  calls = [];
  r = await run({ operation: 'list', module: 'Accounts', queryMode: 'form', limit: 5, output: 'simplified', query: '{}', filterLogic: 'and', options: { cleanValues: true },
    filters: { condition: [{ field: 'do_not_call', operator: 'eq', value: 'true' }, { field: 'date_modified', operator: 'gte', value: '2026-12-01T15:00:00+07:00' }, { field: 'name', operator: 'ends', value: 'x' }] } });
  const q = last((c) => c.url === 'V8/module/Accounts').qs;
  assert.equal(q['filter[do_not_call][eq]'], '1'); assert.equal(q['filter[date_modified][gte]'], '2026-12-01 08:00:00'); assert.equal(q['filter[name][like]'], '%x');
  // create: conversion + required check
  r = await run({ operation: 'create', module: 'Accounts', inputMode: 'json', output: 'simplified', attributes: JSON.stringify({ name: 'A', birthdate: '2026-01-02T10:00:00Z', tags_c: ['p', 'q'], date_modified: '2026-12-01T10:00:00Z' }), options: {} });
  const body = last((c) => c.method === 'POST' && c.url === 'V8/module').body.data.attributes;
  assert.deepEqual(body, { name: 'A', birthdate: '2026-01-02', tags_c: '^p^,^q^', date_modified: '2026-12-01 10:00:00' });
  // upsert form, multi-key: one match → PATCH with _action
  const target = db[3];
  r = await run({ operation: 'upsert', module: 'Accounts', inputMode: 'form', output: 'simplified', options: {},
    columns: { mappingMode: 'defineBelow', value: { name: target.attributes.name, description: 'new' }, matchingColumns: ['name'], schema: [{ id: 'name', type: 'string' }, { id: 'description', type: 'string' }] } });
  assert.equal(r[0]._action, 'updated'); assert.equal(r[0].id, target.id);
  r = await run({ operation: 'upsert', module: 'Accounts', inputMode: 'json', matchField: 'name', matchValue: 'nobody', attributes: '{}', output: 'simplified', options: {} });
  assert.equal(r[0]._action, 'created');
  // not found handling + readable error
  r = await run({ operation: 'get', module: 'Accounts', id: 'missing', queryMode: 'form', output: 'simplified', query: '{}', options: { notFound: 'item' } });
  assert.deepEqual(r, [{ found: false, id: 'missing' }]);
  await assert.rejects(run({ operation: 'get', module: 'Accounts', id: 'missing', queryMode: 'form', output: 'simplified', query: '{}', options: {} }), /SuiteCRM 400 on GET .*is not found/);
  // link: auto-detect related module, several ids
  calls = [];
  r = await run({ operation: 'link', module: 'Accounts', id: db[0].id, linkName: 'contacts', relatedModule: '__auto__', relatedId: 'c1, c2', options: {} });
  assert.deepEqual(r.map((x) => x.meta.type + ':' + x.meta.id), ['Contacts:c1', 'Contacts:c2']);
  // regression (live): "documents" is missing from the relationships block (one link per target module) -> module named like the link
  r = await run({ operation: 'link', module: 'Accounts', id: db[0].id, linkName: 'documents', relatedModule: '__auto__', relatedId: 'd1', options: {} });
  assert.deepEqual(r.map((x) => x.meta.type + ':' + x.meta.id), ['Documents:d1']);
  // parallel requests keep order
  const items = Array.from({ length: 12 }, (_, k) => ({ json: { n: k } }));
  r = await run({ operation: 'update', module: 'Accounts', id: (i) => 'u' + i, inputMode: 'json', attributes: (i) => JSON.stringify({ description: 'd' + i }), output: 'simplified', options: { concurrency: 5 } }, items);
  assert.deepEqual(r.map((x) => x.id), items.map((_, k) => 'u' + k));
  // v1 node unchanged path: list with raw query, no returnAll → single call
  calls = [];
  r = await run({ operation: 'list', module: 'Accounts', query: '{"page[size]":3}', returnAll: false, output: 'simplified' }, undefined, 1);
  assert.equal(r.length, 3); assert.equal(calls.filter((c) => c.url === 'V8/module/Accounts').length, 1);

  // ---- trigger ----
  const state = {};
  const trig = async (mode, options = {}) => { const r = await new SuiteCrmTrigger().poll.call(ctx({ modules: ['Accounts'], events: ['created', 'updated'], options }, undefined, 1, { getWorkflowStaticData: () => state, getMode: () => mode })); return r && [r[0].map((x) => x.json)]; };
  assert.ok((await trig('manual'))[0].length === 3);
  assert.equal(await trig('trigger'), null); // activation: cursor = newest date_modified in the CRM
  const since = state.modules.Accounts.since;
  assert.equal(since, '2026-12-01 08:00:00', 'cursor from CRM data, not n8n clock');
  const later = (s) => { const d = new Date(since.replace(' ', 'T') + 'Z'); d.setUTCSeconds(d.getUTCSeconds() + s); return shared.dbDateTime(d); };
  assert.equal(await trig('trigger'), null, 'existing records not replayed');
  seed(130, later(5)); // 130 records in one second → more than a page sharing a timestamp
  db[0].attributes.date_modified = later(7); // an old record updated
  let out = await trig('trigger');
  assert.equal(out[0].length, 131);
  assert.equal(out[0].filter((x) => x._event === 'updated').length, 1);
  assert.equal(out[0].filter((x) => x._event === 'created').length, 130);
  assert.equal(await trig('trigger'), null, 'no repeats');
  // the reported case: a new record that is the newest change, then edited → must be "updated", never "created" twice
  seed(1, later(20)); const fresh = db[db.length - 1];
  out = await trig('trigger'); assert.deepEqual(out[0].map((x) => x._event), ['created']);
  fresh.attributes.date_modified = later(30);
  out = await trig('trigger'); assert.deepEqual(out[0].map((x) => [x.id, x._event]), [[fresh.id, 'updated']]);
  fresh.attributes.date_modified = later(500); // edited again long after the window
  out = await trig('trigger'); assert.deepEqual(out[0].map((x) => x._event), ['updated']);
  // a late commit: saved with a timestamp older than the cursor but inside the safety window
  seed(1, later(480)); const late = db[db.length - 1];
  out = await trig('trigger'); assert.deepEqual(out[0].map((x) => [x.id, x._event]), [[late.id, 'created']]);
  assert.equal(await trig('trigger'), null, 'late record not repeated');
  // loop prevention
  db[1].attributes.date_modified = later(600); db[1].attributes.modified_user_id = 'apiuser';
  db[2].attributes.date_modified = later(601);
  out = await trig('trigger', { ignoreOwn: true });
  assert.deepEqual(out[0].map((x) => x.id), [db[2].id]);
  console.log('ALL TESTS PASSED');
})().catch((e) => { console.error(e); process.exit(1); });
