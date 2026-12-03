# ADELANTO

**Pay anyone in naira from your MiniPay dollars. Your agent pays the loan back on its own from the next dollars you receive, inside limits you set and can cancel.**

Rent is due today. Payday is Friday. Your savings are in dollars.
ADELANTO pays the naira bill now in cNGN, holds a little of your USDT as security, and closes the loan from your next deposit, so your savings stay in dollars.

App: **https://pay.adelanto.space** (opens inside MiniPay)

Built on Celo mainnet:

- **MiniPay** Mini App for borrowers and the people they pay
- **Textile FX** for every USD₮ ↔ cNGN conversion
- **Altana** smart agentic wallet: the lending pool is the lender's own wallet, and the agent acts only through a session key with a spend cap, a contract allowlist and an expiry, revocable in one transaction
- **Self** so a person's limit follows the person, not the wallet
- **x402** for agents that pay per request

## Onchain identity

| | |
|---|---|
| Agent (ERC-8004, Celo) | [#10212](https://8004scan.io/agents/celo/10212) in registry `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432`, [registration tx](https://celoscan.io/tx/0xcbeac200ac2402d1fb7c10efbc831e76732dd1d8b6f6e0e06d1317470d3f53c0) |
| LoanBook contract | [`0xBA4A810B355186720Df9e26b284849050B50dEc2`](https://celo.blockscout.com/address/0xBA4A810B355186720Df9e26b284849050B50dEc2) (source verified) |
| Agent wallet (Altana, lending pool) | [`0xc6972969D87914DB0a2B5533b9f948dC5a139518`](https://celoscan.io/address/0xc6972969D87914DB0a2B5533b9f948dC5a139518) |

## How it runs

| Part | Where |
|---|---|
| `contracts/src/LoanBook.sol` | Loans, security and repayment rules, on Celo |
| `agent/src/main.ts` | The agent: reads each request, checks it (`agent/src/decide.ts`), pays or refuses through its Altana session key |
| `agent/src/rate.ts` | Naira rate from Textile FX, with the Uniswap pool beside it |
| `web/server.ts` | The MiniPay app, its API and the [proof page](https://pay.adelanto.space/proof) |
| `web/client/app.ts` | The app in the browser: two tagged transactions per loan, signed in MiniPay |
| `ops/systemd/` | The two services on the server |

## Attribution

Every transaction carries the ERC-8021 code `celo_522446ba46fb`, the code Loops House assigned to this entry (`shared/tag.ts`).

## Develop

```bash
npm install
npm run typecheck
npm test
npm run build          # bundles the app into web/public/app.js
node web/server.ts     # http://127.0.0.1:8805, no secrets needed to start
```

Settings are read from the environment; `.env.example` lists them. Nothing needs a secret to build or test.

Ask Textile for a live price (a firm quote with `TEXTILE_API_KEY` set; nothing is sent onchain):

```bash
node agent/src/quote.ts USDT cNGN 1 0xc6972969D87914DB0a2B5533b9f948dC5a139518
```

Node 24 or newer.

## License

MIT
