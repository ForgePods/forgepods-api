ALTER TABLE "User"
    ADD COLUMN "is_admin" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "suspended" BOOLEAN NOT NULL DEFAULT false,
    ADD CONSTRAINT "admin_active" CHECK (NOT is_admin OR (email_verified AND NOT suspended));
