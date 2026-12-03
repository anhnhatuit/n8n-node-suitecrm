const assert = require('assert');
const SRC = process.argv[2];
const { SuiteCrm, _test } = require(SRC + '/nodes/SuiteCrm/SuiteCrm.node.js');
const { formCells } = require(SRC + '/nodes/SuiteCrm/template.js');
const V8 = { id: { type: 'id' }, first_name: { type: 'varchar' }, last_name: { type: 'varchar', inListView: true }, birthdate: { type: 'date' },
  account_name: { type: 'relate', source: 'non-db' }, account_id: { type: 'id', source: 'non-db' }, parent_name: { type: 'parent' }, parent_type: { type: 'parent_type' }, parent_id: { type: 'id' },
  date_entered: { type: 'datetime' }, email1: { type: 'varchar', source: 'non-db', inListView: true }, tags_c: { type: 'multienum' }, contacts: { type: 'link' } };
const VIEW = { panels: [{ rows: [
  { cols: [{ name: 'first_name' }, { name: 'last_name' }] },
  { cols: [{ name: 'account_name', fieldDefinition: { type: 'relate', id_name: 'account_id', module: 'Accounts' } }, { name: 'date_entered', fieldDefinition: { readOnly: true } }] },
  { cols: [{ name: 'parent_name', fieldDefinition: { type: 'parent', type_name: 'parent_type', id_name: 'parent_id' } }, { name: 'unknown_field' }] },
  { cols: [{ name: 'birthdate' }, { name: 'last_name' }] },
] }], sections: { t: { panels: [{ rows: [{ cols: [{ name: 'tags_c' }] }] }] } } };
// form order, relate → id field, parent → type + id, read-only and unknown fields left out, no duplicates
let ref = _test.fieldsReference('Contacts', V8, formCells(VIEW));
assert.equal(ref.templateFrom, 'create/edit form');
assert.deepEqual(ref.template, { first_name: '', last_name: '', account_id: '', parent_type: '', parent_id: '', birthdate: 'YYYY-MM-DD', tags_c: [] });
// fallback: list view
ref = _test.fieldsReference('Contacts', V8, null);
assert.match(ref.templateFrom, /^list view/); assert.deepEqual(ref.template, { last_name: '', email1: '' });
// through the node: web login → GraphQL recordView
async function http(o) {
  const u = o.url.replace('https://crm/legacy/Api/', '');
  if (u === 'access_token') return { access_token: 't', expires_in: 3600 };
  if (u === 'V8/meta/fields/Contacts') return { data: { attributes: V8 } };
  if (u.startsWith('V8/listview') || u.startsWith('V8/search-defs')) throw Object.assign(new Error('nf'), { response: { status: 404 } });
  throw new Error('unmocked ' + u);
}
const res = (status, body, cookies = []) => ({ status, ok: status < 300, headers: { getSetCookie: () => cookies, get: () => null }, text: async () => JSON.stringify(body) });
global.fetch = async (url, init = {}) => {
  const path = url.replace('https://crm', '');
  if (path === '/') return res(200, {}, ['PHPSESSID=s; path=/', 'XSRF-TOKEN=x1; path=/']);
  if (path === '/login') return res(200, { active: true });
  if (path === '/api/graphql') return res(200, { data: { moduleMetadata: { recordView: VIEW } } });
  throw new Error('unmocked fetch ' + path);
};
const params = { operation: 'fields', module: 'Contacts', fieldsOutput: 'simplified', options: {} };
const ctx = (cred) => ({ getInputData: () => [{ json: {} }], getNode: () => ({ typeVersion: 3 }), getNodeParameter: (n, i, fb) => params[n] ?? fb, getCredentials: async () => cred, helpers: { httpRequest: http }, continueOnFail: () => false });
(async () => {
  let out = (await new SuiteCrm().execute.call(ctx({ baseUrl: 'https://crm/legacy', auth: 'client_credentials', clientId: 'c', clientSecret: 's', fileUsername: 'w', filePassword: 'p' })))[0][0].json;
  assert.equal(out.templateFrom, 'create/edit form'); assert.deepEqual(Object.keys(out.template)[0], 'first_name');
  assert.ok(out.fields.every((f) => !('required' in f)), 'still no required logic');
  out = (await new SuiteCrm().execute.call(ctx({ baseUrl: 'https://crm/legacy', auth: 'client_credentials', clientId: 'c2', clientSecret: 's' })))[0][0].json;
  assert.match(out.templateFrom, /^list view/);
  console.log('TEMPLATE TESTS PASSED');
})().catch((e) => { console.error(e); process.exit(1); });

// regression (live SuiteCRM 8.10): audit, photo, file and full name fields stay out of the template
{
  const path = require('path');
  const { formAttributes } = require(path.join(process.argv[2], 'nodes/SuiteCrm/template.js'));
  const v8 = { first_name: { type: 'varchar' }, photo: { type: 'image' }, full_name: { type: 'fullname', source: 'non-db' }, date_entered: { type: 'datetime' }, date_modified: { type: 'datetime' }, file: { type: 'file' }, description: { type: 'text' } };
  const cells = ['first_name', 'photo', 'full_name', 'date_entered', 'date_modified', 'file', 'description'].map((name) => ({ name, readOnly: false, def: { type: v8[name].type } }));
  require('assert').deepStrictEqual(formAttributes(cells, v8, () => true), ['first_name', 'description']);
  console.log('TEMPLATE EXCLUSION PASSED');
}
