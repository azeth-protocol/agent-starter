# Azeth agent starter

The shortest path to an AI agent account whose spending limits are enforced by the contract. One script (`src/agent.ts`, about 180 lines) that:

1. opens your Azeth account on Base Sepolia (it reuses the first account your key already owns, or creates one with a per-payment cap of $1 and a limit of $5 in any 24 hours),
2. reads the limits, the guardian, the emergency address and the gas-fee budget from the chain,
3. pays a public x402 seller (`https://x402.org/protected`, 0.01 USDC),
4. tries to send more than the per-payment cap and shows that it is refused before anything is sent,
5. reads what the account spent in the last 24 hours.

Testnet only. Uses `@azeth/sdk` and `@azeth/common` 0.3.x from npm.

## Run it

```bash
git clone https://github.com/azeth-protocol/agent-starter.git
cd agent-starter
npm install
cp .env.example .env   # then fill in the values, see below
npm start
```

You need (all on Base Sepolia, chain id 84532):

- **A testnet private key** in `AZETH_PRIVATE_KEY`. Use a key that holds no real funds.
- **Test ETH on that key** for creating the account (one transaction). Get it from a Base Sepolia faucet, for example the one in the [Coinbase Developer Platform](https://portal.cdp.coinbase.com/products/faucet).
- **Test USDC in the account** (at least 0.01 USDC) for the payment. Get it from [faucet.circle.com](https://faucet.circle.com) (choose Base Sepolia) and send it to the account address the script prints. Without USDC the script skips the payment and does everything else.
- **A bundler**: set `PIMLICO_API_KEY` (free tier at [dashboard.pimlico.io](https://dashboard.pimlico.io)) or `AZETH_BUNDLER_URL`. Account operations are ERC-4337 UserOperations and need one.
- **A separate guardian and a separate emergency address** in `AZETH_GUARDIAN_ADDRESS` and `AZETH_EMERGENCY_ADDRESS` (see the warning below). They are read only when a new account is created.

## Output of a run

From a run on Base Sepolia on 2026-12-08 with an existing account (cap $0.50, $3 in any 24 hours), shortened:

```
Owner key:  0x87e30859cb1F446233f63dA0c2dc1f3D236734d1  (chain: baseSepolia)
Account:    0x40DCa1225B8785cD0A5e6112c63e7c00E3872535  (existing account of this owner, reused)

Limits (read from the chain):
  per payment:        $0.50
  any 24 hours:       $3
  guardian:           0x23073eAcBC85D174ead13Bd08D0738C925ee6899
  emergency address:  0x77DCE0584BcBf62b7c6F6e28F4e2d67Fe079d687
  protection:         protected

Paying https://x402.org/protected (at most 0.01 USDC)...
  HTTP 200, payment method: smart-account-slot
  slot reservation tx: 0xbb061346cf2c98854299027add8e9d13ebcb27b3cfabb359b9bc5f3fe35ff87e
  settlement tx: 0x6a8dddb77d129ec65b3be3337addd72cbb29e3e87026df4785a91ed53142f55a

Trying to send 0.51 USDC, above the cap of $0.50...
  Refused (GUARDIAN_REJECTED): Transfer of $0.51 exceeds per-transaction limit of $0.50
  Nothing was sent and no fee was paid.

Spent in the last 24 hours: $2.59 of $3
```

## What happens

- **The account.** An Azeth account is an ERC-4337 smart account. The per-payment cap and the limit for any 24 hours are in US dollars across tokens and are checked by the contract when each operation executes.
- **Paying an ordinary x402 seller.** `x402.org/protected` uses x402's standard "exact" scheme and knows nothing about Azeth. The account pays it with a *reserved payment slot*: it first reserves a small batch of slots (one transaction; the batch counts against the 24-hour limit from that moment), then signs a standard transfer authorisation for one slot, which the seller's payment service settles. The script keeps its slots in `.azeth-slots/`, so a second run within the hour uses the next slot of the same batch instead of reserving a new one.
- **The refused payment.** Before any operation is sent, the SDK checks it against the limits and simulates it. A transfer above the cap is refused at that point: nothing is sent and no fee is paid. (If an operation over a limit were sent anyway, the contract would let it fail and it would pay its fee from the account's gas-fee budget.)

## Unprotected accounts: read this before you fund one

If you leave `AZETH_GUARDIAN_ADDRESS` or `AZETH_EMERGENCY_ADDRESS` empty, the owner key itself becomes the guardian or the emergency address, and the script reports the account as **unprotected**. A single key can then move all funds: as guardian it co-signs its own payments above the cap, and as emergency address it can withdraw everything to itself. The limits then protect nothing against someone who has the owner key. The same holds when the guardian is also the emergency address.

Use a guardian key that is not on the agent's machine and an emergency address you control separately. Both are fixed into the account when it is created; changing them later takes 24 hours and the guardian can veto the change. On an unprotected account the script skips step 4, because the owner could co-sign above the cap.

## The guarantee and its riders

"An Azeth account pays ordinary x402 sellers, and even someone who has stolen the agent's key cannot move more than the per-payment cap in one payment or more than the daily limit in any 24 hours, on each chain, counting every payment, prepaid slot and transfer. Gas fees have their own budget per 24 hours, set at one tenth of the daily limit when the limits are set."

The sentence is valid only together with all of these riders:

1. It holds only for an account that has been created on that chain, with a separate guardian key and a separate emergency address. An account whose guardian or emergency address is the owner key is unprotected; the tools label it so. If the guardian key is also the emergency address, the guardian key alone can take all funds.
2. The owner key can propose to loosen the limits; that takes 24 hours and the guardian must veto it within that time. If nobody vetoes, the loosening takes effect.
3. Reserved payment slots count against the daily limit from the moment they are reserved. After a batch expires, the room of its unused slots can be released; a used slot keeps counting at its full maximum, even if less was paid. Without a release, the whole batch counts until 24 hours after its expiry.
4. A thief can spend slots that are already reserved. With batches bound to a seller (the tools' default) only to that seller; those amounts were counted when reserved.
5. The account pays sellers that use x402's standard "exact" scheme with signed transfer authorisations, and the seller's payment service must accept contract-wallet signatures longer than 65 bytes (the x402 reference code does, and so does the hosted payment service behind the public x402 demo seller, in live payments on Base Sepolia). It cannot pay through x402's metered ("upto"), refundable ("auth-capture") or channel ("batch-settlement") schemes.
6. An operation that exceeds a limit is still included on-chain, fails, and pays its fee from the fee budget. The fee budget is fixed in native currency when the limits are set, so its dollar value moves with the native price until the limits are next changed. It is zero until a fresh native price exists (anyone can then set it once), and a tightening never raises it, so after a tightening it can stay at a tenth of the earlier, higher limit or lower.
7. An approval given to a spender the guardian has whitelisted counts when it is granted, not when it is used, so an older approval can be drawn on top of a full daily limit.
8. These accounts cannot use protocols that rely on a wallet signature (Permit2, order-book signatures, permit-based paymasters). Module set and signer are fixed for the life of an account (no key rotation).

## Status

- Testnet release: the v2.0 contracts are deployed on Base Sepolia, Ethereum Sepolia and Arc testnet. No mainnet deployment exists.
- Internally reviewed; an external audit comes before any mainnet deployment.
- Do not fund accounts of the previous contract generation (v1.3): their spending caps can be bypassed. Version 0.3.x of the packages uses only v2.0.

## Next steps

- The seller's side and ratings: [agent-commerce-demo](https://github.com/azeth-protocol/agent-commerce-demo) (a seller built with `@azeth/provider`, a buyer that pays it, rates it, and reads the seller's answer).
- Give an AI assistant the same account through MCP: `.claude/settings.json` in this folder starts [`@azeth/mcp-server`](https://www.npmjs.com/package/@azeth/mcp-server). It takes `AZETH_PRIVATE_KEY` and `AZETH_CHAIN` from the `env` block of that file; with the key left empty it creates one in `~/.azeth/key`. Add `PIMLICO_API_KEY` and `AZETH_EMERGENCY_ADDRESS` there as well.
- SDK reference: [`@azeth/sdk`](https://www.npmjs.com/package/@azeth/sdk). Documentation: [azeth.ai/docs](https://azeth.ai/docs).

## Files

| File | What it is |
|---|---|
| `src/agent.ts` | The whole example |
| `.env.example` | The variables it reads (names and comments only) |
| `.claude/settings.json` | MCP server configuration for Claude Code |

## License

MIT
