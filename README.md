# ADELANTO

**Pay anyone in naira now and pay back from your next dollars, yourself in MiniPay or through your AI agent. Credit follows the verified person, and the lending agent works only inside an Altana key the lender can revoke.**

Rent is due today. Payday is Friday. Your savings are in dollars.
ADELANTO pays the naira bill now in cNGN, holds a little of your USDT as security, and closes the loan from your next deposit, so your savings stay in dollars.
If no dollars arrive by the due date, there are three more days; after that the agent closes the loan from the security, taking only what is owed at today's rate and sending the rest back in the same transaction ([`agent/src/settle.ts`](agent/src/settle.ts), [`LoanBook.settle`](contracts/src/LoanBook.sol#L305)).

App: **https://pay.adelanto.space** (opens inside MiniPay, or in any Celo wallet such as MetaMask)

Built on Celo mainnet:

- **MiniPay** Mini App for borrowers and the people they pay
- **Textile FX** for every USD₮ ↔ cNGN conversion
- **Altana** smart agentic wallet: the lending pool is the lender's own wallet, and the agent acts only through a session key with a spend cap, a contract allowlist and an expiry, revocable in one transaction
- **Self Agent ID** so a person's limit follows the person, not the wallet: all of one human's AI agents and wallets share one credit line
- **x402**, settled by Celo's facilitator: AI agents borrow naira and repay over HTTP

