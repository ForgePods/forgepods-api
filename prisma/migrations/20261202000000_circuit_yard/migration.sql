ALTER TABLE "User" ADD COLUMN "outfit" TEXT NOT NULL DEFAULT 'scout';
ALTER TABLE "Forge" ADD COLUMN "station" INTEGER;
WITH assigned AS (
    SELECT id, ROW_NUMBER() OVER (PARTITION BY owner_id ORDER BY created_at, id)::integer AS slot
    FROM "Forge"
)
UPDATE "Forge" f SET station = assigned.slot FROM assigned WHERE f.id = assigned.id;
ALTER TABLE "Forge" ALTER COLUMN station SET NOT NULL;
CREATE UNIQUE INDEX "Forge_owner_id_station_key" ON "Forge" ("owner_id", "station");
