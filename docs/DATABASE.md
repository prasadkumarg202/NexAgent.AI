# Database

SQL lives in `db/migrations`. Every table has a UUID key, timestamps, foreign keys and Row Level Security.

## Built in Phase 1

```mermaid
erDiagram
  organizations ||--o{ organizations : "parent of"
  organizations ||--o| agencies : "details"
  organizations ||--o| customers : "details"
  organizations ||--o{ memberships : has
  users ||--o{ memberships : holds
  roles ||--o{ memberships : grants
  roles ||--o{ role_permissions : has
  permissions ||--o{ role_permissions : in
  organizations ||--o{ invitations : sends
  users ||--o{ sessions : has
  users ||--o{ password_resets : requests
  organizations ||--o{ pricing_plans : sells
  pricing_plans ||--o{ subscriptions : "priced by"
  organizations ||--o{ subscriptions : "buys and sells"
  subscriptions ||--o{ payments : "paid by"
  organizations ||--o| white_label_settings : "branded by"
  organizations ||--o{ branding_assets : has
  organizations ||--o{ audit_logs : records
  organizations ||--o{ email_outbox : queues
  organizations ||--o{ signup_requests : "is asked by"
  organizations { uuid id PK
    org_type type "platform, agency, customer"
    uuid parent_id FK
    text slug UK
    org_status status }
  memberships { uuid org_id FK
    uuid user_id FK
    text role_key FK }
  subscriptions { uuid subscriber_org_id FK
    uuid seller_org_id FK
    bigint amount_minor "price copied at start"
    subscription_status status
    timestamptz current_period_end }
  payments { text provider
    text provider_ref "unique per seller"
    bigint amount_minor "append-only" }
```

## Website chat and inbox

```mermaid
erDiagram
  ai_agents ||--o| widget_settings : "shown by"
  ai_agents ||--o{ visitors : meets
  visitors ||--o{ conversations : has
  conversations ||--o{ messages : holds
  messages ||--o| message_files : carries
  conversations ||--o{ human_handoffs : "asks for a person"
  conversations ||--o{ conversation_notes : "team only"
```

## Billing and domains

```mermaid
erDiagram
  organizations ||--o{ usage_records : "customer and agency"
  subscriptions ||--o{ usage_statements : "closed periods"
  usage_statements |o--o| invoices : "charged on"
  subscriptions ||--o{ invoices : bills
  invoices ||--o{ payments : "paid by"
  invoices ||--o{ payment_attempts : "payment pages"
  payments ||--o{ refunds : has
  organizations ||--o| credit_wallets : has
  organizations ||--o{ credit_entries : records
  organizations ||--o| billing_profiles : "tax details"
  organizations ||--o| payment_gateways : "gets paid by"
  organizations ||--o{ webhook_events : receives
  organizations ||--o{ custom_domains : verifies
```

## Agents and knowledge

```mermaid
erDiagram
  organizations ||--o{ ai_providers : "connects (any level)"
  ai_providers ||--o{ ai_models : offers
  customer ||--o{ ai_agents : owns
  ai_agents ||--o{ agent_versions : "published as"
  customer ||--o{ knowledge_bases : owns
  knowledge_bases ||--o{ knowledge_documents : holds
  knowledge_documents ||--o| knowledge_files : "original bytes"
  knowledge_documents ||--o{ document_chunks : "split into"
```

An agent's settings, with the ids of its models and knowledge bases, are one JSON value in the draft and in each version, so an old version can always be read back whole. Each chunk holds its own 384-number embedding. Search is exact inside one customer: it is fast at this size and never misses a match, which a shared approximate index can.

## Voice

```mermaid
erDiagram
  organizations ||--o{ voice_connections : "speech and phone keys (any level)"
  ai_agents ||--o| voice_settings : "speaks with"
  ai_agents ||--o{ voice_numbers : answers
  customer ||--o{ voice_consents : records
  ai_agents ||--o{ voice_calls : takes
  voice_numbers ||--o{ voice_calls : carries
  voice_consents ||--o{ voice_calls : allows
  conversations ||--o| voice_calls : "transcript of"
```

## CRM and workflows

```mermaid
erDiagram
  customer ||--o{ crm_contacts : owns
  customer ||--o{ crm_fields : "adds its own"
  crm_contacts ||--o{ crm_leads : becomes
  crm_contacts ||--o{ crm_appointments : books
  crm_contacts ||--o{ crm_reminders : "is followed up by"
  crm_contacts ||--o{ crm_activities : "has a history of"
  crm_contacts ||--o{ crm_contact_visitors : "is recognised as"
  visitors ||--o| crm_contact_visitors : is
  customer ||--o{ workflows : owns
  workflows ||--o{ workflow_versions : publishes
  workflow_events ||--o{ workflow_runs : starts
  workflow_versions ||--o{ workflow_runs : runs
  workflow_runs ||--o{ workflow_steps : takes
  workflow_steps ||--o| workflow_approvals : "waits for"
```

Erasing a contact also erases the runs and events that hold a copy of their details.

## WhatsApp, email and tickets

```mermaid
erDiagram
  customer ||--o{ channel_connections : connects
  ai_agents ||--o{ channel_connections : "answers on"
  channel_connections ||--o| whatsapp_accounts : is
  channel_connections ||--o| email_accounts : is
  channel_connections ||--o{ whatsapp_templates : has
  channel_connections ||--o{ channel_events : receives
  channel_connections ||--o{ channel_optouts : "must not write to"
  visitors ||--o| channel_contacts : "reached at"
  messages ||--o| channel_messages : "delivery of"
  conversations ||--o{ reply_drafts : "waiting for approval"
  messages ||--o| message_triage : "sorted as"
  conversations ||--o{ support_tickets : opens
```

## Planned

`integrations`, `notifications` and `api_keys` also belong to one account each. All planned tables get the same access rules as today's.
