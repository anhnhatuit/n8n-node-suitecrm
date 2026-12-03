'use strict';
/**
 * Runs every test/*.test.js against a mock SuiteCRM (no CRM, no n8n needed): `npm test`.
 * n8n-workflow is replaced by a small stub (test/stubs), the only part of it the node uses.
 */
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const env = { ...process.env, NODE_PATH: path.join(__dirname, 'stubs') };
let failed = 0;
for (const file of fs.readdirSync(__dirname).filter((f) => f.endsWith('.test.js')).sort()) {
	try {
		const out = execFileSync(process.execPath, [path.join(__dirname, file), root], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
		process.stdout.write(`✓ ${file}  ${out.trim().split('\n').pop()}\n`);
	} catch (e) {
		failed++;
		process.stdout.write(`✗ ${file}\n${e.stdout || ''}${e.stderr || ''}\n`);
	}
}
process.exit(failed ? 1 : 0);
