# SuiteCRM node for n8n – records, relationships, files and a trigger (SuiteCRM 8 & 7)

**n8n-nodes-mts-suitecrm** is a free, open-source (MIT) n8n community node for **SuiteCRM 8** (and 7.10+). It reads
and writes any SuiteCRM module through the REST API V8. You pick records by typing their name, upload and download
the files of Notes and Documents, and start workflows when records are created or updated. Nothing needs to be
installed in SuiteCRM, and nothing is hardcoded per module: modules, fields, relationships and lists are loaded from
your CRM, including custom modules and fields.

Published by **[Mien Trung Soft](https://mientrungsoft.com/?utm_source=github&utm_medium=readme&utm_campaign=n8n_suitecrm)**:
SuiteCRM consulting, implementation and plugins.

[![npm](https://img.shields.io/npm/v/n8n-nodes-mts-suitecrm?color=1565c0)](https://www.npmjs.com/package/n8n-nodes-mts-suitecrm)
[![SuiteCRM 8](https://img.shields.io/badge/SuiteCRM-8.x%20%7C%207.10%2B-1565c0)](https://suitecrm.com)
[![n8n community node](https://img.shields.io/badge/n8n-community%20node-ea4b71)](https://docs.n8n.io/integrations/community-nodes/)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![Donate via PayPal](https://img.shields.io/badge/donate-PayPal-0070ba)](https://paypal.me/nhatthieu)

![Upload a file to SuiteCRM from n8n: create a Note and attach it to an Account found by typing its name](docs/images/upload-file-attach-to-record.png)

---

## Why this node?

n8n has no built-in SuiteCRM node, and calling the SuiteCRM API with the HTTP Request node is full of traps: dates
in ISO format are saved as **empty**, lists stop at 20 records, `true` in a filter matches `0`, links accept a wrong
module and write bad data, and SuiteCRM 8.10 files cannot be uploaded with an OAuth token at all. This node handles
all of that, so you can build SuiteCRM workflows by **choosing from lists instead of writing JSON**.

Typical uses:

- **Web form / e-mail → SuiteCRM**: create or update (upsert) Leads and Contacts, attach the e-mail's files as Notes.
- **SuiteCRM → anything**: when a Lead, Contact, Opportunity or Case is created or updated, notify Slack, sync to
  Google Sheets, an ERP or an accounting tool.
- **Documents**: store generated PDFs (quotes, contracts) as Documents linked to the Account, or download them.
- **AI agents**: the node can be used as a tool by n8n AI Agents.

## Features

### SuiteCRM node — operations
Get Record · Get Many · Create · Update · **Upsert** · Delete · Get Related Records · **Link** / **Unlink** Records ·
**Upload File** · **Download File** · Get Modules · Get Fields · Custom API call

### Easy to set up
- **Search-as-you-type record pickers**: type "harbor" or "emma col" and pick the record. Also *By ID* and
  *By URL* (paste the address of a record from SuiteCRM 7 or 8).
- **Relate fields with search**: set a Contact's Account, Assigned To, Campaign… by picking the record.
- **Form or JSON** input for Create / Update / Upsert, with your CRM's field labels.
- **Filters without syntax**: equals, contains, starts / ends with, greater / less than, combined with AND / OR.
- **Get Fields** returns a ready-to-fill JSON template that follows the module's create/edit form.

![Pick a relate field's record by typing its name](docs/images/relate-field-search.png)

### Files (Notes, Documents)
- **Upload File**: create a Note or Document with the file and attach it to an Account, Contact, Case…, or put the file
  on an existing record. No field names or JSON needed: the file field is chosen automatically, and the item's file is
  found whatever its name. Use `*` to store **every e-mail attachment** as its own record.
- **Download File**: get the file of a Note or Document as n8n binary data, with its original name and type.
- Works with **SuiteCRM 8.10+ media files** (the file shows in the SuiteCRM 8 interface) and with the V8 API on older
  versions.
- Checks before sending: blocked extensions (php, js, exe…), *Allowed Extensions*, *Max File Size*, and that the
  record exists, so no file is left orphaned.

![The Note and the Documents created from n8n, shown on the Account in SuiteCRM 8](docs/images/suitecrm-account-notes-documents.png)

### Correct data, every time
- Dates and date-times are converted to the format SuiteCRM stores (UTC); multi-select arrays to `^a^,^b^`.
- **Return All** reads every record (keyset paging, nothing skipped or repeated while data changes), limit up to 10,000.
- **Upsert** matches on one or several fields, tells you `_action: created | updated`, and lets you choose what happens
  when several records match.
- **Link Records** detects the related module itself, so a wrong module type cannot be written.
- **Clean Values** option: HTML entities decoded, numbers, checkboxes and multi-selects returned as real types.
- Readable SuiteCRM errors with a hint, *If Not Found* option, automatic retries (rate limit, gateway errors),
  *Parallel Requests* (1–20) with output order kept.

![Link a Contact to an Account: the related records are suggested as you type](docs/images/link-records-search.png)

### SuiteCRM Trigger
- Starts a workflow when records are **created** or **updated**, in one or several modules.
- Never reports a record twice and does not miss records saved late (safety window, change identified by
  `id + date_modified`).
- Filters, fields to return, and **Ignore Changes by the API User** to avoid CRM → n8n → CRM loops.
- Deletions cannot be seen through the API. For deletions, or for instant events instead of polling, use the free
  **[MTS Webhook](https://github.com/anhnhatuit/MTS_SuiteCRM_Webhook)** add-on: a SuiteCRM workflow action that calls an
  n8n Webhook node.

![SuiteCRM Trigger: modules, events and options](docs/images/suitecrm-trigger.png)

## Workflow templates

Seven ready-to-import workflows, no code: web form → Lead with a follow-up Task, email attachments → Notes, new
Cases → Slack, a daily email of deals closing this week, Contacts → Google Sheets, an upload form that files documents
under an Account, and a welcome email for new Leads. Two of them need nothing but SuiteCRM, so you can try the node in
two minutes. See **[templates/](templates/README.md)**.

![Upload form template: the file becomes a SuiteCRM Document under the Account](docs/images/template-upload-form-workflow.png)

## Requirements

- **n8n** self-hosted, tested on n8n 2.48. (On n8n Cloud, only community nodes verified by n8n can be installed.)
- **SuiteCRM 8.x** (tested on 8.10.2) or **SuiteCRM 7.10+**, with the REST API V8 working
  (`/legacy/Api/V8` on SuiteCRM 8, `/Api/V8` on SuiteCRM 7).
- An **OAuth2 client** in SuiteCRM (see *Setup*).
- For Upload / Download File on SuiteCRM 8.10+ and the form-based template: a SuiteCRM **user name and password**
  (a user without 2FA or SSO).

## Installation

### From the n8n interface (recommended)

1. In n8n, go to **Settings → Community Nodes** and click **Install**.
2. Enter `n8n-nodes-mts-suitecrm`, accept the risk notice and click **Install**.
3. Search for **SuiteCRM** in the nodes panel.

### With npm (queue mode, or n8n installed with npm)

```sh
cd ~/.n8n/nodes
npm install n8n-nodes-mts-suitecrm
# restart n8n (and the workers in queue mode)
```

With Docker, run the same command inside the container in `/home/node/.n8n/nodes`, then restart the container.
See n8n's guide: [Install community nodes](https://docs.n8n.io/integrations/community-nodes/installation/).

### Upgrade

**Settings → Community Nodes → ⋮ → Update**, or `npm update n8n-nodes-mts-suitecrm` in `~/.n8n/nodes`. Existing
workflows keep working: each node keeps the version it was built with.

## Setup

**1. Create an OAuth2 client in SuiteCRM.** Go to **Admin → OAuth2 Clients and Tokens → New Client Credentials
Client**, give it a name and a secret, and choose the **user** the API runs as. The node sees and changes only what
this user is allowed to, so use a dedicated user with the right roles.

**2. Create the credential in n8n.** Add a **SuiteCRM by Nhat Thieu API** credential:

| Field | Value |
|---|---|
| Base URL | SuiteCRM 8: `https://your-crm.example.com/legacy` · SuiteCRM 7: `https://your-crm.example.com` |
| Authentication | OAuth2 Client Credentials |
| Client ID / Client Secret | from step 1 |
| Web Login Username / Password | optional: needed for files on SuiteCRM 8.10+ and the form-based template |

Click **Test**: the message shows which SuiteCRM user the API runs as. Other authentication modes: OAuth2 password
grant, bearer token, custom header, basic auth.

## Quick start

**Create a Lead from a form, avoiding duplicates.** *Form Trigger* → **SuiteCRM: Upsert** on module *Leads*, match
field *Email (email1)*, map the form's fields. The output says whether the Lead was created or updated.

**Store e-mail attachments under the Account.** *Gmail Trigger* (download attachments on) → **SuiteCRM: Get Many**
on *Accounts* filtered by the sender's domain → **SuiteCRM: Upload File**: module *Documents*, *Create a New Record
With the File*, *Attach To: Accounts*, *Attach To Record*: the Account's id, *Input Binary Field*: `*`.

**Notify the team about new Cases.** **SuiteCRM Trigger** on *Cases*, event *Created* → *Slack*.

**Find the fields of a module.** **SuiteCRM: Get Fields** → *Simplified* lists every field with its label, type and
dropdown list, plus a JSON `template` to copy into Create / Update.

## FAQ

**Do I need to install anything in SuiteCRM?**
No. The node uses SuiteCRM's own REST API V8. You only create an OAuth2 client.

**Does it work with custom modules and custom fields?**
Yes. Modules, fields, relationships and file fields are read from your CRM.

**Why is the Web Login needed for files?**
On SuiteCRM 8.10+, files are stored as media objects that only SuiteCRM's web API can create, and that API does not
accept OAuth tokens. The node signs in like a browser and reuses the session for 20 minutes (SuiteCRM allows 5 logins
per 30 minutes). Older versions use the V8 API and need no web login.

**Can I see dropdown labels instead of stored values?**
The V8 API returns stored values (e.g. `Retail`), and filters and writes use them too. *Get Fields* shows each
field's dropdown list name.

**Is the trigger real-time?**
It checks for changes at the interval you set (every minute by default). For instant events, use the
[MTS Webhook](https://github.com/anhnhatuit/MTS_SuiteCRM_Webhook) add-on with an n8n Webhook node.

**Is it free?**
Yes, MIT-licensed, with no license key and no feature limit. If it saves you time, please consider a
[donation](#support-the-project).

## Troubleshooting

- **401 / "invalid client"**: check the Base URL (`/legacy` on SuiteCRM 8), the client ID and secret, and that the
  OAuth2 keys exist on the server (`Api/V8/OAuth2/private.key` and `public.key`, readable by the web server).
- **A module is missing from the list**: the API user cannot access it, or the module is not shown as a tab for that
  user.
- **"Files on SuiteCRM 8 need the web login"**: fill in Web Login Username / Password in the credential.
- **"web login failed"**: wrong password, 2FA/SSO on that user, or too many logins (SuiteCRM blocks after 5 attempts
  in 30 minutes).
- **A date is saved empty** when written with the Custom API operation: use Create / Update, which convert dates.

## Commercial plugins & services

Need more for SuiteCRM? Mien Trung Soft builds SuiteCRM plugins (Kanban, Email Client, Sales Path, Organisation
Chart, Field Access Control, AI tools and more) and provides SuiteCRM implementation, customization and integration
services, including n8n automation.

- 🛒 **Plugin store:** [store.mientrungsoft.com](https://store.mientrungsoft.com/?utm_source=github&utm_medium=readme&utm_campaign=n8n_suitecrm)
- 🌐 **Website:** [mientrungsoft.com](https://mientrungsoft.com/?utm_source=github&utm_medium=readme&utm_campaign=n8n_suitecrm)
- 🔗 **Free add-on:** [MTS Webhook](https://github.com/anhnhatuit/MTS_SuiteCRM_Webhook): send SuiteCRM records to n8n
  from AOW Workflows.

## Contact

- 📧 Email: [anhnhatuit@gmail.com](mailto:anhnhatuit@gmail.com)
- 📞 Phone / Zalo / WhatsApp: [+84 973 131 884](https://wa.me/84973131884)
- 🐞 Bugs and feature requests: [GitHub Issues](https://github.com/anhnhatuit/n8n-node-suitecrm/issues).
  Please include your n8n and SuiteCRM versions, the node's operation and settings, and the error message.

## Support the project

This node is free. If it saves you time or money, a donation helps keep it maintained:

[![Donate via PayPal](https://img.shields.io/badge/Donate-PayPal-0070ba?style=for-the-badge&logo=paypal)](https://paypal.me/nhatthieu)

Thank you! ⭐ Starring the repository also helps other SuiteCRM users find it.

## License

[MIT](LICENSE): free to use, modify and distribute, including in commercial and client projects. Please keep the
copyright notice.

---

*Version history: [CHANGELOG.md](CHANGELOG.md). Developers: see [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).*
