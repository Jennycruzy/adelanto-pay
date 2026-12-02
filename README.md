# ADELANTO

**Pay anyone in naira from your MiniPay dollars. Your agent pays the loan back on its own from the next dollars you receive, inside limits you set and can cancel.**

Rent is due today. Payday is Friday. Your savings are in dollars.
ADELANTO pays the naira bill now in cNGN, holds a little of your USDT as security, and closes the loan from your next deposit, so your savings stay in dollars.

Built on Celo mainnet:

- **MiniPay** Mini App for borrowers and the people they pay
- **Textile FX** for every USD₮ ↔ cNGN conversion
- **Altana** smart agentic wallet: the lending pool is the lender's own wallet, and the agent acts only through a session key with a spend cap, a contract allowlist and an expiry, revocable in one transaction
- **Self** so a person's limit follows the person, not the wallet
- **x402** for agents that pay per request

## Attribution

Every transaction carries the ERC-8021 code `celo_3708d0f73f0f`, derived from this repository's name (`shared/tag.ts`).

## Develop

```bash
npm install
npm test
```

Node 24 or newer.

## License

MIT
