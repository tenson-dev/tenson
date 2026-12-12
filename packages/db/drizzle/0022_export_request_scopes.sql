-- 旧任务的 query_params 只含列表筛选与排序。技术故障后的重试仍处于 processing。
UPDATE sys_export_jobs
SET query_params = jsonb_build_object(
  'filters', query_params,
  'rows', jsonb_build_object('kind', 'filtered'),
  'columns', jsonb_build_object('kind', 'standard')
)
WHERE status IN ('pending', 'processing');
