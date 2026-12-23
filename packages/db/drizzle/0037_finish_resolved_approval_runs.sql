-- Resuming starts a separate Run. The original Run ended when its last
-- interrupt was resolved, regardless of the result of the resumed Run.
UPDATE agent_runs AS r
SET status = 'completed', finished_at = approvals.finished_at
FROM (
  SELECT thread_id, run_id, max(resolved_at) AS finished_at
  FROM agent_interrupts
  GROUP BY thread_id, run_id
  HAVING bool_or(kind = 'tool-approval')
    AND bool_and(status = 'resolved' AND resolved_at IS NOT NULL)
) AS approvals
WHERE r.thread_id = approvals.thread_id AND r.run_id = approvals.run_id
  AND r.status = 'interrupted';
