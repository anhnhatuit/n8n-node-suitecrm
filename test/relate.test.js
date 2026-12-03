const assert = require('assert');
const SRC = process.argv[2];
const { SuiteCrm, _test } = require(SRC + '/nodes/SuiteCrm/SuiteCrm.node.js');
const { guessRelates } = require(SRC + '/nodes/SuiteCrm/relate.js');
const V8_FIELDS = { id: { type: 'id' }, last_name: { type: 'varchar', required: true }, birthdate: { type: 'date', required: true },
  account_name: { type: 'relate', source: 'non-db' }, account_id: { type: 'id', source: 'non-db' }, campaign_name: { type: 'relate' }, campaign_id: { type: 'id' },
  reports_to_name: { type: 'relate', source: 'non-db' }, reports_to_id: { type: 'id' }, assigned_user_name: { type: 'relate', source: 'non-db' }, assigned_user_id: { type: 'relate' } };
assert.deepEqual(guessRelates(V8_FIELDS, ['Accounts', 'Campaigns', 'Contacts', 'Users']).map((x) => `${x.idField}>${x.module}`),
  ['account_id>Accounts', 'campaign_id>Campaigns', 'assigned_user_id>Users']); // reports_to cannot be derived → left out, not wrong
let v8 = [];
async function http(o) {
  const u = o.url.replace('https://crm/legacy/Api/', ''); v8.push({ method: o.method, u, body: o.body });
  if (u === 'access_token') return { access_token: 't', expires_in: 3600 };
  if (u === 'V8/meta/fields/Contacts') return { data: { attributes: V8_FIELDS } };
  if (u === 'V8/meta/fields/Accounts') return { data: { attributes: { id: { type: 'id' }, name: { type: 'name' } } } };
  if (u === 'V8/meta/modules') return { data: { attributes: { Accounts: {}, Contacts: {}, Campaigns: {} } } };
  if (u.startsWith('V8/listview') || u.startsWith('V8/search-defs')) throw Object.assign(new Error('nf'), { response: { status: 404 } });
  if (u === 'V8/module/Accounts') return { data: [{ type: 'Account', id: 'acc-1', attributes: { name: 'Acme' } }] };
  if (u === 'V8/module' && o.method === 'POST') return { data: { type: 'Contact', id: 'c1', attributes: o.body.data.attributes } };
  throw new Error('unmocked ' + u);
}
global.fetch = async () => { throw new Error('no web call expected'); };
const cred = { baseUrl: 'https://crm/legacy', auth: 'client_credentials', clientId: 'c', clientSecret: 's', fileUsername: 'web', filePassword: 'pw' };
const lctx = (params) => ({ getCurrentNodeParameter: (n) => params[n], getCredentials: async () => cred, helpers: { httpRequest: http } });
const node = new SuiteCrm();
(async () => {
  // no required logic: nothing pre-selected or mandatory, even for vardef-required fields; foreign keys selectable
  const cols = (await node.methods.resourceMapping.getMappingColumns.call(lctx({ module: 'Contacts', operation: 'create' }))).fields;
  assert.ok(cols.every((c) => c.required === false && c.removed === true));
  assert.ok(cols.some((c) => c.id === 'account_id')); assert.ok(!cols.some((c) => c.id === 'id'));
  const ref = _test.fieldsReference('Contacts', V8_FIELDS);
  assert.ok(ref.fields.every((f) => !('required' in f) && !('requiredInVardefs' in f)));
  assert.ok(!node.description.properties.find((x) => x.name === 'options').options.some((o) => o.name === 'checkRequired'));
  // relate fields: from V8 metadata only, searchable
  const rel = await node.methods.loadOptions.getRelateFields.call(lctx({ module: 'Contacts' }));
  assert.deepEqual(rel.map((x) => x.value).sort(), ['account_id|Accounts', 'assigned_user_id|Users', 'campaign_id|Campaigns']);
  const found = await node.methods.listSearch.searchRelateTarget.call(lctx({ '&field': 'account_id|Accounts' }), 'acme');
  assert.deepEqual(found.results.map((x) => [x.name, x.value]), [['Acme', 'acc-1']]);
  // create with a relate field picked from the list
  const get = (params) => (path, fb) => { const v = path.split('.').reduce((a, k) => (a == null ? undefined : a[k]), params); return v === undefined ? fb : v; };
  const params = { operation: 'create', module: 'Contacts', inputMode: 'json', output: 'simplified', options: {}, attributes: '{"last_name":"Le"}',
    relateFields: { relate: [{ field: 'account_id|Accounts', record: { __rl: true, mode: 'list', value: 'acc-1' } }] } };
  await new SuiteCrm().execute.call({ getInputData: () => [{ json: {} }], getNode: () => ({ typeVersion: 3 }), getNodeParameter: (n, i, fb) => get(params)(n, fb), getCredentials: async () => cred, helpers: { httpRequest: http }, continueOnFail: () => false });
  assert.deepEqual(v8.find((c) => c.method === 'POST' && c.u === 'V8/module').body.data.attributes, { last_name: 'Le', account_id: 'acc-1' });
  console.log('RELATE TESTS PASSED');
})().catch((e) => { console.error(e); process.exit(1); });
