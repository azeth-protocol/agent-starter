/**
 * Azeth agent starter: an AI agent account whose spending limits are enforced by the contract.
 *
 *   1. Open the owner's Azeth account (reuse the first existing one, or create one with limits)
 *   2. Read the limits and the protection status from the chain
 *   3. Pay a public x402 seller (https://x402.org/protected, 0.01 USDC on Base Sepolia)
 *   4. Try a payment above the per-payment cap: it is refused before anything is sent
 *   5. Read what the account spent in the last 24 hours
 *
 * Testnet only. Run: npm start
 */

import 'dotenv/config';
import { AzethKit } from '@azeth/sdk';
import {
  AzethError,
  RPC_ENV_KEYS,
  TOKENS,
  UNPROTECTED_WARNING,
  formatTokenAmount,
  formatUSDC,
  getNativeSymbol,
  resolveChainAlias,
} from '@azeth/common';
import { GuardianModuleAbi } from '@azeth/common/abis';

// Limits for a NEW account (an existing account keeps its own limits).
const MAX_TX_USD = 1; // per-payment cap
const DAILY_LIMIT_USD = 5; // limit for any 24 hours

const SELLER_URL = 'https://x402.org/protected'; // public x402 demo seller, Base Sepolia
const SELLER_PRICE = 10_000n; // 0.01 USDC (6 decimals): the most this run will pay

const ERC20_BALANCE_ABI = [
  {
    type: 'function',
    name: 'balanceOf',
    stateMutability: 'view',
    inputs: [{ name: 'owner', type: 'address' }],
    outputs: [{ name: '', type: 'uint256' }],
  },
] as const;

/** USD values on-chain have 18 decimals. */
const usd = (wad: bigint): string => `$${formatTokenAmount(wad, 18, 2)}`;

function optionalAddress(name: string): `0x${string}` | undefined {
  const value = process.env[name]?.trim();
  if (!value) return undefined;
  if (!/^0x[0-9a-fA-F]{40}$/.test(value)) throw new Error(`${name} is not an address`);
  return value as `0x${string}`;
}

