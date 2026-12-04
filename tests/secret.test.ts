import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, readFile, writeFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadOrCreateSecret } from "../src/secret.js";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "secret-"));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

describe("loadOrCreateSecret", () => {
  it("creates a random secret file readable only by the owner", async () => {
    const path = join(dir, "nested", "jwt-secret");
    const secret = await loadOrCreateSecret(path);
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    expect((await readFile(path, "utf8")).trim()).toBe(secret);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
  });

  it("returns the same secret on the next start", async () => {
    const path = join(dir, "jwt-secret");
    expect(await loadOrCreateSecret(path)).toBe(await loadOrCreateSecret(path));
  });

  it("uses an existing secret file", async () => {
    const path = join(dir, "jwt-secret");
    await writeFile(path, "my-existing-secret\n");
    expect(await loadOrCreateSecret(path)).toBe("my-existing-secret");
  });
});
