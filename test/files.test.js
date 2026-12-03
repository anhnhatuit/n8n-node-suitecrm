const assert = require('assert');
const SRC = process.argv[2];
const { SuiteCrm } = require(SRC + '/nodes/SuiteCrm/SuiteCrm.node.js');
const files = require(SRC + '/nodes/SuiteCrm/files.js');

const FIELDS = {
  Notes: { id: { type: 'id' }, name: { type: 'name', required: true }, filename: { type: 'varchar' }, file: { type: 'file' }, parent_id: { type: 'parent' } },
  Documents: { id: { type: 'id' }, document_name: { type: 'varchar', required: true }, filename: { type: 'file' }, assigned_user_id: { type: 'relate' } },
  Accounts: { id: { type: 'id' }, name: { type: 'name' }, documents: { type: 'link' }, notes: { type: 'link' } },
};
FIELDS.Notes.parent_type = { type: 'parent_type' }; FIELDS.Notes.assigned_user_id = { type: 'relate' }; FIELDS.Notes.description = { type: 'text' }; FIELDS.Notes.contact_id = { type: 'id' };
let v8 = [], web = [], logins = 0, xsrf = 'x0', sessionValid = true, media = {};
async function http(o) {
  const u = o.url.replace('https://crm/legacy/Api/', '');
  v8.push({ method: o.method, u, body: o.body, qs: o.qs });
  if (u === 'access_token') return { access_token: 't', expires_in: 3600 };
  const mf = /^V8\/meta\/fields\/(\w+)$/.exec(u); if (mf) return { data: { attributes: FIELDS[mf[1]] || {} } };
  if (u.startsWith('V8/listview') || u.startsWith('V8/search-defs')) throw Object.assign(new Error('nf'), { response: { status: 404 } });
  if (u === 'V8/current-user') return { data: { id: 'u-api', type: 'User' } };
  if (/relationships\/documents$/.test(u) && o.method === 'POST') return { meta: { ok: 1 } };
  if (u === 'V8/module' && o.method === 'POST') return { data: { type: 'Note', id: 'new-id', attributes: o.body.data.attributes } };
  if (u === 'V8/module' && o.method === 'PATCH') return { data: { type: 'Note', id: o.body.data.id, attributes: { filename: o.body.data.attributes.filename } } };
  if (/^V8\/module\/\w+\/missing$/.test(u)) throw Object.assign(new Error('400'), { response: { status: 400, data: { errors: { detail: 'Notes module with id missing is not found' } } } });
  if (/^V8\/module\/\w+\/[\w-]+$/.test(u)) return { data: { id: 'x' } };
  throw new Error('unmocked ' + o.method + ' ' + u);
}
const res = (status, body, cookies = [], headers = {}) => ({ status, ok: status < 300, headers: { getSetCookie: () => cookies, get: (k) => headers[k.toLowerCase()] || null }, text: async () => typeof body === 'string' ? body : JSON.stringify(body), arrayBuffer: async () => Buffer.from(body) });
global.fetch = async (url, init = {}) => {
  const path = url.replace('https://crm', '');
  const h = init.headers || {};
  web.push({ path, method: init.method, h, body: init.body });
  const rotate = () => { xsrf = 'x' + (Number(xsrf.slice(1)) + 1); return [`XSRF-TOKEN=${xsrf}; path=/`]; };
  if (path === '/') return res(200, '<title>SuiteCRM</title>', ['PHPSESSID=s1; path=/', ...rotate()]);
  if (path === '/login') { logins++; assert.equal(h['X-XSRF-TOKEN'], xsrf); const b = JSON.parse(init.body); if (b.password !== 'pw') return res(401, { active: false, message: 'missing credentials' }); sessionValid = true; return res(200, { active: true, user: b.username }, rotate()); }
  if (!sessionValid) return res(401, { message: 'unauthenticated' });
  assert.ok(h.Cookie.includes('PHPSESSID=s1'));
  if (path === '/api/private-document-media-objects') { const f = init.body.get('file'); assert.ok(['file', 'filename'].includes(init.body.get('parentField'))); media.m1 = { name: f.name, buf: Buffer.from(await f.arrayBuffer()), type: f.type }; return res(201, { id: 'm1', contentUrl: '/private/media/documents/m1' }, rotate()); }
  if (path === '/api/graphql') {
    const q = JSON.parse(init.body);
    if (q.query.startsWith('mutation')) { assert.deepEqual(q.variables.input.attributes.file || q.variables.input.attributes.filename, { id: 'm1' }); return res(200, { data: { saveRecord: { record: { attributes: { file: { id: 'm1', contentUrl: '/private/media/documents/m1' } } } } } }, rotate()); }
    if (q.variables.record === 'nofile') return res(200, { data: { record: { attributes: { name: 'n' } } } });
    return res(200, { data: { record: { attributes: { file: { id: 'm1', contentUrl: '/private/media/documents/m1', originalName: media.m1.name, mimeType: 'application/pdf' } } } } }, rotate());
  }
  if (path === '/private/media/documents/m1') return res(200, media.m1.buf, rotate(), { 'content-type': 'application/pdf' });
  throw new Error('unmocked fetch ' + path);
};
const cred = { baseUrl: 'https://crm/legacy', auth: 'client_credentials', clientId: 'c', clientSecret: 's', fileUsername: 'filebot', filePassword: 'pw' };
const PDF = Buffer.from('%PDF-1.4 hello');
function ctx(params, items, version = 2) {
  const get = (path, fb) => { const v = path.split('.').reduce((a, k) => (a == null ? undefined : a[k]), params); return v === undefined ? fb : v; };
  return { getInputData: () => items, getNode: () => ({ typeVersion: version }), getNodeParameter: (n, i, fb) => get(n, fb), getCredentials: async () => cred,
    helpers: { httpRequest: http, getBinaryDataBuffer: async (i, prop) => items[i].binary[prop]._buf, prepareBinaryData: async (buf, fileName, mimeType) => ({ data: buf.toString('base64'), fileName, mimeType }) },
    continueOnFail: () => false };
}
const item = (name, buf = PDF) => ({ json: {}, binary: { data: { fileName: name, mimeType: 'application/pdf', _buf: buf } } });
const run = async (params, items = [item('report.pdf')], version = 2) => (await new SuiteCrm().execute.call(ctx({ options: {}, binaryProperty: 'data', ...params }, items, version)))[0];
const run3 = (params, items) => run(params, items, 3);

