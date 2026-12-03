'use strict';

const AUTH_MODES = [
	{ name: 'OAuth2 Client Credentials', value: 'client_credentials' },
	{ name: 'OAuth2 Password', value: 'password' },
	{ name: 'Bearer Token', value: 'bearer' },
	{ name: 'API Key / Custom Header', value: 'header' },
	{ name: 'Basic Auth', value: 'basic' },
];

const shownFor = (...modes) => ({ show: { auth: modes } });

class SuiteCrmApi {
	name = 'mtsSuiteCrmApi';
	displayName = 'SuiteCRM by Nhat Thieu API';
	documentationUrl = 'https://docs.suitecrm.com/developer/api/developer-setup-guide/';
	properties = [
		{
			displayName: 'Base URL',
			name: 'baseUrl',
			type: 'string',
			default: 'https://crm.example.com/legacy',
			required: true,
			placeholder: 'https://crm.example.com/legacy',
			description: 'SuiteCRM 8: the site URL followed by /legacy. SuiteCRM 7: the site URL.',
		},
		{ displayName: 'Authentication', name: 'auth', type: 'options', default: 'client_credentials', options: AUTH_MODES },
		{
			displayName: 'Client ID', name: 'clientId', type: 'string', default: '', displayOptions: shownFor('client_credentials', 'password'),
			description: 'From Admin → OAuth2 Clients and Tokens in SuiteCRM',
		},
		{ displayName: 'Client Secret', name: 'clientSecret', type: 'string', typeOptions: { password: true }, default: '', displayOptions: shownFor('client_credentials', 'password') },
		{ displayName: 'Username', name: 'username', type: 'string', default: '', displayOptions: shownFor('password', 'basic') },
		{ displayName: 'Password', name: 'password', type: 'string', typeOptions: { password: true }, default: '', displayOptions: shownFor('password', 'basic') },
		{ displayName: 'Bearer Token', name: 'token', type: 'string', typeOptions: { password: true }, default: '', displayOptions: shownFor('bearer') },
		{ displayName: 'Header Name', name: 'headerName', type: 'string', default: '', displayOptions: shownFor('header') },
		{ displayName: 'Header Value', name: 'headerValue', type: 'string', typeOptions: { password: true }, default: '', displayOptions: shownFor('header') },
		{
			displayName: 'Web Login Username (Optional)', name: 'fileUsername', type: 'string', default: '',
			description: 'SuiteCRM 8 web login, for what OAuth cannot reach: Upload / Download File (8.10+) and the create/edit form used for the Get Fields JSON template. Use a dedicated user without 2FA/SSO. Empty with OAuth2 Password: that user is reused.',
		},
		{ displayName: 'Web Login Password', name: 'filePassword', type: 'string', typeOptions: { password: true }, default: '' },
		{ displayName: 'Timeout (ms)', name: 'timeout', type: 'number', default: 30000 },
	];
}

module.exports = { SuiteCrmApi };
