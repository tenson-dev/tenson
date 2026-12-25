-- Run outside a transaction after provisioning pg_bigm.
CREATE EXTENSION IF NOT EXISTS pg_bigm;
CREATE INDEX CONCURRENTLY IF NOT EXISTS knowledge_content_bigm_idx
  ON agent_knowledge_chunks USING gin (content gin_bigm_ops);
