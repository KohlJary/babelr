-- The wizard now ends with properties.onboardedAt instead of "has a display
-- name". Everyone who already got past it (a local person with a display
-- name) counts as onboarded, so nobody sees it again.
UPDATE "actors"
SET "properties" = COALESCE("properties", '{}'::jsonb) || jsonb_build_object('onboardedAt', to_jsonb(now()))
WHERE "kind" = 'person'
  AND "local" = true
  AND "display_name" IS NOT NULL
  AND NOT (COALESCE("properties", '{}'::jsonb) ? 'onboardedAt');
