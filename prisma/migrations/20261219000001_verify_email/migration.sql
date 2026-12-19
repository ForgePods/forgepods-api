ALTER TABLE "User" ADD COLUMN "email_verified" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "PasswordRecovery" ADD COLUMN "verification" BOOLEAN NOT NULL DEFAULT false;
-- Previously issued sessions and workspace tickets must not bypass verification.
UPDATE "User" SET session_version = session_version + 1;
