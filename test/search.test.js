const assert = require('assert');
const SRC = process.argv[2];
const { SuiteCrm, _test: t } = require(SRC + '/nodes/SuiteCrm/SuiteCrm.node.js');
const ACC = { id: { type: 'id' }, name: { type: 'name' }, email1: { type: 'varchar', source: 'non-db' }, contacts: { type: 'link' }, cases: { type: 'link' } };
const CON = { id: { type: 'id' }, name: { type: 'name', source: 'non-db' }, first_name: { type: 'varchar' }, last_name: { type: 'varchar' }, email1: { type: 'varchar', source: 'non-db' } };
const CASES = { id: { type: 'id' }, name: { type: 'name' }, case_number: { type: 'int' } };
// plans come only from metadata
assert.deepEqual(t.searchPlan(ACC).textFields, ['name']);
assert.deepEqual(t.searchPlan(CON).textFields, ['first_name', 'last_name']);
assert.deepEqual(t.searchPlan(CASES).numberFields, ['case_number']);
assert.deepEqual(t.searchQuery(t.searchPlan(CON), 'John Smith'), { 'filter[first_name][like]': '%John%', 'filter[last_name][like]': '%Smith%' });
assert.deepEqual(t.searchQuery(t.searchPlan(CON), 'smi'), { 'filter[first_name][like]': '%smi%', 'filter[last_name][like]': '%smi%', 'filter[operator]': 'or' });
assert.deepEqual(t.searchQuery(t.searchPlan(CON), 'a@b.vn'), { 'filter[email1][like]': '%a@b.vn%' });
assert.deepEqual(t.searchQuery(t.searchPlan(CASES), '1042'), { 'filter[name][like]': '%1042%', 'filter[case_number][eq]': '1042', 'filter[operator]': 'or' });
assert.deepEqual(t.searchQuery(t.searchPlan(ACC), '0f8b5b1e-1111-2222-3333-444455556666'), { 'filter[id][eq]': '0f8b5b1e-1111-2222-3333-444455556666' });
assert.equal(t.recordLabel({ first_name: 'An', last_name: 'Nguyễn' }, t.searchPlan(CON), 'x'), 'An Nguyễn');
assert.equal(t.recordLabel({ name: 'Lỗi &quot;A&quot;', case_number: '7' }, t.searchPlan(CASES), 'x'), '#7 Lỗi "A"');
assert.equal(t.rlValue({ __rl: true, mode: 'url', value: 'https://crm/#/accounts/record/0f8b5b1e-1111-2222-3333-444455556666' }), '0f8b5b1e-1111-2222-3333-444455556666');
assert.equal(t.rlValue({ __rl: true, mode: 'url', value: 'https://crm/legacy/index.php?module=Accounts&action=DetailView&record=0f8b5b1e-1111-2222-3333-444455556666' }), '0f8b5b1e-1111-2222-3333-444455556666');
assert.equal(t.rlValue('plain-id'), 'plain-id');