**For AI agents:** an agent that pays someone in naira for its human gets the naira now and pays back in USD₮ later, over x402. Only agents with a Self Agent ID can borrow, and the security they leave falls as their human repays on time. See [For AI agents](#for-ai-agents-x402--self-agent-id).

**What Self Agent ID makes possible here, each shown live on Celo mainnet:**

1. **One person counts once.** All of a human's agents share one credit line and record, keyed by Self's per-person nullifier; agent #261 inherited the `good` record its sibling #258 built ([0x58c89b2f…](https://celo.blockscout.com/tx/0x58c89b2f1429610b6ef06f025fdf58580d6b2a6684db6f6e87036ed4fe89c8ed)). Over the shared line: `429 over_person_line`.
2. **Credit follows the person.** Security starts at 50% and falls 10 points per loan repaid on time; one late loan freezes every agent of that person (`403`).
3. **No Self, no loan.** An agent without a verified Self Agent ID, a fresh proof and 18+ gets `401`; a failed sanctions screen gets `403`, before anything is paid ([`web/self.ts:49`](web/self.ts#L49)).
4. **The human controls their agents.** On 4 Dec the person capped #258 at ₦500; at 22:04 UTC it asked for ₦1,000 and got `429 over_agent_cap`. On 6 Dec they tapped Stop all at 12:55 UTC; at 13:12 UTC #258 got `403 person_stopped_agents`.
5. **A real errand.** On 5 Dec agent #261 paid a painter, Melinda, ₦2,000 in her MiniPay 36 s after paying its security over x402 ([0xcd97b115…](https://celo.blockscout.com/tx/0xcd97b1154e28ec38cd5100aab540d95dc502f8beb9f5ee0534342bca3196ccf2)), and repaid the next day.

## Who needs Self

| Who | Self Agent ID | What changes |
|---|---|---|
| **A person in the app** (MiniPay or MetaMask) | **Optional.** Anyone can borrow without it | Without Self: 125% security, ₦2,000 open at once. After one passport scan in the Self app and one free signature in their wallet ("Verify with Self" in the app): 50% security and ₦5,000, then 10 points less security and ₦5,000 more line for each loan repaid on time, up to ₦50,000 |
| **An AI agent over x402** | **Required.** An agent without a verified Self Agent ID is refused with `401` before anything is paid | Its human's record sets its security and line; all agents and linked wallets of one human share that one line, and one late loan freezes them all |

People are never turned away for skipping Self: they simply leave more security, so the lender is covered either way. Agents are, because an agent with no real person behind it could borrow and disappear; Self is how the lending agent knows whose record an agent's loan belongs to. Linking is privacy-preserving: ADELANTO stores only a one-way hash of Self's per-person nullifier, never a name, document or date of birth.

## The limits are live and enforced

Every limit on the agents is checked on every call, on Celo mainnet. Two layers hold them: the lender's Altana wallet refuses its own agent, and ADELANTO's server refuses other people's AI agents before they can pay.

**The lending agent: held by the wallet itself.** The agent's session key may pay out at most ₦10,000 cNGN and 8 USD₮ a day. The Altana wallet counts what the key has spent and refuses any call over the cap, whatever the agent's code tries. Read it yourself: `spendInfos(keyHash)` on the pool wallet [`0xc697…9518`](https://celo.blockscout.com/address/0xc6972969D87914DB0a2B5533b9f948dC5a139518) returns the limit and today's spend; the [agent page](https://pay.adelanto.space/agent) shows it live, refreshed every minute ([`web/facts.ts`](web/facts.ts)).

| Limit | Enforced on mainnet |
|---|---|
| ₦10,000 cNGN a day | 3 Dec, 12:51 and 20:20 UTC: the agent tried to sell ₦9,000 back to dollars after the day's cap was used; the wallet answered `spend_limit_exceeded` both times. The agent kept the naira and sold it at 00:02 UTC the next day, when the new day's cap opened ([`agent/src/main.ts:157`](agent/src/main.ts#L157)) |
| Contract allowlist | A plain cNGN transfer from the key, off the list, is refused with `call_not_permitted` before anything is sent ([`agent/src/keycheck.ts`](agent/src/keycheck.ts)) |
| Revoke | A second key was granted on the same wallet ([0x1363bfc3…](https://celo.blockscout.com/tx/0x1363bfc37898b45b15fb1534b58ef9e14b30a31463d0afb0d66c30c18ab42a05)), revoked ([0x515f6f37…](https://celo.blockscout.com/tx/0x515f6f3776306aa2bb5bc5dbb610f05f5039a018cd4a75206ef3d99ab750a5d4)), and its next call was refused. The agent's live key is revoked the same way with `node agent/src/lender.ts revoke --go`; see [Altana](#altana-the-lending-pools-key) |
| Expiry | The key stops working on 18 Dec 2026 without anyone acting ([`agent/src/grant.ts`](agent/src/grant.ts)) |

**Other people's AI agents: held by the server, before payment.** Each refusal below comes back before the agent pays anything, and every one is logged on the [agent page](https://pay.adelanto.space/agent).

| Limit | Answer | Code |
|---|---|---|
| No verified Self Agent ID | `401`, live: refused on mainnet on 4 Dec, try it with the `curl` in [For AI agents](#for-ai-agents-x402--self-agent-id) | [`web/self.ts:49`](web/self.ts#L49) |
| The person's credit line, shared by all their agents and wallets | `429` | [`web/agents.ts:168`](web/agents.ts#L168) |
| The limit the human set for this one agent in "My AI agents" | `429`, live: on 4 Dec at 21:54 UTC the human set Self agent #258 to ₦500, signed in MiniPay; at 22:04 UTC #258 asked for ₦1,000 through `pay_naira` and was refused (`over_agent_cap`) before paying anything; its USD₮ balance did not move. Listed under Refused on the [agent page](https://pay.adelanto.space/agent) | [`web/myAgents.ts:54`](web/myAgents.ts#L54), checked at [`web/agents.ts:166`](web/agents.ts#L166) |
| Agent blocked by its human | `403` | [`web/myAgents.ts:53`](web/myAgents.ts#L53) |
| **Stop all my agents**: the human stopped every agent at once | `403 person_stopped_agents` for every agent of that person, including agents registered with Self after the stop; repaying stays open | [`web/myAgents.ts:162`](web/myAgents.ts#L162), checked at [`web/agents.ts:166`](web/agents.ts#L166) |
| A late loan anywhere on the person's record | `403` on every agent | [`web/agents.ts:165`](web/agents.ts#L165) |

## The person who gets paid

Every payment arrives in naira (cNGN), because the person is owed naira. MiniPay shows dollar coins only, so the naira is safe in the recipient's wallet but not in MiniPay's balance. ADELANTO closes that gap without changing what is paid:

- **A "You've been paid" link.** When a payment lands, the payer gets a link to send the recipient (WhatsApp, SMS): `pay.adelanto.space/paid/<loan>`. It opens in MiniPay or any browser and shows the amount, the wallet paid, the time and the transaction on Celo. Example: [pay.adelanto.space/paid/102](https://pay.adelanto.space/paid/102). AI agents get the same link back from `pay_naira` and `/x402/advance` (`loan.recipientLink`), so an assistant can pass it on.
- **Keep it, or turn it into dollars.** Connected in MiniPay, the recipient sees their naira and can turn it into USD₮ with one tap: a firm Textile FX quote to their own wallet, an approval and the swap, both carrying our attribution tag. The dollars then show in their MiniPay balance. Their wallet signs and sends; ADELANTO never holds their money. On 6 Dec Melinda, the painter paid in loan #102, did it from her own MiniPay: ₦2,000 became $1.37 USD₮ (approval [0x1400bb44…](https://celo.blockscout.com/tx/0x1400bb4458abd4d2fc1e538524ceb0107939c7fa847be88dc2a0610d0d8d9112), swap [0x4ead9d40…](https://celo.blockscout.com/tx/0x4ead9d4070cd2fb9e039907a4ebbb05e9c20ed83a86fd63c96421cf8bcc47b9f), both tagged). A second tap gets the same firm quote back while it is still good, because Textile FX holds the wallet's naira for each quote.

Code: [`web/toDollars.ts:20`](web/toDollars.ts#L20) (the page), [`web/toDollars.ts:47`](web/toDollars.ts#L47) (the tagged Textile FX quote for the recipient's wallet). Tests: [`web/toDollars.test.ts`](web/toDollars.test.ts).

## Onchain identity

| | |
|---|---|
| Agent (ERC-8004, Celo) | [#10212](https://8004scan.io/agents/celo/10212) in registry `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432`, [registration tx](https://celo.blockscout.com/tx/0xcbeac200ac2402d1fb7c10efbc831e76732dd1d8b6f6e0e06d1317470d3f53c0); identity card (app, x402, llms.txt, agent page, source) set by the lender's wallet in [0x81632299…](https://celo.blockscout.com/tx/0x816322990e17e0a97ed56a832d7119a347e2e0ef1707c879f7b7414079211a37) |
| LoanBook contract | [`0xFEF5FE25CeD9274A00b4F896B1aF344FfE8A14B5`](https://celo.blockscout.com/address/0xFEF5FE25CeD9274A00b4F896B1aF344FfE8A14B5) (Sourcify exact match), loans from #101 |
| Earlier LoanBook | [`0xBA4A810B355186720Df9e26b284849050B50dEc2`](https://celo.blockscout.com/address/0xBA4A810B355186720Df9e26b284849050B50dEc2) (source verified), loans #1–#100 |
| x402 PayTo | the lending pool `0xc6972969D87914DB0a2B5533b9f948dC5a139518`, USD₮ on Celo (`eip155:42220`), facilitator `https://api.x402.celo.org` |
| Self Agent ID registry | [`0xaC3DF9ABf80d0F5c020C06B04Cced27763355944`](https://celo.blockscout.com/address/0xaC3DF9ABf80d0F5c020C06B04Cced27763355944) |
| Agent wallet (Altana, lending pool) | [`0xc6972969D87914DB0a2B5533b9f948dC5a139518`](https://celo.blockscout.com/address/0xc6972969D87914DB0a2B5533b9f948dC5a139518) |

## How it runs

| Part | Where |
|---|---|
| `contracts/src/LoanBook.sol` | Loans, security and repayment rules, on Celo |
| `agent/src/main.ts` | The agent: reads each request, checks it (`agent/src/decide.ts`), pays or refuses through its Altana session key |
| `agent/src/rate.ts` | Naira rate from Textile FX, with the Uniswap pool beside it |
| `web/server.ts` | The MiniPay app, its API and the [proof page](https://pay.adelanto.space/proof) |
| `web/client/app.ts` | The app in the browser: two tagged transactions per loan, signed in MiniPay |
| `web/agents.ts` | The x402 endpoints for AI agents: Self check, credit line, price, payment, refusals |
| `web/self.ts` | The Self Agent ID check on every agent request |
| `agent/src/credit.ts` | Credit by person: security level, limit and freeze, from the person's record |
| `agent/src/jobs.ts` | The agent opens loans agents paid for and records their x402 repayments, through its Altana key |
| `agent-client/adelanto.ts` | Drop-in client for any agent: signs with its Self Agent ID and pays over x402 |
| `agent-client/mcp.ts` | The same as tools for an AI assistant (MCP): pay naira, repay, check standing |
| `web/selfVerify.ts` | "Verify with Self" in the app: a wallet joins its person's record after it signs a link |
| `web/myAgents.ts` | "My AI agents" in the app: a person's Self agents, each with its own limit or blocked, and Stop all my agents |
| `web/toDollars.ts` | The recipient's side: the "You've been paid" page and their own Textile FX swap from naira to dollars |
| `ops/systemd/` | The two services on the server |

## For AI agents (x402 + Self Agent ID)

**What Self Agent ID makes possible, live in ADELANTO on Celo mainnet:**

| With Self, a service can… | In ADELANTO | Proof on mainnet |
|---|---|---|
| Count each real person once, however many agents they send | One credit line and one record per person, keyed by Self's per-person nullifier. A second agent of the same person gets no extra money; it shares the line | Agent #261 never borrowed, yet a paid standing check on it returned the record its sibling #258 built: `good`, 2 repaid on time ([0x58c89b2f…](https://celo.blockscout.com/tx/0x58c89b2f1429610b6ef06f025fdf58580d6b2a6684db6f6e87036ed4fe89c8ed)) |
| Let agents use it now and pay later, because a real person stands behind each one | Naira paid now, USD₮ repaid later, only to Self-verified agents; and any other seller can ask over x402 whether the person behind an agent pays on time | Loan #101 for agent #258: security paid ([0x21c646c5…](https://celo.blockscout.com/tx/0x21c646c574d8b4d06af50180eac7dee0b1d194507dd88696736ee1b0e98e9b95)), ₦500 paid to the recipient 33 s later ([0x92db1ae6…](https://celo.blockscout.com/tx/0x92db1ae6308a35b5162651eaa21fae5facafb843372c9bb2647bcd8a9f6e9d91)), repaid ([0xc89c5de0…](https://celo.blockscout.com/tx/0xc89c5de02790affcdc5211e474b8c7afb2b7d5aa5a246ccb1b1707e0f1a4fc47)), loan closed and security returned ([0x7beba133…](https://celo.blockscout.com/tx/0x7beba1335a39757ce6dceba5ad4b9bb3e25c79e67158d54bbd0f803ea2194bc5)) |
| Serve only adults, without ever seeing an ID | Every agent request is checked for a Self proof of age 18+ and a clear sanctions screen ([`web/self.ts:21`](web/self.ts#L21), [`web/self.ts:49`](web/self.ts#L49)); ADELANTO never sees a name, document or birth date | Agent #258's paid requests passed the check ([0x3ae8fe51…](https://celo.blockscout.com/tx/0x3ae8fe51863d0d4c913bbf99d06ba24888db9adfeff8a395fad480419e4ce4a2)); agents without it were refused with `401`, listed on the [agent page](https://pay.adelanto.space/agent) |
| Show a person every agent they own and let them stop any of them | "My AI agents" in MiniPay lists every agent the person registered with Self, with its balance and what it has open; the person gives each its own limit or blocks it, or taps **Stop all my agents** to stop every one at once, signed with their wallet | 4 Dec: the person set agent #258 to ₦500 (21:54 UTC); at 22:04 UTC #258 asked for ₦1,000 and was refused with `429 over_agent_cap` before paying anything, its USD₮ untouched. 6 Dec: the person tapped Stop all (12:55 UTC); #258 got `403 person_stopped_agents` (13:12 UTC); after Resume (13:21 UTC) it was served again |


`GET https://pay.adelanto.space/x402` describes the service, and [`/llms.txt`](https://pay.adelanto.space/llms.txt) explains it to any agent that reads the site. Every call is signed with the agent's Self Agent ID and paid in USD₮ over x402:

| Call | Price | What happens |
|---|---|---|
| `GET /x402/rate` | $0.001 | The naira rate the lending agent uses (Textile FX, Uniswap beside it). Open to any x402 payer, Self Agent ID or not |
| `POST /x402/advance` `{"recipient","naira","days"}` | the security | The lending agent opens a loan in the agent's name and pays the recipient cNGN, usually within a minute |
| `GET /x402/advance?job=ID` | free | Where the advance is |
| `POST /x402/repay` `{"loan"}` | what is owed at today's rate | The loan closes and the security goes back to the agent in the same transaction |
| `GET /x402/standing?agent=ID` | $0.001 | **For any other x402 seller:** is the human behind Self agent `ID` in good standing here? Answers `new`, `good` or `frozen`, loans repaid on time, late loans and whether one is open now, across all that person's agents and wallets. Never who they are. Open to any x402 payer: the seller asking needs no Self Agent ID, only the agent asked about |

How Self Agent ID decides:

| | Rule | Code |
|---|---|---|
| Served | To borrow or repay: only agents registered in Self Agent ID with a fresh human proof, 18+, clear of sanctions screening. No Self Agent ID or a failed proof gets `401`, a failed sanctions screen `403`, each with the reason | [`web/self.ts:49`](web/self.ts#L49), [`web/self.ts:51`](web/self.ts#L51) |
| Limited | All the agents and linked wallets of one human share one credit line, keyed by a one-way hash of Self's per-person nullifier: ₦5,000 at first, +₦5,000 per loan repaid on time, up to ₦50,000 earned, with at most ₦10,000 open at once (what the lending agent's key may pay out in a day); over it, `429`. Self agents #258 and #261 of one person get the same line and record | [`web/agents.ts:168`](web/agents.ts#L168), [`agent/src/credit.ts:50`](agent/src/credit.ts#L50) |
| Priced | Security starts at 50% of the debt and falls 10 points per loan repaid on time (people without Self leave 125%); the contract checks each loan at its own level | [`web/agents.ts:175`](web/agents.ts#L175), [`contracts/src/LoanBook.sol:235`](contracts/src/LoanBook.sol#L235) |
| Controlled by the human | In the app ("My AI agents"), the person sees every agent they registered with Self, what each has open, and gives each its own limit or blocks it, or stops all of them at once, signed with their wallet. A blocked or stopped agent gets `403`, one over its own limit `429`, on top of the shared line | [`web/myAgents.ts`](web/myAgents.ts), [`web/agents.ts:166`](web/agents.ts#L166) |
| Frozen | One loan past its due date and grace period freezes the person on every agent and wallet: `403` | [`web/agents.ts:165`](web/agents.ts#L165) |

Three choices in the Self check, and why:

- **Proof freshness: an expired proof is refused.** `SelfAgentVerifier.verify()` reads `isProofFresh` from the registry for every request and fails an expired human proof ("Agent's human proof has expired"), so the agent gets `401` with that reason. The SDK also checks the signature, a 5-minute timestamp window, replay, registration and age 18+. We pass `proofExpiresAt` through but do not need to compare it again.
- **Sanctions: read ourselves, not `.requireOFAC()`.** We take the credentials (`includeCredentials()`) and require both name-based OFAC checks clear ([`ofacClear`](web/self.ts#L29)). A failed screen then gets its own answer, `403 screening`, instead of the same `401` as a missing ID, so an agent and its human know exactly why. The document-number check is not required because Self does not run it for every document type.
- **`sybilLimit(0)` is deliberate: we do not cap agents per person; their agents share one line.** A person may run an agent in their assistant, one in their shop, one in a script. Refusing the second agent (the SDK default of 1) would only push them to a single key. Instead every agent of one human gets the same credit line and record, keyed by the per-person nullifier, so a second agent gets no extra money and a late loan on one freezes them all. That is the sybil rule, enforced where money is: [`web/agents.ts:168`](web/agents.ts#L168).

Tests for every branch, with the real SDK signing and a stand-in registry: valid signed request served and keyed to the person, under-18 and expired proof `401`, failed sanctions `403`, no human proof `401` ([`web/self.test.ts`](web/self.test.ts)); a second agent of the same person over the shared line `429 over_person_line`, and Stop all `403` ([`web/agents.test.ts`](web/agents.test.ts)).

### Stop all my agents

One tap in "My AI agents" stops **every** AI agent a person owns, with one free signature in their wallet:

> ADELANTO: stop all my AI agents.
> None of my Self agents, now or any I register later, may borrow until I resume them. Repaying stays open.

- **It covers agents the person has not made yet.** The stop is kept on the person (Self's per-person nullifier), not on a list of agents, so an agent registered with Self after the stop is refused too.
- **It never traps a debt.** Only borrowing stops; every agent can still repay over `/x402/repay`, so its security comes back.
- **Every agent gets the same answer**, before it can pay anything: `403 person_stopped_agents`, "The person behind Self agent #N has stopped all their AI agents from borrowing. Repaying is still open."
- **Only the person can undo it**: "Resume my agents" needs a fresh signature from one of their linked wallets; a stop signature cannot be replayed as a resume.

**On mainnet, 6 Dec 2026:** the person tapped **Stop all my agents** in MiniPay and signed (12:55 UTC). At 13:12 UTC agent #258 asked for ₦500 and got `403 person_stopped_agents` before paying anything. The person tapped **Resume my agents** and signed (13:21 UTC); the same request from #258 was quoted again at once (30% security, the person's ₦10,000 line). The stop, the refusal and the resume are listed on the [agent page](https://pay.adelanto.space/agent).

Code: [`web/myAgents.ts:105`](web/myAgents.ts#L105) (signed stop and resume), [`web/myAgents.ts:162`](web/myAgents.ts#L162) (kept per person), checked at [`web/agents.ts:166`](web/agents.ts#L166). Tests: [`web/myAgents.test.ts:51`](web/myAgents.test.ts#L51).

### A real errand by an AI assistant

On 5 Dec 2026 the team member's AI assistant, signing as Self agent #261 through the MCP tool `pay_naira`, paid their painter Melinda ₦2,000 in her MiniPay, owed for her work. The assistant paid $0.43 of security over x402 ([0x562a4a27…](https://celo.blockscout.com/tx/0x562a4a27cb85152d7204b74b3f0dd8c75d26dbb2f7a30605e9afefd0c78d284c)); the lending agent opened loan #102 ([0xfc127ba3…](https://celo.blockscout.com/tx/0xfc127ba33dc05a463d87a76f6c29b1a7a8c422f09e0f319746f80fa74dd9ec8d)), bought the naira on Textile FX ([0x08736b0c…](https://celo.blockscout.com/tx/0x08736b0c7b94da83ea67058b0be0ea950d90b41e2a3307ced9f977b2411f0fb0)) and paid her ₦2,000 cNGN ([0xcd97b115…](https://celo.blockscout.com/tx/0xcd97b1154e28ec38cd5100aab540d95dc502f8beb9f5ee0534342bca3196ccf2)), 36 s after the security. On 6 Dec the assistant paid it back with `repay_loan`: $1.39 USD₮ over x402 for the ₦2,030 owed ([0xfb2fd8d4…](https://celo.blockscout.com/tx/0xfb2fd8d40fb3a7eeb291104c09e0f5d71c2145fd5a78a2d8397ed7f075d670f2)), and 6 s later the loan closed and its $0.43 security came back ([0xd971cab6…](https://celo.blockscout.com/tx/0xd971cab6bfda1d28601ea8add3f5d74047aeca880d491bf4aa7e638f8a2fba7a)). The next morning Melinda turned the ₦2,000 into $1.37 USD₮ from her own MiniPay with one tap ([0x4ead9d40…](https://celo.blockscout.com/tx/0x4ead9d4070cd2fb9e039907a4ebbb05e9c20ed83a86fd63c96421cf8bcc47b9f)), so the payment shows in her MiniPay balance.

**Try it in 10 seconds, no wallet needed:** an agent without a Self Agent ID is turned away before it can pay anything.

```bash
curl -s https://pay.adelanto.space/x402 | head -c 400; echo          # what the service offers, free
curl -si -X POST https://pay.adelanto.space/x402/advance -d '{}' | head -1   # HTTP/1.1 401: no Self Agent ID
```

**Reproduce a signed call with your own Self agent (nothing is paid):**

```bash
git clone https://github.com/Jennycruzy/adelanto-pay && cd adelanto-pay && npm ci
SELF_AGENT_KEY=0x… node scripts/try-self.ts
# unsigned: 401 self_agent_required
# signed:   402 Self check passed; quote: …   <- your agent passed Self and was quoted its security
```

`try-self.ts` sends the same advance twice: unsigned, then signed with your Self agent key, and stops at the `402` quote, so nothing is paid. A refusal prints Self's reason instead (`401` not registered or proof expired, `403` sanctions, `429` the person's line is full).

- **On mainnet (the live service):** register an agent with a real passport or ID in the Self app, then export its key ([Self quickstart](https://docs.self.xyz/docs/agent-id/quickstart/)):
  ```bash
  npx self-agent register init --mode wallet-free --network mainnet --out .self/session.json
  npx self-agent register open --session .self/session.json      # scan the QR code with the Self app
  npx self-agent register wait --session .self/session.json
  npx self-agent register export --session .self/session.json --unsafe --out-key .self/agent.key
  SELF_AGENT_KEY=$(cat .self/agent.key) node scripts/try-self.ts
  ```
- **No passport? Use Celo Sepolia with a mock passport** (Self app → Settings → Manage ID documents → Generate Mock Document) against your own copy: register with `--network testnet` instead, start the server with `SELF_NETWORK=testnet PORT=8805 PUBLIC_URL=http://127.0.0.1:8805 DB_PATH=/tmp/adelanto.sqlite node web/server.ts` (the Self check then reads the Celo Sepolia registry, [`web/self.ts:11`](web/self.ts#L11)), and run `SELF_NETWORK=testnet ADELANTO_URL=http://127.0.0.1:8805 SELF_AGENT_KEY=$(cat .self/agent.key) node scripts/try-self.ts`.

**The standing check makes a person's Self record portable credit.** A seller that lets agents buy now and pay later can ask, for $0.001, whether the human behind an agent has paid ADELANTO back on time. It learns late or not, never a name. On mainnet, agent #258 asked about agent #261 of the same person, which had never borrowed: `good`, 2 repaid on time, 0 late ([0x58c89b2f…](https://celo.blockscout.com/tx/0x58c89b2f1429610b6ef06f025fdf58580d6b2a6684db6f6e87036ed4fe89c8ed)).

Use it from any agent (Node 24):

```ts
import { adelanto } from "./agent-client/adelanto.ts";
const a = adelanto({ privateKey: process.env.SELF_AGENT_KEY!, maxUsdt: 1 }); // a key registered in Self Agent ID, holding a little USD₮ on Celo
const job = await a.advance({ recipient: "0x…", naira: 500, days: 7 });     // pays the security over x402
const done = await a.waitPaid(job.body.job);                                 // the recipient has the naira
await a.repay(done.loan.id);                                                 // pays what is owed; security comes back
```

**In an AI assistant** (Claude, or any MCP client), as tools `naira_rate`, `naira_quote`, `pay_naira`, `loan_status`, `repay_loan` and `check_standing`:

```bash
claude mcp add adelanto -e SELF_AGENT_KEY=0x… -e ADELANTO_MAX_USDT=2 -- node agent-client/mcp.ts
```

Then ask: *"Pay ₦1,500 to 0x… for the data bundle, due in 7 days."* No payment above `ADELANTO_MAX_USDT` is ever signed ([`agent-client/mcp.ts`](agent-client/mcp.ts)).

First run on mainnet, 4 Dec 2026, by Self agent [#258](https://celo.blockscout.com/token/0xaC3DF9ABf80d0F5c020C06B04Cced27763355944/instance/258) (the team's own test): an agent without a Self ID refused (`401`); rate read paid [0x3ae8fe51…](https://celo.blockscout.com/tx/0x3ae8fe51863d0d4c913bbf99d06ba24888db9adfeff8a395fad480419e4ce4a2); security $0.144 (40%) paid [0x21c646c5…](https://celo.blockscout.com/tx/0x21c646c574d8b4d06af50180eac7dee0b1d194507dd88696736ee1b0e98e9b95); loan #101 opened [0xe09c00bd…](https://celo.blockscout.com/tx/0xe09c00bd7646e5d617e6aba50dd87f808e1f5fb6bba730c0e20c6188e2f0bb93), naira bought on Textile FX [0xc770c1d9…](https://celo.blockscout.com/tx/0xc770c1d956005fb5e8428cf68dbbcffd3fbe00e42a3d5092f422781ec91d2ccb), ₦500 paid [0x92db1ae6…](https://celo.blockscout.com/tx/0x92db1ae6308a35b5162651eaa21fae5facafb843372c9bb2647bcd8a9f6e9d91) 33 s after the payment; repaid $0.350 over x402 [0xc89c5de0…](https://celo.blockscout.com/tx/0xc89c5de02790affcdc5211e474b8c7afb2b7d5aa5a246ccb1b1707e0f1a4fc47), loan closed and security returned [0x7beba133…](https://celo.blockscout.com/tx/0x7beba1335a39757ce6dceba5ad4b9bb3e25c79e67158d54bbd0f803ea2194bc5). The person's next quote: 30% security, ₦15,000 line. Every payment and refusal is listed live on [the agent page](https://pay.adelanto.space/agent).

## Altana: the lending pool's key

The pool is the lender's own Altana wallet [`0xc697…9518`](https://celo.blockscout.com/address/0xc6972969D87914DB0a2B5533b9f948dC5a139518). The agent never holds its admin key; it signs with session key **`0xE8cB20215Ce47196B7f1A4AF2E86b9B231e9e2Bd`** (key hash `0xb5302415…c15c`), granted in [0x5aeb51f5…](https://celo.blockscout.com/tx/0x5aeb51f5c13b02558458aa2d932dfc45be826a3836359f9d17257ef29db4cc21) and re-granted for the current LoanBook in [0xcf298355…](https://celo.blockscout.com/tx/0xcf2983559d456e9a31f0e96f58d9d81feade119ed22c2fcd14f8ca75d3336fb8). Every pool transaction the agent sends goes through `altana.execute({ session })` with that key; the agent has no plain-wallet path. The key ([`agent/src/grant.ts:15`](agent/src/grant.ts#L15)) may call only the LoanBook, Textile FX and Uniswap, spends at most 8 USD₮ and ₦10,000 a day ([`agent/src/grant.ts:27`](agent/src/grant.ts#L27)), and expires on 18 Dec 2026 14:36 UTC. The wallet refuses anything else before it is sent.

**Check it yourself, read-only, no keys:**

```bash
node scripts/altana-check.ts
# key 0x360f…d843  signer 0xc697…9518  ADMIN (the lender)        expiry none
# key 0xb530…c15c  signer 0xe8cb…e2bd  session key (the agent)   expiry 2026-12-18T14:36:42.000Z
# agent key …: today's use, counted by the wallet
#   USDT: spent 0.004479 of 8 a day
#   cNGN: spent 0 of 10000 a day
# Altana Keystore 0x83b3…d27c (public registry, anyone can read):
#   0xc0b2…1b0d  isValidKey true
#   0xe981…88ae  isValidKey true  <- the agent's session key
# revoked test key 0x2f65…bddc: gone from the wallet (getKey reverts)
```

It reads the wallet's own `getKeys`, `spendInfos` and `getKey` on Celo mainnet ([`scripts/altana-check.ts`](scripts/altana-check.ts)): the wallet holds only the lender's admin key and the agent's key, the agent's key is not an admin, and the wallet itself counts what the key spends. It also asks Altana's public Keystore, the check any other agent or app can run without trusting us: `isValidKey(pool, 0xe981…88ae)` is `true`, so the agent's key (keccak256 of its public key) is registered, not revoked and not expired. After a revoke it turns `false`: the test key revoked on 2 Dec (signer `0x7158…5527`, Keystore id `0xb882…cd77`) reads `isValidKey false` today.

A loan or swap counts as done only when the wallet's relay reports the call `CONFIRMED` ([`agent/src/main.ts:74`](agent/src/main.ts#L74)); any other status or error, such as `spend_limit_exceeded` or `call_not_permitted`, is not counted and is logged with its code on the [agent page](https://pay.adelanto.space/agent).

**What the wallet refused, with the answers it gave:**

- **Over the daily cap:** on 3 Dec at 12:51:59 and 20:20:01 UTC the agent tried to sell ₦9,000 cNGN, more than was left of that day's ₦10,000 cNGN cap; both times the wallet answered `spend_limit_exceeded`. At 00:02:13 UTC, when the new day opened, the same sale went through on Textile FX ([0x8b4fedad…](https://celo.blockscout.com/tx/0x8b4fedad88ce0fcdc315f7c4bacd88ec6d538b899905f75e9d38a87dd5fcacc3)). The agent's own log rows: [`proofs/altana-cap-refusals.json`](proofs/altana-cap-refusals.json); handled at [`agent/src/main.ts:157`](agent/src/main.ts#L157).
- **Off the allowlist and over the cap, then revoked:** on 2 Dec a second session key was granted on the same wallet ([0x1363bfc3…](https://celo.blockscout.com/tx/0x1363bfc37898b45b15fb1534b58ef9e14b30a31463d0afb0d66c30c18ab42a05)): an allowed call went through ([0x66a6b393…](https://celo.blockscout.com/tx/0x66a6b393f4b233628d07d4c56c3bc8c9296e14604f2d46bcb0aded9e29d8e0ba)), a call to another contract got `call_not_permitted`, a call over its cap got `spend_limit_exceeded`, the lender revoked it ([0x515f6f37…](https://celo.blockscout.com/tx/0x515f6f3776306aa2bb5bc5dbb610f05f5039a018cd4a75206ef3d99ab750a5d4)) and its next call was refused because the wallet no longer knows the key. Full answers: [`proofs/altana-key-test.json`](proofs/altana-key-test.json).

**Revoke.** The revoke shown on mainnet was of that second test key, not of the agent's live key, so the agent keeps serving borrowers while the entry is judged. The live key is revoked the same way, in one transaction by the lender's admin key: `node agent/src/lender.ts revoke --go` (`revoke` alone prints the cost first; [`agent/src/lender.ts`](agent/src/lender.ts)). After it, `scripts/altana-check.ts` shows the agent's key gone.

**Scope, exactly:**

- **Uniswap** `exactInputSingle` is on the allowlist as the fallback venue for when Textile FX has no quote; the agent has not called it, and every conversion so far went through Textile FX.
- **USD₮ and cNGN `approve`** is allowed on-chain to any spender, within the daily caps. The agent approves only the Textile FX reactor, for exactly the amount of that one swap, in the same transaction as the swap; any other spender or amount is refused in code before signing ([`agent/src/convert.ts:52`](agent/src/convert.ts#L52), and for naira sold back, [`agent/src/treasury.ts`](agent/src/treasury.ts)). The wallet also resets any approval the key makes when that transaction ends, so none is left standing.

**Set up your own** (the lender's admin key in `LENDER_ADMIN_KEY`, see `.env.example`; the wallet needs a little CELO or USD₮ for relay fees):

```bash
export AGENT_KEY_FILE=./agent.key AGENT_SESSION_FILE=./agent-session.json
node agent/src/lender.ts grant          # cost of granting the agent's session key
node agent/src/lender.ts grant --go     # grant: new key written to AGENT_KEY_FILE, session to AGENT_SESSION_FILE
node agent/src/lender.ts approve-cngn 50000   # let the LoanBook pay recipients from the pool's cNGN
node agent/src/keycheck.ts              # one allowed call, one refused (call_not_permitted)
node agent/src/lender.ts revoke --go    # take the key away; the agent's next call is refused
```

## Attribution

Every transaction the app and the agent send carries the ERC-8021 code `celo_522446ba46fb`, the code Loops House assigned to this entry (`shared/tag.ts`). x402 payments are submitted by Celo's facilitator and are counted by their PayTo, the lending pool.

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
