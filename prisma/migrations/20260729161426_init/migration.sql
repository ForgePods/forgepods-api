BEGIN;

CREATE TYPE "ForgeStatus" AS ENUM ('creating', 'active', 'deleting', 'error');
CREATE TYPE "WorkspaceDesiredState" AS ENUM ('stopped', 'running');
CREATE TYPE "WorkspaceStatus" AS ENUM ('stopped', 'starting', 'ready', 'stopping', 'error');

CREATE TABLE "User" (
    "id" UUID PRIMARY KEY,
    "username" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "image_url" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL
);

CREATE TABLE "Template" (
    "id" UUID PRIMARY KEY,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "language" TEXT NOT NULL,
    "s3_prefix" TEXT NOT NULL,
    "workspace_image" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL
);

CREATE TABLE "Forge" (
    "id" UUID PRIMARY KEY,
    "owner_id" UUID NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "template_id" UUID NOT NULL REFERENCES "Template"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "status" "ForgeStatus" NOT NULL DEFAULT 'creating',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL
);

CREATE TABLE "Workspace" (
    "id" UUID PRIMARY KEY,
    "forge_id" UUID NOT NULL REFERENCES "Forge"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "desired_state" "WorkspaceDesiredState" NOT NULL DEFAULT 'stopped',
    "status" "WorkspaceStatus" NOT NULL DEFAULT 'stopped',
    "last_activity_at" TIMESTAMPTZ(3),
    "last_started_at" TIMESTAMPTZ(3),
    "last_stopped_at" TIMESTAMPTZ(3),
    "error_message" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL
);

CREATE UNIQUE INDEX "User_username_key" ON "User"("username");
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");
CREATE UNIQUE INDEX "Template_slug_key" ON "Template"("slug");
CREATE UNIQUE INDEX "Forge_owner_id_slug_key" ON "Forge"("owner_id", "slug");
CREATE INDEX "Forge_owner_id_idx" ON "Forge"("owner_id");
CREATE INDEX "Forge_template_id_idx" ON "Forge"("template_id");
CREATE UNIQUE INDEX "Workspace_forge_id_key" ON "Workspace"("forge_id");

COMMIT;