// list search through the node, against a fake CRM
const calls = [];
const rows = (type, n) => Array.from({ length: n }, (_, k) => ({ type, id: `${type}-${k}`, attributes: type === 'Contact' ? { first_name: 'C', last_name: String(k) } : { name: `${type} ${k}` } }));
async function http(o) {
  const u = o.url.replace('https://crm/legacy/Api/', ''); calls.push({ u, qs: o.qs });
  if (u === 'access_token') return { access_token: 't', expires_in: 3600 };
  const mf = /^V8\/meta\/fields\/(\w+)$/.exec(u); if (mf) return { data: { attributes: { Accounts: ACC, Contacts: CON }[mf[1]] } };
  if (u.startsWith('V8/listview') || u.startsWith('V8/search-defs')) throw Object.assign(new Error('nf'), { response: { status: 404 } });
  if (u === 'V8/module/Accounts') return { data: rows('Account', 25) };
  if (u === 'V8/module/Contacts') return { data: rows('Contact', 3) };
  if (/^V8\/module\/Accounts\/[^/]+$/.test(u)) return { data: { relationships: { Contacts: { links: { related: '/V8/module/Accounts/acc1/relationships/contacts' } }, Accounts: { links: { related: '/V8/module/Accounts/acc1/relationships/members' } } } } };
  if (u === 'V8/module/Accounts/acc1/relationships/contacts') return { data: rows('Contact', 2) };
  throw new Error('unmocked ' + u);
}
const cred = { baseUrl: 'https://crm/legacy', auth: 'client_credentials', clientId: 'c', clientSecret: 's' };
const lctx = (params) => ({ getCurrentNodeParameter: (n) => params[n], getCredentials: async () => cred, helpers: { httpRequest: http } });
const node = new SuiteCrm();
(async () => {
  let r = await node.methods.listSearch.searchRecords.call(lctx({ module: 'Accounts' }), 'acme');
  assert.equal(r.results.length, 25); assert.equal(r.paginationToken, 2);
  assert.equal(r.results[0].url, 'https://crm/index.php?module=Accounts&action=DetailView&record=Account-0');
  let q = calls.filter((c) => c.u === 'V8/module/Accounts').pop().qs;
  assert.equal(q['filter[name][like]'], '%acme%'); assert.equal(q['fields[Accounts]'], 'name,date_modified'); assert.equal(q.sort, '-date_modified');
  r = await node.methods.listSearch.searchRecords.call(lctx({ module: 'Accounts' }), '', 2);
  assert.equal(calls.filter((c) => c.u === 'V8/module/Accounts').pop().qs['page[number]'], 2);
  // link: related module auto-detected → contacts searched
  r = await node.methods.listSearch.searchRelated.call(lctx({ module: 'Accounts', operation: 'link', id: { __rl: true, mode: 'list', value: 'acc1' }, linkName: 'contacts', relatedModule: '__auto__' }), 'smith');
  assert.deepEqual(r.results.map((x) => x.name), ['C 0', 'C 1', 'C 2']);
  q = calls.filter((c) => c.u === 'V8/module/Contacts').pop().qs;
  assert.equal(q['filter[operator]'], 'or'); assert.equal(q['fields[Contacts]'], 'first_name,last_name,date_modified');
  // unlink: only currently linked records, through the relationship endpoint (no fields param, it would 400)
  r = await node.methods.listSearch.searchRelated.call(lctx({ module: 'Accounts', operation: 'unlink', id: { __rl: true, mode: 'id', value: 'acc1' }, linkName: 'contacts' }), '');
  assert.deepEqual(r.results.map((x) => x.value), ['Contact-0', 'Contact-1']);
  q = calls.filter((c) => c.u.endsWith('relationships/contacts')).pop().qs;
  assert.ok(!Object.keys(q).some((k) => k.startsWith('fields[')));
  // link: the Record is an expression at design time -> target read from any Accounts record
  calls.length = 0;
  r = await node.methods.listSearch.searchRelated.call(lctx({ module: 'Accounts', operation: 'link', id: { __rl: true, mode: 'id', value: "={{ $('Create Account').first().json.id }}" }, linkName: 'members', relatedModule: '__auto__' }), '');
  assert.ok(calls.some((c) => c.u === 'V8/module/Accounts' && c.qs['page[size]'] === 1), 'reads one Accounts record');
  r = await node.methods.listSearch.searchRelated.call(lctx({ module: 'Accounts', operation: 'link', id: '', linkName: 'contacts', relatedModule: '__auto__' }), '');
  assert.ok(r.results.length > 0, 'link list works without a record id');
  await assert.rejects(node.methods.listSearch.searchRelated.call(lctx({ module: 'Accounts', operation: 'unlink', id: { __rl: true, mode: 'id', value: '={{ $json.id }}' }, linkName: 'contacts' }), ''), /expression is only known when the workflow runs/);
  await assert.rejects(node.methods.listSearch.searchRelated.call(lctx({ module: 'Accounts', operation: 'link', id: 'acc1', linkName: '', relatedModule: '__auto__' }), ''), /Choose the Module and the Relationship first/);
  // versions: v3 has resource locators, v1/v2 keep text ids
  const props = node.description.properties.filter((x) => x.name === 'id' || x.name === 'relatedId');
  assert.deepEqual(props.map((x) => [x.name, x.type, x.displayOptions.show['@version'].join()]), [
    ['id', 'string', '1,2'], ['id', 'string', '1,2'], ['id', 'resourceLocator', '3'], ['id', 'resourceLocator', '3'], ['relatedId', 'string', '1,2'], ['relatedId', 'resourceLocator', '3']]);
  console.log('SEARCH TESTS PASSED');
})().catch((e) => { console.error(e); process.exit(1); });

// regression (live SuiteCRM 8.10): Contacts have a db `title` (job title); label and search must use the person name
{
  const { searchPlan, recordLabel } = require(require('path').join(process.argv[2], 'nodes/SuiteCrm/SuiteCrm.node.js'))._test;
  const f = { name: { type: 'name', source: 'non-db' }, title: { type: 'varchar' }, first_name: { type: 'varchar' }, last_name: { type: 'varchar' }, email1: { type: 'varchar', source: 'non-db' } };
  const plan = searchPlan(f);
  require('assert').deepStrictEqual(plan.textFields, ['first_name', 'last_name']);
  require('assert').strictEqual(recordLabel({ title: 'Owner', first_name: 'An', last_name: 'Nguyen' }, plan, 'x'), 'An Nguyen');
  const bug = searchPlan({ title: { type: 'varchar' }, description: { type: 'text' } });
  require('assert').deepStrictEqual(bug.textFields, ['title']);
  console.log('TITLE REGRESSION PASSED');
}
