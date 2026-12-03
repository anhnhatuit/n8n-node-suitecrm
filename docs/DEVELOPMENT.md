# Development

Plain JavaScript, no build step: the files in `nodes/` and `credentials/` are what n8n loads.

## Package layout

| Path | Purpose |
|------|---------|
| `credentials/SuiteCrmApi.credentials.js` | credential `mtsSuiteCrmApi` (OAuth2 / token / header / basic, web login) |
| `nodes/SuiteCrm/SuiteCrm.node.js` | node `mtsSuiteCrm`: parameters, list search, load options, execution |
| `nodes/SuiteCrm/SuiteCrmTrigger.node.js` | polling trigger `mtsSuiteCrmTrigger` |
| `nodes/SuiteCrm/shared.js` | V8 session (token cache, retries, errors), field metadata, value conversion |
| `nodes/SuiteCrm/files.js` | file checks, SuiteCRM 8 web session (login, CSRF), media upload / download |
| `nodes/SuiteCrm/relate.js` | relate field → target module, from V8 metadata |
| `nodes/SuiteCrm/template.js` | create/edit form layout (GraphQL `recordView`) for the Get Fields template |
| `test/` | tests against a mock SuiteCRM; **not in the npm package** |

The internal names (`mtsSuiteCrm`, `mtsSuiteCrmTrigger`, `mtsSuiteCrmApi`) must never change: saved workflows and
credentials refer to them.

## Node versions

`SuiteCrm` has versions 1, 2 and 3 (`VERSIONS` in `SuiteCrm.node.js`). A workflow keeps the version it was built with,
so a parameter that changes meaning gets a new version instead of being edited: add the new parameter for version 3
and keep the old one for the older versions. New nodes use the default version (3).

## Tests

```sh
npm test
```

Runs every `test/*.test.js` with Node.js, against a mocked SuiteCRM V8 API and web API (no CRM or n8n needed).
`n8n-workflow` is replaced by `test/stubs/n8n-workflow`. `npm publish` runs the tests first (`prepublishOnly`).

Before a release, also run the node against a real SuiteCRM (create/update/upsert, link, upload/download, trigger)
and open the changed parameters in the n8n editor as a new user would.

## Try it in a local n8n (Docker)

```sh
npm pack                                   # → n8n-nodes-mts-suitecrm-<version>.tgz
docker cp n8n-nodes-mts-suitecrm-<version>.tgz <container>:/home/node/.n8n/nodes/
docker exec -u node -w /home/node/.n8n/nodes <container> \
  npm install ./n8n-nodes-mts-suitecrm-<version>.tgz --omit=peer --legacy-peer-deps
docker restart <container>
```

`--omit=peer` skips `n8n-workflow`, which n8n already provides.

## Release

1. Update `version` in `package.json` and add a `CHANGELOG.md` entry.
2. `npm test`
3. `npm pack --dry-run` and check the file list (only `nodes/`, `credentials/`, README, CHANGELOG, LICENSE).
4. Commit, tag `v<version>`, push.
5. `npm publish --access public` (see below).

### Publishing to npm

```sh
npm login                # once, with the npm account that owns the package
npm publish --access public
```

After a few minutes the package can be installed from **Settings → Community Nodes** in any self-hosted n8n.
To be listed for n8n Cloud, the package must be submitted for verification through n8n's Creator Portal and meet
n8n's [verification guidelines](https://docs.n8n.io/integrations/creating-nodes/build/reference/verification-guidelines/).
