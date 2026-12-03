'use strict';
/** Relate fields (account of a contact, assigned user…) and the module their id points to. */

const USER_KEYS = ['assigned_user_id', 'created_by', 'modified_user_id'];

/**
 * V8's field metadata leaves out a relate field's target module and id field: they are derived from the names
 * (account_name + account_id → Accounts, assigned_user_* → Users), keeping only modules that exist in this CRM.
 */
function guessRelates(fields, moduleNames) {
	const byLower = new Map(moduleNames.map((m) => [m.toLowerCase(), m]));
	const find = (prefix) => {
		const p = prefix.toLowerCase();
		return byLower.get(p + 's') || byLower.get(p) || byLower.get(p + 'es') || byLower.get(p.replace(/y$/, 'ies'))
			|| [...byLower].find(([k]) => k.endsWith('_' + p + 's'))?.[1] || '';
	};
	const out = [];
	const seen = new Set();
	for (const [name, d] of Object.entries(fields)) {
		if (d?.type !== 'relate' || !/_name$/.test(name)) continue;
		const idField = name.replace(/_name$/, '_id');
		if (!fields[idField] || seen.has(idField)) continue;
		const module = USER_KEYS.includes(idField) ? 'Users' : find(idField.replace(/_id$/, ''));
		if (!module) continue;
		seen.add(idField);
		out.push({ name, idField, module, label: d.label || name });
	}
	if (fields.assigned_user_id && !seen.has('assigned_user_id')) out.push({ name: 'assigned_user_id', idField: 'assigned_user_id', module: 'Users', label: 'Assigned To' });
	return out;
}

module.exports = { guessRelates };
