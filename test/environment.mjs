// The job runner processes every pending job. Point it only at a dedicated test database.
if (!process.env.TEST_DATABASE_URL) throw new Error("Set TEST_DATABASE_URL to a dedicated, migrated PostgreSQL test database");
process.env.SENTRY_DSN = "";
process.env.AWS_REGION = "us-east-1";
process.env.RECOVERY_EMAIL_FROM = "test@example.test";
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.NODE_ENV = "development";
process.env.PORT ??= "3001";
process.env.SESSION_SECRET ??= "local-test-session-secret-never-use-in-production";
