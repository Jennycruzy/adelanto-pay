// Lender's own commands. Runs with the lender's admin key; the agent never has it.
//   node agent/src/lender.ts status
//   node agent/src/lender.ts send-celo <to> <amount>
import { formatEther, parseEther, getAddress, type Address } from "viem";
import { altana, lenderWallet } from "./altana.ts";
import { chainClient } from "./chain.ts";

const [cmd, ...args] = process.argv.slice(2);

const json = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x), 2);

async function main() {
  const { admin, wallet } = await lenderWallet();
  switch (cmd) {
    case "status": {
      const bal = await chainClient.getBalance({ address: wallet.address });
      console.log(json({ wallet: wallet.address, celo: formatEther(bal) }));
      return;
    }
    case "send-celo": {
      const to = getAddress(args[0]) as Address;
      const value = parseEther(args[1]);
      const r = await altana.execute({ wallet, signer: admin, calls: [{ to, value, data: "0x" }] });
      console.log(json({ status: r.status, transactionHash: r.transactionHash }));
      return;
    }
    default:
      console.log("commands: status | send-celo <to> <amount>");
  }
}

await main();
