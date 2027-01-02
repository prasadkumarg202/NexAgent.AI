# Security checklist

| Area | Status |
| --- | --- |
| Row Level Security on every table, checked by a test that fails if one is missed | ✅ |
| App logins can't bypass it, own tables or read password hashes | ✅ |
| Passwords hashed with argon2id. Session, invitation and reset tokens stored only as hashes | ✅ |
| Sessions end after 14 days, or 7 days unused. A password change ends the others | ✅ |
| Sign-in limits per account and per address. If Redis is down, sign-in stops rather than going unlimited | ✅ |
| Changes accepted only from the app's own pages (cross-site request forgery) | ✅ |
| Scripts limited by a per-page content security policy | ✅ |
| All input validated on the server. Uploads checked by content, SVG refused | ✅ |
| Audit log and payments can't be edited, even by the database owner's normal queries | ✅ |
| Queued mail can't be read by the app, and its links are erased after sending | ✅ |
| Secrets only in `.env`, which is not in Git | ✅ |
| WhatsApp tokens and mailbox passwords encrypted, never shown again, and erased when the channel is removed | ✅ |
| WhatsApp webhooks accepted only with a valid signature from that customer's own Meta app | ✅ |
| A customer's mail server can't be an address on our own network, and its certificate is checked | ✅ |
| Backups checked by reading them back | ✅ |
| Copies of backups kept off the server, and encrypted | Open. You set this up |
| Two-step sign-in | Open. Recommended for Super Admins before real customers join |
| AI keys encrypted with AES-256-GCM and bound to their account. The app can save a key but not read one | ✅ |
| Knowledge search limited to one customer by both the query and the database rules | ✅ |
| Documents given to the AI as marked reference text, and agents can only talk, so a hostile document can't trigger an action. No defence stops every prompt injection | ✅ |
| Web pages fetched only from public addresses, checked again on each redirect. Only the platform owner can enter an AI provider's address | ✅ |
| Files opened in a separate process with memory and time limits, in a container with no database access | ✅ |
| Website visitors hold a random token, stored as a hash, and the database limits them to their own chats | ✅ |
| Only listed websites can show a chat, enforced by the browser through `frame-ancestors` | ✅ |
| Visitor messages, files and new chats limited per visitor and per address | ✅ |
| Files checked by content and served so that they can't run scripts. Not scanned for viruses | Partly |
| Razorpay webhooks checked by signature twice, and each payment counted once | ✅ |
| Invoices, credits, payments and usage can only change through database functions, not by the app | ✅ |
| Gateway keys encrypted, and never sent back to a browser | ✅ |
| Only an account's own members can change where its money goes, not even the platform | ✅ |
| A domain works only after its owner proves control, and stops three days after the proof is removed | ✅ |
| Twilio webhooks checked by signature, and Exotel streams by a password kept only as a hash | ✅ |
| Workflows run with the restricted role for one customer, and website visitors can't read the CRM through it | ✅ |
| Workflows call public HTTPS addresses only, checked at the moment of connecting. Keys are encrypted and tied to the site they were entered for | ✅ |
| Incoming workflow webhooks use a secret address stored as a hash, with optional signatures. Repeats are ignored | ✅ |
| High-risk steps can wait for a person with permission to approve | ✅. The customer must add the step |
| Sign-up requests give no access until a Super Admin approves. Only Super Admins can read them, and the form is limited per address and in total | ✅ |
| CSV exports can't run formulas in a spreadsheet | ✅ |
| Webhook signatures for WhatsApp | With that channel |
| Data export, deletion and retention for GDPR and India's DPDP Act | Open. Needed before real customer data. Have the privacy terms checked by a lawyer |
| Independent security test | Open. Before launch |
