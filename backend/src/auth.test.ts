import assert from "node:assert/strict";
import test from "node:test";

process.env.DATABASE_URL ??= "postgresql://test:test@127.0.0.1:5432/test";
process.env.JWT_SECRET ??= "unit-test-secret-with-at-least-32-characters";

test("auth module loads the CommonJS jsonwebtoken export in ESM", async () => {
  const auth = await import("./auth.js");
  assert.equal(typeof auth.issueToken, "function");
});