(async () => {
  // constraints
  assert.throws(() => files.checkFile({ fileName: 'x', size: 1 }), /no extension/);
  assert.throws(() => files.checkFile({ fileName: 'a.php', size: 1 }), /blocked/);
  assert.throws(() => files.checkFile({ fileName: 'a.exe', size: 1, allowedExtensions: 'exe' }), /blocked/);
  assert.throws(() => files.checkFile({ fileName: 'a.png', size: 1, allowedExtensions: 'pdf, .docx' }), /not in Allowed/);
  assert.throws(() => files.checkFile({ fileName: 'a.pdf', size: 0 }), /empty/);
  assert.throws(() => files.checkFile({ fileName: 'a.pdf', size: 3 * 1048576, maxSizeMb: 2 }), /limit is 2 MB/);
  files.checkFile({ fileName: 'a.PDF', size: 10, allowedExtensions: 'pdf', maxSizeMb: 1 });

  // file field list: media field on 8.10
  // 8.10: only the media field of Notes is offered (not the old filename text field); v3 starts with Automatic
  const lo = (version) => ({ getCurrentNodeParameter: () => 'Notes', getCredentials: async () => cred, getNode: () => ({ typeVersion: version }), helpers: { httpRequest: http } });
  let opts = await new SuiteCrm().methods.loadOptions.getFileFields.call(lo(2));
  assert.deepEqual(opts.map((o) => o.value), ['file']);
  opts = await new SuiteCrm().methods.loadOptions.getFileFields.call(lo(3));
  assert.deepEqual(opts.map((o) => o.value), ['__auto__', 'file']);

  // upload to an existing note via media objects (auto)
  let out = await run({ operation: 'uploadFile', module: 'Notes', id: 'n1', fileField: 'file', uploadMethod: 'auto', fileName: '', newRecordAttributes: '{}' });
  assert.equal(out[0].json.method, 'media'); assert.equal(out[0].json.mediaObjectId, 'm1'); assert.equal(logins, 1);
  assert.equal(media.m1.name, 'report.pdf'); assert.equal(media.m1.buf.toString(), PDF.toString());
  // second upload reuses the web session (no new login: SuiteCRM allows 5 per 30 min)
  await run({ operation: 'uploadFile', module: 'Notes', id: 'n1', fileField: 'file', uploadMethod: 'media', newRecordAttributes: '{}' });
  assert.equal(logins, 1);
  // expired session → one re-login, then success
  sessionValid = false;
  await run({ operation: 'uploadFile', module: 'Notes', id: 'n1', fileField: 'file', uploadMethod: 'media', newRecordAttributes: '{}' });
  assert.equal(logins, 2);
  // no record id → creates the Note named after the file, with extra attributes, then attaches
  v8 = [];
  out = await run({ operation: 'uploadFile', module: 'Notes', id: '', fileField: 'file', uploadMethod: 'auto', newRecordAttributes: '{"parent_type":"Accounts","parent_id":"a1"}' });
  assert.deepEqual(v8.find((c) => c.method === 'POST').body.data.attributes, { name: 'report.pdf', parent_type: 'Accounts', parent_id: 'a1' });
  assert.equal(out[0].json.id, 'new-id'); assert.equal(out[0].json.created, true);
  // missing record fails BEFORE uploading
  const before = web.length;
  await assert.rejects(run({ operation: 'uploadFile', module: 'Notes', id: 'missing', fileField: 'file', uploadMethod: 'media', newRecordAttributes: '{}' }), /is not found/);
  assert.ok(!web.slice(before).some((c) => c.path.includes('media-objects')), 'no orphan upload');
  // constraint options are applied
  await assert.rejects(run({ operation: 'uploadFile', module: 'Notes', id: 'n1', fileField: 'file', uploadMethod: 'media', newRecordAttributes: '{}', options: { allowedExtensions: 'docx' } }), /not in Allowed/);
  await assert.rejects(run({ operation: 'uploadFile', module: 'Notes', id: 'n1', fileField: 'file', newRecordAttributes: '{}' }, [item('evil.php')]), /blocked/);
  await assert.rejects(run({ operation: 'uploadFile', module: 'Notes', id: 'n1', fileField: 'filename', uploadMethod: 'media', newRecordAttributes: '{}' }), /old file field/);
  // V8 method: note gets base64; existing Document refused
  v8 = [];
  out = await run({ operation: 'uploadFile', module: 'Notes', id: 'n1', fileField: 'filename', uploadMethod: 'v8', newRecordAttributes: '{}' });
  const patch = v8.find((c) => c.method === 'PATCH').body.data.attributes;
  assert.equal(Buffer.from(patch.filecontents, 'base64').toString(), PDF.toString()); assert.equal(patch.filename, 'report.pdf');
  await assert.rejects(run({ operation: 'uploadFile', module: 'Documents', id: 'd1', fileField: 'filename', uploadMethod: 'v8', newRecordAttributes: '{}' }), /cannot replace the file of an existing Document/);
  // wrong web password → clear error
  cred.filePassword = 'bad'; require(SRC + '/nodes/SuiteCrm/files.js');
  await assert.rejects(run({ operation: 'uploadFile', module: 'Documents', id: 'd2', fileField: 'filename', uploadMethod: 'media', newRecordAttributes: '{}' }), /web login failed/);
  cred.filePassword = 'pw';
  // download
  out = await run({ operation: 'downloadFile', module: 'Notes', id: 'n1', fileField: 'file' });
  assert.equal(out[0].json.fileName, 'report.pdf'); assert.equal(Buffer.from(out[0].binary.data.data, 'base64').toString(), PDF.toString());
  out = await run({ operation: 'downloadFile', module: 'Notes', id: 'nofile', fileField: 'file', options: { noFile: 'pass' } });
  assert.equal(out[0].json.hasFile, false);
  await assert.rejects(run({ operation: 'downloadFile', module: 'Notes', id: 'nofile', fileField: 'file' }), /has no file/);

  // ---- v3: easy upload ----
  // new Note attached to an Account, automatic file field, title, description, assigned to the API user
  v8 = [];
  out = await run3({ operation: 'uploadFile', module: 'Notes', uploadTo: 'new', fileField: '__auto__', recordName: 'Contract signed', recordDescription: 'from n8n',
    attachModule: 'Accounts', attachRecord: { __rl: true, mode: 'list', value: 'a1' } });
  let post = v8.find((c) => c.method === 'POST' && c.u === 'V8/module').body.data.attributes;
  assert.deepEqual(post, { name: 'Contract signed', description: 'from n8n', assigned_user_id: 'u-api', parent_type: 'Accounts', parent_id: 'a1' });
  assert.equal(out[0].json.field, 'file'); assert.deepEqual(out[0].json.attachedTo, { module: 'Accounts', id: 'a1' });
  assert.equal(out[0].json.url, 'https://crm/index.php?module=Notes&action=DetailView&record=new-id');
  // new Document attached to an Account: linked through the "documents" relationship after the upload
  v8 = [];
  out = await run3({ operation: 'uploadFile', module: 'Documents', uploadTo: 'new', fileField: '__auto__', attachModule: 'Accounts', attachRecord: 'a1' });
  post = v8.find((c) => c.method === 'POST' && c.u === 'V8/module').body.data.attributes;
  assert.deepEqual(post, { document_name: 'report.pdf', assigned_user_id: 'u-api' });
  const link = v8.find((c) => /relationships\/documents$/.test(c.u));
  assert.equal(link.u, 'V8/module/Accounts/a1/relationships/documents'); assert.deepEqual(link.body, { data: { type: 'Documents', id: 'new-id' } });
  // attach target missing -> clear error, nothing created
  v8 = [];
  await assert.rejects(run3({ operation: 'uploadFile', module: 'Notes', uploadTo: 'new', fileField: '__auto__', attachModule: 'Accounts', attachRecord: 'missing' }), /chosen in Attach To Record does not exist/);
  assert.ok(!v8.some((c) => c.method === 'POST'), 'no record created');
  // existing record needs a Record
  await assert.rejects(run3({ operation: 'uploadFile', module: 'Notes', uploadTo: 'existing', id: '', fileField: '__auto__' }), /Choose the Record/);
  // the only file of the item is used whatever its name (Gmail: attachment_0)
  const gmail = { json: {}, binary: { attachment_0: { fileName: 'mail.pdf', mimeType: 'application/pdf', _buf: PDF } } };
  out = await run3({ operation: 'uploadFile', module: 'Notes', uploadTo: 'new', fileField: '__auto__', attachModule: '' }, [gmail]);
  assert.equal(out[0].json.fileName, 'mail.pdf');
  // * -> one Note per file; several files with a wrong name -> lists the names
  const two = { json: {}, binary: { attachment_0: { fileName: 'a.pdf', mimeType: 'application/pdf', _buf: PDF }, attachment_1: { fileName: 'b.pdf', mimeType: 'application/pdf', _buf: PDF } } };
  out = await run3({ operation: 'uploadFile', module: 'Notes', uploadTo: 'new', fileField: '__auto__', attachModule: '', binaryProperty: '*' }, [two]);
  assert.deepEqual(out.map((o) => o.json.fileName), ['a.pdf', 'b.pdf']);
  await assert.rejects(run3({ operation: 'uploadFile', module: 'Notes', uploadTo: 'new', fileField: '__auto__', attachModule: '' }, [two]), /Its files are: attachment_0, attachment_1/);
  await assert.rejects(run3({ operation: 'uploadFile', module: 'Notes', uploadTo: 'new', fileField: '__auto__' }, [{ json: {} }]), /has no file\. Put a node/);
  // a module without file field
  await assert.rejects(run3({ operation: 'uploadFile', module: 'Accounts', uploadTo: 'new', fileField: '__auto__' }), /Accounts has no file field\. Files go on Notes or Documents/);
  // download with the automatic field
  out = await run3({ operation: 'downloadFile', module: 'Notes', id: 'n1', fileField: '__auto__' });
  assert.equal(out[0].json.field, 'file'); assert.equal(out[0].json.hasFile, true);
  console.log('FILE TESTS PASSED');
})().catch((e) => { console.error(e); process.exit(1); });
