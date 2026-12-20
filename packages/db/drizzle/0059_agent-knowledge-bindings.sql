CREATE TABLE "agent_definition_knowledge_bases" (
	"definition_id" bigint NOT NULL,
	"knowledge_base_id" bigint NOT NULL,
	CONSTRAINT "knowledge_binding_pk" PRIMARY KEY("definition_id","knowledge_base_id")
);
--> statement-breakpoint
ALTER TABLE "agent_definition_knowledge_bases" ADD CONSTRAINT "knowledge_binding_definition_fk" FOREIGN KEY ("definition_id") REFERENCES "public"."agent_definitions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_definition_knowledge_bases" ADD CONSTRAINT "knowledge_binding_base_fk" FOREIGN KEY ("knowledge_base_id") REFERENCES "public"."agent_knowledge_bases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "knowledge_definition_base_idx" ON "agent_definition_knowledge_bases" USING btree ("knowledge_base_id");