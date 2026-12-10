-- A deployment upgrades existing Dictionary rows before the next optional seed run.
WITH builtin_types(code, english, japanese) AS (VALUES
    ('sys_common_status', 'General status', '共通ステータス'),
    ('sys_user_status', 'User status', 'ユーザーステータス'),
    ('sys_notice_type', 'Notice type', 'お知らせの種類'),
    ('sys_job_status', 'Job status', 'ジョブステータス'),
    ('sys_login_status', 'Sign-in result', 'ログイン結果')
)
INSERT INTO sys_translations (entity_type, entity_id, locale, translations)
SELECT 'dict_type', dict.id::text, localized.locale, jsonb_build_object('name', localized.label)
FROM builtin_types AS seed
JOIN sys_dict_types AS dict ON dict.code = seed.code
CROSS JOIN LATERAL (VALUES ('en-US', seed.english), ('ja-JP', seed.japanese)) AS localized(locale, label)
ON CONFLICT (entity_type, entity_id, locale) DO NOTHING;
--> statement-breakpoint
WITH builtin_items(code, item_value, english, japanese) AS (VALUES
    ('sys_common_status', 'active', 'Enabled', '有効'),
    ('sys_common_status', 'disabled', 'Disabled', '無効'),
    ('sys_user_status', 'active', 'Active', '有効'),
    ('sys_user_status', 'disabled', 'Disabled', '無効'),
    ('sys_notice_type', 'notice', 'Notification', '通知'),
    ('sys_notice_type', 'announcement', 'Announcement', 'お知らせ'),
    ('sys_job_status', 'pending', 'Pending', '待機中'),
    ('sys_job_status', 'running', 'Running', '実行中'),
    ('sys_job_status', 'success', 'Succeeded', '成功'),
    ('sys_job_status', 'failed', 'Failed', '失敗'),
    ('sys_login_status', 'success', 'Succeeded', '成功'),
    ('sys_login_status', 'failure', 'Failed', '失敗')
)
INSERT INTO sys_translations (entity_type, entity_id, locale, translations)
SELECT 'dict_item', data.id::text, localized.locale, jsonb_build_object('label', localized.label)
FROM builtin_items AS seed
JOIN sys_dict_types AS dict ON dict.code = seed.code
JOIN sys_dict_data AS data ON data.dict_type_id = dict.id AND data.value = seed.item_value
CROSS JOIN LATERAL (VALUES ('en-US', seed.english), ('ja-JP', seed.japanese)) AS localized(locale, label)
ON CONFLICT (entity_type, entity_id, locale) DO NOTHING;
