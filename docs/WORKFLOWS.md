# CRM and workflows

## How a workflow runs

1. A database trigger notices what happened, such as a new message or lead, and stores an event in the same transaction. It does so only if an active workflow starts that way.
2. The worker turns each event into one run for each matching workflow. The unique keys mean a repeated event starts nothing.
3. The worker takes a run for six minutes at a time and moves it on, step by step. A customer has at most three runs moving at once, so one busy customer can't hold up the others.
4. Steps inside our database are saved together with the run's position. A crash or retry can't do them twice.
5. AI, knowledge search and requests to other systems happen outside a transaction. If the worker stops during one, AI and searches are asked again. A request that may have changed another system isn't repeated: the step fails and says so.

Workflows can start each other up to five levels deep. A run has at most 500 steps, and a repeat has at most 100 items. Runs are kept for 90 days.

A run always keeps the version it started with. The drawing on screen is a draft, saved as you work, and goes live only when published.

**Tests** contact nobody and change nothing. AI steps, knowledge searches and GET requests really happen, and each AI step counts as one AI message.

## Contacts from chats

When a chat has been quiet for ten minutes, the worker looks for an email address and phone number in what the visitor wrote and in the pre-chat form. This uses no AI. Letting the AI write a summary and update the lead is off until the customer turns it on, because each chat costs one AI message.

Automation fills in blanks. It never overwrites a field that a person typed. On a website anyone can type someone else's email address, so a workflow's reply there uses only what that visitor gave, never what the CRM knows.

## Starting a workflow from another system

Choose "Webhook is called" as the start, make an address and publish. n8n, a website form or any other system can then call it:

```sh
curl -X POST "https://your-address/api/v1/hooks/TOKEN" \
  -H "content-type: application/json" -H "idempotency-key: form-1042" \
  -d '{"name": "Asha Rao", "phone": "9800000000", "message": "Please call me"}'
```

- The address holds the secret. It is stored as a hash and shown once. Making a new one stops the old one.
- `{"ok": true, "repeated": true}` means that this `idempotency-key` was used before, and nothing started.
- The body can be JSON or a web form, up to 100 KB. The limit is 120 calls a minute for each workflow.
- Use the values as `{{trigger.body.name}}`.

For signed calls, send `X-Timestamp` with the time in seconds, and `X-Signature` with `sha256=` and the hex HMAC-SHA256 of `timestamp.body`, made with the signing key. A signature is accepted for five minutes and counts once.

## Writing to someone first

"Send a WhatsApp template" and "Send an email" write to people who may have no chat yet. "Reply in the chat" is for answering.

- WhatsApp needs a template that Meta has approved, made under "WhatsApp and email". Meta charges the customer for each one. People must have agreed to be written to, and someone who wrote STOP gets nothing: the step fails and takes its "If it fails" path.
- Email goes out from the customer's own connected mailbox, and answers arrive in the inbox.
- The message is queued together with the step, so a retry can't send it twice. "Finished" means queued. The inbox shows whether it was delivered.
- One account's workflows can write to 500 people a day this way.

## Calling another system

"Call another system" sends HTTPS requests to public addresses only, so an n8n that it calls needs a public address. Every request carries an `Idempotency-Key`. Retries are off by default. Turn them on only if the other system can take the same request twice.

## The drawing

The canvas is [React Flow](https://reactflow.dev), under the MIT licence. Its authors ask that the small "React Flow" label stays unless you subscribe to React Flow Pro, so it is visible to customers.

## Adding a step

Add it to `NODES` in `packages/server/src/shared-workflows.ts`. The form, checks and value menu come from there. Then add what it does to `workflow-engine.ts`, and an icon in `apps/web/src/components/workflows/looks.ts`.
