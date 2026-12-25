CREATE EXTENSION IF NOT EXISTS pgroonga;
CREATE INDEX IF NOT EXISTS knowledge_content_pgroonga_idx
  ON agent_knowledge_chunks USING pgroonga (content);
