# Contracts between modules

Settled so that several people can build at once. Change one only by telling whoever depends on it.

## Ownership and migration numbers

| Module | Owns | Migrations |
| --- | --- | --- |
| Agents (Phase 2) | `ai_providers`, `ai_models`, `ai_agents`, `agent_versions`, `knowledge_*`, `document_chunks` | 0003 to 0009 |
| Website chat | `conversations`, `messages`, notes, handoffs, widget settings | 0010 to 0019 |
| Branding and billing | `usage_records`, invoices, credits, domains, and `services/billing.ts` | 0020 to 0029 |
| Voice | `voice_*` | 0030 to 0039 |
| CRM and workflows | `crm_*`, `workflows`, `workflow_*` | 0040 to 0049 |
| WhatsApp and email | `channel_*`, `whatsapp_*`, `email_accounts`, `reply_drafts`, `message_triage`, `support_tickets` | 0050 to 0059 |
| Home page and sign-up | `signup_requests` | 0060 to 0069 |

A migration may use objects from a lower number only. SQL functions called from application code can come in any order.

## Database access

| Helper | Who it is for |
| --- | --- |
| `asUser(userId, fn)` | Signed-in people. Policies use `app.org_ids('permission')` |
| `asTenant(orgId, fn)` | Visitors, callers and jobs for one customer. Role `agentops_runtime`, policies use `org_id = (select app.tenant_id())` |

Work out `orgId` on the server, for example from the agent's row or a verified webhook. `app.tenant_id()` is null while the customer or its agency is suspended, so nothing is returned. Every new table needs `org_id`, RLS switched on, and policies for the roles that use it. A test fails if RLS is missing.

New permissions: `agents.read`, `agents.write`, `providers.write`. Use `agents.read` to view conversations.

## Agents

`ai_agents (id, org_id, name, type, status, draft, published_version_id, deleted_at)`. `org_id` is the customer. `status` is `draft`, `published` or `paused`. Foreign keys can use `(id, org_id)`.

Call `streamAgent` or `runAgent` from `packages/server/src/services/agent-runner.ts`. Its types are the contract. Neither needs a user, and neither may be called inside a transaction. The runner checks the allowance, records usage and tries fallback models. The channel checks its own rate limits and doesn't call while a person has taken over.

## Conversations

Every channel stores its chats in `visitors`, `conversations` and `messages` (migration 0010).

- A channel without a visitor token opens `asTenant(orgId, fn)`, inserts a visitor, then a conversation, then messages. The website uses `asVisitor`, which also limits the transaction to one visitor.
- Roles are `visitor`, `agent`, `staff` and `system`. The runtime role can't write `staff`. A `system` message holds an event name, not words to show.
- Lock the conversation row with `for update` before inserting a message. Readers page by `messages.seq`, and the lock keeps that order true.
- A visitor has one unresolved conversation at a time. Status is `ai`, `waiting` (a person was asked for), `human` or `resolved`. Call the agent only in `ai` and `waiting`, and check again before storing its reply.
- Call `publish(orgChannel(orgId))` from `events.ts` after a commit, so the inbox updates.
- Permissions: `agents.read` to view, `conversations.reply`, `conversations.delete`, `channels.write`.

## CRM and workflows

- **Receiving:** a channel does nothing for workflows. A trigger on `messages` starts them when a row with role `visitor` is stored, and takes the channel from `conversations.channel`. Fill `visitors.name`, `email` (lower case) and `phone` (+country code and digits), so the CRM recognises people.
- **Sending:** a workflow replies by locking the conversation and inserting a `messages` row with role `agent`, without `reply_to_id`. The channel's own trigger queues the delivery. It may refuse with `P0001`. The message `window_closed` is shown as WhatsApp's 24-hour rule.
- Add a kind of event with `app.emit_event(type, key, data, subject)` in an `asTenant` transaction, or `app.store_event` in a trigger. One key counts once.
- Add contacts with `recognise` in `services/crm.ts`, and change leads with `changeLead`. Both write the history and respect what a person typed. Don't write to `crm_*` directly.
- `set_config('app.quiet', 'on', true)` stops a transaction from starting workflows. Imports use it.
- Permissions: `crm.read`, `crm.write`, `crm.delete` (also export, import and settings), `workflows.read`, `workflows.write`, `approvals.decide`.

## Sending on WhatsApp and email

- To send, insert a `messages` row with the role `agent` or `staff` in a WhatsApp or email conversation, with the conversation locked. A trigger queues it, and the worker sends it. Don't call Meta or a mail server yourself.
- The insert fails with SQLSTATE `P0001` and one of these messages: `window_closed`, `channel_off`, `message_too_long`, `template_unusable`, `opted_out`, `subject_needed`.
- `messages.template` is `{ "id", "params": [] }` for a WhatsApp template, or `{ "subject" }` for an email that starts a thread.
- `openConversation(tx, { connectionId, address, name })` finds or starts the chat with a person, inside `asTenant`.
- To react to incoming messages, watch `messages` with the role `visitor`. A sent message is not a delivered one: read `channel_messages.status`.
- `app.open_ticket(conversation, subject, summary, category, priority)` opens a support ticket, or returns the open one.

## Usage

Billing provides these, granted to `agentops_app` and `agentops_runtime`. For the runtime role, `customer_id` must equal `app.tenant_id()`.

- `app.check_allowance(customer_id, voice)` returns `(allowed, reason)`
- `app.record_usage(customer_id, event_key, source, agent_id, conversation_id, provider, model, messages, input_tokens, output_tokens, embedding_tokens, voice_seconds, cost_usd_micros)`

The runner uses the event key `reply:<messageId>`. Voice uses `voice:<call id>`. Workflows use `step:<step and try>`. A failed AI call records nothing.

`reason` is one of `account_suspended`, `no_subscription`, `payment_required`, `invoice_overdue`, `message_limit`, `voice_limit` or `no_credit`. It starts with `agency_` when the agency's plan is the cause, so never show it to a visitor. Simultaneous replies can pass a limit by a few messages.

`enforce_agent_limit` in `0020` replaces the one from the agents migration. A plan that charges for extra agents has no limit.

## Agency domains

- `siteUrl` in `services/tenants.ts` gives the address to use in links: the agency's own domain when verified, otherwise ours. Never put `APP_URL` in something an agency's customer sees.
- `chatUrl` gives the address that a customer's website loads the chat from.
- `app.domain_org(host)` gives the agency that owns a verified address.

## Secrets

`encryptSecret(orgId, text)` and `decryptSecret(orgId, stored)` in `crypto.ts`, with `SECRETS_KEY` from the environment.