async function main(): Promise<void> {
  const privateKey = process.env['AZETH_PRIVATE_KEY']?.trim();
  if (!privateKey || !/^0x[0-9a-fA-F]{64}$/.test(privateKey)) {
    throw new Error('Set AZETH_PRIVATE_KEY (0x + 64 hex characters) in .env. Use a testnet key.');
  }
  const chain = resolveChainAlias(process.env['AZETH_CHAIN'] ?? 'baseSepolia');
  if (!chain) throw new Error(`Unknown AZETH_CHAIN: ${process.env['AZETH_CHAIN']}`);

  // The bundler comes from PIMLICO_API_KEY (or AZETH_BUNDLER_URL); see .env.example.
  const kit = await AzethKit.create({
    privateKey: privateKey as `0x${string}`,
    chain,
    rpcUrl: process.env[RPC_ENV_KEYS[chain]],
    // Keeps reserved payment slots between runs, so a rerun reuses them instead of reserving new ones.
    slotStoreDir: '.azeth-slots',
  });

  try {
    console.log(`Owner key:  ${kit.address}  (chain: ${chain})`);

    // ── 1. Open the account ──────────────────────────────────────────────
    const existing = await kit.getSmartAccounts();
    let account: `0x${string}`;
    if (existing.length > 0) {
      account = existing[0]!;
      console.log(`Account:    ${account}  (existing account of this owner, reused)`);
    } else {
      const guardian = optionalAddress('AZETH_GUARDIAN_ADDRESS');
      const emergencyWithdrawTo = optionalAddress('AZETH_EMERGENCY_ADDRESS');
      console.log(`Creating an account: cap $${MAX_TX_USD} per payment, $${DAILY_LIMIT_USD} in any 24 hours...`);
      const created = await kit.createAccount({
        name: 'StarterAgent',
        entityType: 'agent',
        description: 'Azeth agent starter',
        maxTxAmountUSD: MAX_TX_USD,
        dailySpendLimitUSD: DAILY_LIMIT_USD,
        guardian, // undefined: the owner key becomes the guardian (unprotected)
        emergencyWithdrawTo, // undefined: the owner key becomes the emergency address (unprotected)
      });
      account = created.account;
      console.log(`Account:    ${account}  (created, tx ${created.txHash})`);
    }

    // ── 2. Read the limits from the chain ────────────────────────────────
    const guardianModule = kit.addresses.guardianModule;
    const rails = await kit.publicClient.readContract({
      address: guardianModule,
      abi: GuardianModuleAbi,
      functionName: 'getGuardrails',
      args: [account],
    });
    const protection = await kit.getAccountProtection(account);
    const fee = await kit.getFeeBudget(account);
    const usdc = TOKENS[chain].USDC;
    const balance = await kit.publicClient.readContract({
      address: usdc,
      abi: ERC20_BALANCE_ABI,
      functionName: 'balanceOf',
      args: [account],
    });

    console.log('\nLimits (read from the chain):');
    console.log(`  per payment:        ${usd(rails.maxTxAmountUSD)}`);
    console.log(`  any 24 hours:       ${usd(rails.dailySpendLimitUSD)}`);
    console.log(`  guardian:           ${rails.guardian}`);
    console.log(`  emergency address:  ${rails.emergencyWithdrawTo}`);
    const native = getNativeSymbol(chain);
    const fees = (wei: bigint): string => formatTokenAmount(wei, 18, 8);
    console.log(`  gas-fee budget:     ${fees(fee.remainingWei)} of ${fees(fee.budgetWei)} ${native} left for 24 hours`);
    console.log(`  protection:         ${protection.level}`);
    if (protection.level === 'unprotected') {
      console.log(`  ${UNPROTECTED_WARNING}`);
      for (const reason of protection.reasons) console.log(`    - ${reason}`);
    }
    console.log(`  USDC balance:       ${formatUSDC(balance)}`);

    // ── 3. Pay a public x402 seller ──────────────────────────────────────
    console.log(`\nPaying ${SELLER_URL} (at most ${formatUSDC(SELLER_PRICE)} USDC)...`);
    if (chain !== 'baseSepolia') {
      console.log('  Skipped: this seller is on Base Sepolia.');
    } else if (balance < SELLER_PRICE) {
      console.log(`  Skipped: the account needs at least 0.01 USDC. Send test USDC to ${account}.`);
    } else {
      const paid = await kit.fetch402(SELLER_URL, { maxAmount: SELLER_PRICE });
      const body = await paid.response.text();
      console.log(`  HTTP ${paid.response.status}, payment method: ${paid.paymentMethod}`);
      if (paid.slot?.reservationTxHash) console.log(`  slot reservation tx: ${paid.slot.reservationTxHash}`);
      if (paid.slot) console.log(`  slot: batch ${paid.slot.batchId}, index ${paid.slot.index}`);
      if (paid.txHash) console.log(`  settlement tx: ${paid.txHash}`);
      console.log(`  response: ${paid.response.headers.get('content-type') ?? 'unknown type'}, ${body.length} characters`);
    }

    // ── 4. A payment above the cap is refused before it is sent ──────────
    // An account whose guardian is the owner key co-signs its own over-cap operations (up to the
    // guardian tier), so this step only shows the refusal on an account with a separate guardian.
    const overCap = rails.maxTxAmountUSD / 10n ** 12n + 10_000n; // the cap in USDC + 0.01 USDC
    console.log(`\nTrying to send ${formatUSDC(overCap)} USDC, above the cap of ${usd(rails.maxTxAmountUSD)}...`);
    if (protection.reasons.some((r) => r.startsWith('guardian is the owner'))) {
      console.log('  Skipped: the guardian is the owner key, so the owner could co-sign above the cap.');
    } else {
      try {
        const sent = await kit.transfer({ to: kit.address, token: usdc, amount: overCap }, account);
        console.log(`  Unexpected: the transfer was sent (tx ${sent.txHash}).`);
      } catch (err) {
        if (!(err instanceof AzethError)) throw err;
        console.log(`  Refused (${err.code}): ${err.message}`);
        console.log('  Nothing was sent and no fee was paid.');
      }
    }

    // ── 5. Spending in the last 24 hours ─────────────────────────────────
    const spent = await kit.publicClient.readContract({
      address: guardianModule,
      abi: GuardianModuleAbi,
      functionName: 'getDailySpentUSD',
      args: [account],
    });
    console.log(`\nSpent in the last 24 hours: ${usd(spent)} of ${usd(rails.dailySpendLimitUSD)}`);
    console.log('(Reserved payment slots count from the moment they are reserved.)');
  } finally {
    await kit.destroy();
  }
}

main().catch((err: unknown) => {
  if (err instanceof AzethError) console.error(`Error ${err.code}: ${err.message}`);
  else console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
