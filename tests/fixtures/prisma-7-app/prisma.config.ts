// Prisma 7 CLI configuration: the datasource url moved here from schema.prisma.
// `env()` resolves at command time from the process environment — exactly how the
// tool delivers a branch database to the toolchain (DATABASE_URL env var), so no
// dotenv loading is involved.
import { defineConfig, env } from "prisma/config";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  datasource: {
    url: env("DATABASE_URL"),
  },
});
