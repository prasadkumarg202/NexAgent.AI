# WhatsApp and email

A customer connects these under **WhatsApp and email** in their dashboard. One account can have several numbers and mailboxes, each with its own agent. Chats arrive in the same inbox as the website chat.

## WhatsApp

We use only Meta's official Cloud API. There is no browser automation, and none may be added.

### What the customer needs

1. A Meta app of the Business kind with WhatsApp added, and a phone number that isn't in use in the WhatsApp app.
2. The phone number ID and the WhatsApp Business account ID, from **WhatsApp, API setup**.
3. The app secret, from **App settings, Basic**. The app must be published, or Meta sends no real messages to it.
4. A system user token that never expires, with `whatsapp_business_messaging` and `whatsapp_business_management`.
5. A payment method on the WhatsApp account.

We check all of this with Meta before saving. Then we ask Meta to send this number's messages to `https://<address>/api/v1/webhooks/whatsapp/<channel id>`. Each number has its own address and verify token. The address must be public and use HTTPS. The dashboard shows both values if they have to be entered by hand.

### What Meta charges and forbids

Read in December 2026. Check again before quoting a price.

- Meta bills the customer's WhatsApp account directly. We add nothing and see no prices, only the kind of message that Meta reports.
- Since 1 October 2026, Meta also [charges for ordinary replies](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing/non-template-messages) inside the 24-hour window, not only for templates.
- Outside 24 hours from the person's last message, only an approved template can be sent. The database enforces this.
- Meta bans general-purpose AI assistants on WhatsApp. A business's own agent for support, sales or bookings is [reported to be allowed](https://respond.io/blog/whatsapp-chatbot-policy-2026). Read Meta's current terms before you sell this.
- Someone who writes STOP gets nothing more until they write START. To write to someone first, a team member must confirm that the person agreed.

## Email

Works with any mailbox that offers IMAP on port 993 and SMTP on port 465 or 587, with a password: Hostinger, Zoho, and Gmail with an app password. **Outlook and Microsoft 365 don't work yet**, because Microsoft no longer accepts passwords from other apps.

- Only mail that arrives after connecting is read. The mailbox is opened read-only, so nothing is marked, moved or deleted. We look every 30 seconds.
- The AI writes a draft, and a person approves, edits or drops it. A customer can turn this off, and then the AI sends by itself.
- Newsletters, bounces, automatic replies and mail from the mailbox itself are never stored or answered. Our automatic replies say so in their headers, to stop endless exchanges.
- Sorting finds the topic, marks urgent mail, closes spam and opens a ticket for problems. It is a guess by an AI model, and the inbox says so. A name, phone number or company is kept only when the email contains it. Sorting uses tokens but doesn't count as a reply.
- Replies don't appear in the mailbox's own Sent folder.

## How a message travels

1. **In:** the web app checks the webhook's signature, stores the event and answers. The worker turns it into a chat message. Email goes straight to the worker. A repeat is recognised by Meta's id or the Message-ID.
2. **Answer:** the worker runs the agent, like the website chat does. With approval on, the answer becomes a draft.
3. **Out:** inserting a `messages` row from the agent or a person queues it. A trigger refuses it when it can't be sent, for example `window_closed`. The worker sends it.
4. **Status:** Meta's updates move a message from sent to delivered to read, never back.

When a server is busy we try again. When the connection breaks after we sent, we can't know whether the message arrived, so we don't repeat it. The inbox says so and offers a button.

## Limits

- Files: PNG, JPEG, WebP and PDF up to 5 MB, five for each email. Files can be received, not sent.
- Voice notes are shown as "couldn't be shown". They aren't turned into text.
- Each customer uses their own Meta app. Signing up inside our dashboard (Meta's Embedded Signup) needs us to become a Meta Tech Provider first.

## Settings for the server

Nothing new goes in `.env`. The worker now needs `DATABASE_URL_RUNTIME` and `REDIS_URL`, and `compose.yml` sets both. Without them the worker leaves these channels alone. `META_GRAPH_URL` points at a stand-in for Meta in tests. Never set it in production.
