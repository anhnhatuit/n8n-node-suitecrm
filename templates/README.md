# SuiteCRM workflow templates for n8n

Ready-made n8n workflows for SuiteCRM 8 and 7, built with the
[SuiteCRM node](../README.md) (`n8n-nodes-mts-suitecrm`) and n8n's built-in nodes: no Code node, nothing to program.
Each one explains its setup in a note on the canvas.

| # | Template | Trigger | Also needs | Try it right away |
|---|----------|---------|------------|:---:|
| 1 | [Web form → Lead, without duplicates, with a follow-up Task](01-web-form-to-suitecrm-lead.json) | n8n Form | – | ✅ |
| 2 | [Save email attachments from known Contacts as Notes](02-email-attachments-to-suitecrm-contact.json) | Gmail | Gmail | |
| 3 | [Post new Cases to a Slack channel](03-new-suitecrm-case-to-slack.json) | SuiteCRM Trigger | Slack | |
| 4 | [Daily email of deals closing this week](04-daily-suitecrm-deals-closing-email.json) | Schedule | SMTP | |
| 5 | [Keep a Google Sheet in sync with Contacts](05-sync-suitecrm-contacts-to-google-sheets.json) | SuiteCRM Trigger | Google Sheets | |
| 6 | [Upload form that files documents under an Account](06-upload-form-to-suitecrm-account-document.json) | n8n Form | – | ✅ |
| 7 | [Welcome email to new Leads, then mark them In Process](07-welcome-email-to-new-suitecrm-leads.json) | SuiteCRM Trigger | SMTP | |

![Template 6: a web form stores the file as a SuiteCRM Document under the Account](../docs/images/template-upload-form-workflow.png)

## How to use a template

1. Install the node: **Settings → Community Nodes → Install** → `n8n-nodes-mts-suitecrm`.
2. In n8n, create a workflow, open the **⋯** menu (top right) → **Import → From URL** (older n8n: *Import from
   URL…*) and paste the template's raw address, for example:
   ```
   https://raw.githubusercontent.com/anhnhatuit/n8n-node-suitecrm/main/templates/01-web-form-to-suitecrm-lead.json
   ```
   Or download the `.json` file and use **Import → From file** (or paste its content on the canvas with Ctrl/Cmd + V).
3. Follow the green note on the canvas: select your SuiteCRM credential in each SuiteCRM node, connect the other
   services, click **Execute workflow** to try it, then activate it.

Good to know:

- Templates 1 and 6 need nothing but SuiteCRM: n8n hosts the form, so you can try them in two minutes.
- The SuiteCRM Trigger checks for changes every minute and starts from *now*: existing records are not replayed.
- A small ⚠ next to *Values to Send* in a SuiteCRM node only means your CRM has more fields than the template lists.
  Nothing needs to be done; the mapped fields are sent as they are.
- Files (templates 2 and 6) on SuiteCRM 8.10+ need the **Web Login** of the SuiteCRM credential.

## What each template does

**1. Web form → Lead.** The form's email is the key: a known email updates the Lead, a new one creates it, sets the
source to *Web Site* and adds a high-priority Task "Call back …" due the next day, under the Lead.

**2. Email attachments → Notes.** When an email with attachments arrives from someone who is a Contact, each attachment
becomes a Note in the Contact's history, with the sender and subject. Emails from unknown senders are ignored.

**3. New Case → Slack.** Posts the case number, subject, priority, account, assignee and a link to the Case.

**4. Deals closing this week.** Every weekday at 8:00, a table of the open Opportunities whose close date is in the
next 7 days, by email. No deals, no email.

**5. Contacts → Google Sheets.** Each new or changed Contact adds or updates its row, matched on the CRM ID.

**6. Upload form → Document under an Account.** Company name, title and file: the file becomes a Document linked to
the Account, which is created if it does not exist yet.

<img src="../docs/images/template-upload-form.png" alt="The upload form hosted by n8n" width="420">

**7. Welcome email to new Leads.** Sends a welcome email to each new Lead with an email address and sets its status to
*In Process*. The trigger ignores changes made by the API user, so this update does not start the workflow again.

## Tested

The SuiteCRM steps of every template were run against SuiteCRM 8.10.2 on n8n 2.48, and the results checked in
SuiteCRM (template 6 through its real web form). The Gmail, Slack, email and Google Sheets steps were set up in the
editor; they run once you connect your own accounts. Have an idea for another template, or did one not work for you? Please open an
[issue](https://github.com/anhnhatuit/n8n-node-suitecrm/issues).
