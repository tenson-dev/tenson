-- Decouple optional demo table "example_attachment_records" from core production Drizzle schema.
-- Existing databases keep their table and data intact; new databases only create it when ENABLE_DEMO_MODULES=true.
SELECT 1;
