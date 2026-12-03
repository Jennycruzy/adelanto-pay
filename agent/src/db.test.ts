import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";

test("two processes can open a fresh record at the same moment", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "adelanto-db-")), "a.sqlite");
  const open = () =>
    new Promise<number>((done) => {
      const p = spawn(process.execPath, ["-e", `import("${new URL("./db.ts", import.meta.url).href}").then(m => { const d = m.openDb(${JSON.stringify(path)}); d.close(); })`], { stdio: "ignore" });
      p.on("exit", (code) => done(code ?? 1));
    });
  for (let round = 0; round < 5; round++) {
    const codes = await Promise.all([open(), open(), open()]);
    assert.deepEqual(codes, [0, 0, 0]);
  }
});
