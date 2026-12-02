// The agent's Altana session: the stored half (AGENT_SESSION_FILE) plus its key (AGENT_KEY_FILE).
import { deserializeSession, signerFromPrivateKey, type Session } from "@altananetwork/sdk";
import { readFileSync } from "node:fs";
import type { Hex } from "viem";

export function loadSession(): Session {
  const keyFile = process.env.AGENT_KEY_FILE;
  const sessionFile = process.env.AGENT_SESSION_FILE;
  if (!keyFile || !sessionFile) throw new Error("set AGENT_KEY_FILE and AGENT_SESSION_FILE");
  const signer = signerFromPrivateKey(readFileSync(keyFile, "utf8").trim() as Hex);
  return deserializeSession(JSON.parse(readFileSync(sessionFile, "utf8")), signer);
}
