-- Knowledge bases. Every row carries its customer, and composite keys stop a row pointing at another customer's parent.
create extension if not exists vector;

create table knowledge_bases (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations on delete cascade,
  name text not null check (length(name) between 2 and 120),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, org_id)
);
create index knowledge_bases_org_idx on knowledge_bases (org_id);

create table knowledge_documents (
  id uuid primary key default gen_random_uuid(),
  kb_id uuid not null,
  org_id uuid not null,
  source text not null check (source in ('file', 'text', 'page', 'website', 'sitemap')),
  title text not null check (length(title) between 1 and 300),
  url text,
  max_pages int not null default 1 check (max_pages between 1 and 200),
  size_bytes int not null default 0,
  status text not null default 'queued' check (status in ('queued', 'processing', 'ready', 'failed')),
  error text,
  note text,
  attempts int not null default 0,
  claimed_at timestamptz,
  processed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, kb_id, org_id),
  foreign key (kb_id, org_id) references knowledge_bases (id, org_id) on delete cascade,
  check ((source in ('page', 'website', 'sitemap')) = (url is not null))
);
create index knowledge_documents_kb_idx on knowledge_documents (kb_id, created_at desc);
create index knowledge_documents_due_idx on knowledge_documents (created_at) where status in ('queued', 'processing');

create table knowledge_files (
  document_id uuid primary key,
  kb_id uuid not null,
  org_id uuid not null,
  bytes bytea not null check (octet_length(bytes) <= 10485760),
  foreign key (document_id, kb_id, org_id) references knowledge_documents (id, kb_id, org_id) on delete cascade
);

create table document_chunks (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null,
  kb_id uuid not null,
  org_id uuid not null,
  ordinal int not null,
  title text not null,
  url text,
  content text not null,
  embedding vector(384) not null,
  words tsvector generated always as (to_tsvector('simple', title || ' ' || content)) stored,
  unique (document_id, ordinal),
  foreign key (document_id, kb_id, org_id) references knowledge_documents (id, kb_id, org_id) on delete cascade
);
-- No approximate vector index on purpose. One customer has few chunks, so an exact search inside
-- that customer is fast, and an approximate index filtered by customer can miss the right answer.
create index document_chunks_tenant_idx on document_chunks (org_id, kb_id);
create index document_chunks_words_idx on document_chunks using gin (words);

create trigger knowledge_bases_touch before update on knowledge_bases for each row execute function app.touch();
create trigger knowledge_documents_touch before update on knowledge_documents for each row execute function app.touch();

do $$ declare t text; begin
  foreach t in array array['knowledge_bases', 'knowledge_documents', 'knowledge_files', 'document_chunks'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy app_read on %I for select to agentops_app using (org_id in (select app.org_ids(''agents.read'')))', t);
    execute format('create policy app_insert on %I for insert to agentops_app with check (org_id in (select app.org_ids(''agents.write'')))', t);
    execute format('create policy app_update on %I for update to agentops_app using (org_id in (select app.org_ids(''agents.write'')))', t);
    execute format('create policy app_delete on %I for delete to agentops_app using (org_id in (select app.org_ids(''agents.write'')))', t);
    execute format('create policy worker_all on %I for all to agentops_worker using (true) with check (true)', t);
  end loop;
end $$;
grant select, insert, update, delete on knowledge_bases, knowledge_documents to agentops_app;
grant insert, delete on knowledge_files to agentops_app;
grant select on document_chunks to agentops_app;
grant select, update on knowledge_documents to agentops_worker;
grant select on knowledge_files to agentops_worker;
grant select, insert, delete on document_chunks to agentops_worker;
grant select on document_chunks to agentops_runtime;
create policy runtime_read on document_chunks for select to agentops_runtime using (org_id = (select app.tenant_id()));
