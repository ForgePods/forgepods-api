BEGIN;
ALTER TABLE "Forge" ADD COLUMN create_key TEXT, ADD COLUMN create_hash TEXT;
CREATE UNIQUE INDEX "Forge_owner_id_create_key_key" ON "Forge"(owner_id,create_key);
CREATE INDEX "Forge_owner_id_created_at_id_idx" ON "Forge"(owner_id,created_at,id);
CREATE INDEX "Workspace_desired_state_last_activity_at_idx" ON "Workspace"(desired_state,last_activity_at);
CREATE TABLE "ForgeJob" (
  id BIGSERIAL PRIMARY KEY, forge_id UUID NOT NULL REFERENCES "Forge"(id) ON DELETE CASCADE ON UPDATE CASCADE,
  kind TEXT NOT NULL, available_at TIMESTAMPTZ(3) NOT NULL DEFAULT now(), attempts INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX "ForgeJob_available_at_id_idx" ON "ForgeJob"(available_at,id);
CREATE INDEX "ForgeJob_forge_id_kind_idx" ON "ForgeJob"(forge_id,kind);
CREATE TABLE "AccessTicket" (
  digest TEXT PRIMARY KEY, owner_id UUID NOT NULL, forge_id UUID NOT NULL, session_hash TEXT NOT NULL, session_end TIMESTAMPTZ(3) NOT NULL, audience TEXT NOT NULL, expires_at TIMESTAMPTZ(3) NOT NULL
);
CREATE INDEX "AccessTicket_expires_at_idx" ON "AccessTicket"(expires_at);
CREATE TABLE "AuthWindow" (key TEXT PRIMARY KEY, expires_at TIMESTAMPTZ(3) NOT NULL, hits INTEGER NOT NULL);
CREATE INDEX "AuthWindow_expires_at_idx" ON "AuthWindow"(expires_at);
CREATE TABLE "RevokedSession" (digest TEXT PRIMARY KEY, expires_at TIMESTAMPTZ(3) NOT NULL);
CREATE INDEX "RevokedSession_expires_at_idx" ON "RevokedSession"(expires_at);
COMMIT;
