CREATE TABLE "dm_key_backups" (
	"actor_id" uuid PRIMARY KEY NOT NULL,
	"blob" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "dm_key_backups" ADD CONSTRAINT "dm_key_backups_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actors"("id") ON DELETE cascade ON UPDATE no action;