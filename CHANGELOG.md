# Changelog

## Unreleased

- **Workflow templates** in `templates/`: web form → Lead with follow-up Task, email attachments → Notes on the
  Contact, new Case → Slack, daily email of deals closing this week, Contacts → Google Sheets, upload form →
  Document under an Account, welcome email to new Leads. Import from URL; no Code node.

## 1.0.0-beta — 2026-12-03

First public release, under the MIT License. Tested on n8n 2.48 with SuiteCRM 8.10.2.

### SuiteCRM node
- Operations: Get Record, Get Many, Create, Update, Upsert, Delete, Get Related Records, Link / Unlink Records,
  Upload File, Download File, Get Modules, Get Fields, Custom API call. Modules, fields, relationships and file
  fields are loaded from the CRM, including custom modules and fields.
- **Search-as-you-type record pickers**: From List (type to search), By ID, By URL (SuiteCRM 7 or 8 record address).
  Link Records suggests records of the related module; Unlink Records suggests the records linked now.
- **Relate fields with search** on Create / Update / Upsert (Account of a Contact, Assigned To…).
- Form or JSON input, with the CRM's field labels; filters (equals, contains, starts / ends with, greater / less
  than) combined with AND / OR; fields to return, sort and limit (up to 10,000).
- **Values written the way SuiteCRM stores them**: dates and date-times in UTC SuiteCRM format (the V8 API saves ISO
  dates as empty), multi-selects as `^a^,^b^`; checkbox filters as `1` / `0`.
- **Return All** reads every record with keyset paging (SuiteCRM returns only 20 rows by default).
- **Upsert** on one or several fields, `_action: created | updated`, choice when several records match.
- **Link Records** detects the related module itself, including links missing from V8's `relationships` block.
- **Upload File** without JSON: create a Note or Document with the file and attach it to an Account, Contact, Case…,
  or put the file on an existing record. Automatic file field; the item's only file is used whatever its name; `*`
  uploads every file of the item. New records are assigned to the credential's user. Checks blocked extensions,
  Allowed Extensions, Max File Size and that the record exists before sending.
- **Download File**: the file of a Note or Document as binary data with its name and MIME type.
- SuiteCRM 8.10+ media files through the web login (session reused; SuiteCRM allows 5 logins per 30 minutes);
  V8 API for older versions.
- **Get Fields**: fields with label, type and dropdown list, links, and a JSON template that follows the module's
  create/edit form.
- Options: Clean Values, Convert Values, If Not Found, If Several Records Match, Parallel Requests (1–20).
- Readable SuiteCRM errors with a hint; retries on rate limit and gateway errors; OAuth token and metadata cache.
- Can be used as a tool by n8n AI Agents.

### SuiteCRM Trigger
- Created / updated records in one or several modules; filters, fields, Ignore Changes by the API User.
- Starting point taken from SuiteCRM's data, safety window for records saved late, each change identified by
  `id + date_modified`: no record reported twice.

### Credential
- OAuth2 client credentials or password grant, bearer token, custom header, basic auth; optional web login for
  files on SuiteCRM 8.10+. The test shows which SuiteCRM user the API runs as.
