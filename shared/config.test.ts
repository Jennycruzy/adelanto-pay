import { test } from "node:test";
import assert from "node:assert/strict";

delete process.env.PUBLIC_URL;
delete process.env.PORT;
const config = await import("./config.ts");

test("defaults point at the public app and its port", () => {
  assert.equal(config.PUBLIC_URL, "https://pay.adelanto.space");
  assert.equal(config.PORT, 8805);
});

test("an empty Textile key counts as no key", () => {
  process.env.TEXTILE_API_KEY = "";
  assert.equal(config.textileApiKey(), undefined);
  process.env.TEXTILE_API_KEY = "tx_live_x.y";
  assert.equal(config.textileApiKey(), "tx_live_x.y");
});
