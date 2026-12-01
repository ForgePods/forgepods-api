BEGIN;
-- The previous schema allowed a saved Forge to have no workspace row.
INSERT INTO "Workspace"(id, forge_id, updated_at)
SELECT gen_random_uuid(), f.id, now() FROM "Forge" f
WHERE NOT EXISTS (SELECT 1 FROM "Workspace" w WHERE w.forge_id=f.id)
ON CONFLICT (forge_id) DO NOTHING;

-- A previously opened workspace can already contain student work.
UPDATE "Forge" f SET status='active', updated_at=now()
FROM "Workspace" w WHERE f.id=w.forge_id AND f.status='creating' AND f.create_key IS NULL
AND (w.last_started_at IS NOT NULL OR w.desired_state='running' OR w.status <> 'stopped');
INSERT INTO "ForgeJob"(forge_id,kind)
SELECT id,'adopt' FROM "Forge" WHERE status='creating' AND create_key IS NULL
AND NOT EXISTS (SELECT 1 FROM "ForgeJob" j WHERE j.forge_id="Forge".id);

UPDATE "Workspace" w SET desired_state='stopped', status='stopping', updated_at=now()
FROM "Forge" f WHERE f.id=w.forge_id AND f.status='deleting'
AND NOT EXISTS (SELECT 1 FROM "ForgeJob" j WHERE j.forge_id=f.id AND j.kind='purge');
INSERT INTO "ForgeJob"(forge_id,kind)
SELECT f.id, task.kind FROM "Forge" f CROSS JOIN (VALUES ('DELETE_WORKSPACE'),('purge')) AS task(kind)
WHERE f.status='deleting' AND NOT EXISTS (SELECT 1 FROM "ForgeJob" j WHERE j.forge_id=f.id AND j.kind=task.kind);
COMMIT;
