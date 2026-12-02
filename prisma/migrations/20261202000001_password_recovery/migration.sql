ALTER TABLE "User" ADD COLUMN "session_version" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "AccessTicket" ADD COLUMN "session_version" INTEGER NOT NULL DEFAULT 0;
CREATE TABLE "PasswordRecovery" (
  "user_id" UUID PRIMARY KEY REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "challenge" UUID NOT NULL,
  "expires_at" TIMESTAMPTZ(3) NOT NULL,
  "available_at" TIMESTAMPTZ(3),
  "attempts" INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX "PasswordRecovery_challenge_key" ON "PasswordRecovery" ("challenge");
CREATE INDEX "PasswordRecovery_available_at_idx" ON "PasswordRecovery" ("available_at");
CREATE INDEX "PasswordRecovery_expires_at_idx" ON "PasswordRecovery" ("expires_at");
