// Farm plans: one concrete plan per protocol, generated from its category, chains and size.
//
// Every step names the action, what it costs and how long it takes, because a plan a reader
// cannot price or schedule is a slogan. Chain cost tiers come from the chain the protocol
// runs on (Ethereum mainnet gas is dollars, an L2 or Solana action is cents), and position
// sizing scales with the protocol's TVL so the plan stays a small share of the pool it joins.

import type { Protocol } from './model.ts';

interface FarmContext {
  asOf: string;
  watchlist: boolean;
  ageDays: number | null;
}

const L2_CHAINS = new Set([
  'Arbitrum', 'Base', 'Optimism', 'zkSync Era', 'Linea', 'Scroll', 'Mantle', 'Blast',
  'Mode', 'Taiko', 'Polygon', 'Polygon zkEVM', 'Starknet', 'Boba', 'Metis', 'Fraxtal',
]);

function chainCost(chains: string[]): { label: string; perTx: string; bridge: string } {
  // Cost follows the protocol's first-listed chain, its main deployment: quoting Solana
  // fees for a protocol that merely also lists Solana would misprice the whole plan.
  const first = chains[0] ?? 'its main chain';
  if (first === 'Solana') {
    return { label: 'Solana', perTx: 'about $0.01 in SOL fees', bridge: 'no bridge needed if your funds start on Solana; a Wormhole bridge-in runs about $1-3' };
  }
  if (first === 'Ethereum') {
    return { label: 'Ethereum mainnet', perTx: 'about $2-12 in ETH gas at ordinary load', bridge: 'no bridge needed if your funds start on Ethereum' };
  }
  if (L2_CHAINS.has(first)) {
    return { label: first, perTx: 'about $0.05-0.40 in gas', bridge: `bridging from Ethereum to ${first} costs about $1-6 and lands in 2-10 minutes` };
  }
  return { label: first, perTx: 'about $0.10-2.00 in gas', bridge: `bridging to ${first} costs about $1-8 and lands in 5-20 minutes` };
}

function sizeTier(tvl: number): string {
  if (tvl >= 500_000_000) return 'a $5,000-25,000 position is under 0.005% of its TVL, small enough to exit without moving the pool';
  if (tvl >= 50_000_000) return 'a $1,000-10,000 position stays under 0.02% of its TVL, sized to be a real user without distorting the metrics';
  return 'a $250-2,500 position is meaningful at this size; keep it under about 0.05% of TVL so the position can be unwound in one transaction';
}

function money(n: number): string {
  if (n >= 1_000_000_000) return `$${(n / 1_000_000_000).toFixed(2)}B`;
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `$${(n / 1_000).toFixed(1)}K`;
  return `$${n}`;
}

type Playbook = (p: Protocol, cost: ReturnType<typeof chainCost>) => string[];

const PLAYBOOKS: Record<string, Playbook> = {
  Lending: (p, c) => [
    `Open ${p.name} on ${c.label} and supply a blue-chip collateral asset (ETH or a major stablecoin) to its main market; one supply transaction runs ${c.perTx}, and the wallet setup takes about 15 minutes.`,
    `Borrow a modest amount against the supply, at most 40-50% of the borrow limit, then re-supply the borrowed asset once; this loop is what lending markets count as real usage, and each extra transaction runs ${c.perTx}.`,
    `Hold the position for at least 60-90 days and make one small repayment or top-up every 2-3 weeks, so the account shows a borrowing history rather than a one-day deposit; ongoing cost is the interest spread, roughly 1-4% APR on the borrowed leg.`,
    `Keep a liquidation buffer: leave at least 25% of the borrow limit unused and check the health factor weekly, about 5 minutes a week, so a 20% market drop cannot liquidate the position before any snapshot.`,
  ],
  Dexs: (p, c) => [
    `Open ${p.name} on ${c.label} and add liquidity to its highest-volume stable or ETH pair, split evenly on both sides; the deposit transaction runs ${c.perTx} and the first position takes about 20 minutes to set up.`,
    `Route your ordinary swaps through ${p.name} instead of an aggregator default for the next 60 days; each swap runs ${c.perTx}, and consistent weekly volume is the usage pattern DEX point programs reward.`,
    `Rebalance the liquidity position every 2-3 weeks as the price range drifts, about 10 minutes and ${c.perTx} per rebalance, and claim any fee or incentive rewards into the same wallet so the history stays in one place.`,
    `Keep the position open for at least 90 days in total; withdrawing in the first month reads as mercenary liquidity, and the gas saved is a few dollars at most.`,
  ],
  Yield: (p, c) => [
    `Deposit a stablecoin or ETH position into ${p.name}'s flagship vault on ${c.label}; the deposit runs ${c.perTx}, and vault shares begin accruing yield immediately, so the first step takes about 10 minutes.`,
    `Split the position across two of its vaults rather than one, so the account holds more than one product; moving between vaults later runs ${c.perTx} per move and takes minutes.`,
    `Hold for at least 90 days and compound the yield back into the vault monthly, about 5 minutes and ${c.perTx} per compound, which builds the long, boring history points programs pay for.`,
    `Check the vault's underlying strategy monthly; if its TVL drops more than 30% in a week, withdraw to the base asset and reassess, since yield vaults are where depeg and strategy losses show up first.`,
  ],
  'Risk Curators': (p, c) => [
    `Deposit into a ${p.name}-curated vault on ${c.label} whose underlying markets you recognise (major lending markets, blue-chip collateral); the deposit runs ${c.perTx} and takes about 10 minutes.`,
    `Spread the deposit across two curators or two vaults under ${p.name} if it lists them, so the account is not a single-vault mercenary; each additional deposit runs ${c.perTx}.`,
    `Hold the position for at least 90 days and let the curator's reallocation work; curator vaults reward duration, and churning between vaults every week costs ${c.perTx} each time for no extra credit.`,
    `Read the curator's risk notes monthly, about 15 minutes, and exit any vault that adds collateral you would not hold directly; the curation is the product, so its drift is the signal to leave.`,
  ],
  'Onchain Capital Allocator': (p, c) => [
    `Allocate stablecoins or ETH into ${p.name} on ${c.label} at the size the tier note suggests; the allocation transaction runs ${c.perTx} and the account is live in about 10 minutes.`,
    `Keep the allocation in place for at least 90 days; allocator protocols track average balances over time, so a steady balance beats a larger one that leaves after a week, and holding costs nothing but the opportunity cost of the capital.`,
    `Make one small top-up or partial rebalance every month, ${c.perTx} per action, so the account shows ongoing use rather than a parked deposit made in a single day.`,
  ],
  CDP: (p, c) => [
    `Open a collateral position in ${p.name} on ${c.label}: deposit ETH or an approved liquid staking token and mint its stablecoin against it at no more than 50-60% of the maximum loan-to-value; opening runs ${c.perTx} and takes about 15 minutes.`,
    `Use the minted stablecoin inside the same ecosystem (a liquidity pool or a lending market) rather than selling it, so both sides of the position register as protocol usage; each move runs ${c.perTx}.`,
    `Hold the vault for at least 90 days and check the collateral ratio weekly, about 5 minutes; top up collateral after any 15% drop in the collateral asset so the vault is never near liquidation.`,
    `Keep the debt modest and continuous: CDP protocols reward long-lived vaults, and closing and reopening monthly costs ${c.perTx} each time while resetting the account's age.`,
  ],
  Restaking: (p, c) => [
    `Restake ETH or an approved liquid staking token through ${p.name} on ${c.label}; the deposit runs ${c.perTx}, and restaking positions are tracked from the day the deposit lands.`,
    `Hold the restaked position for at least 120 days without withdrawing; restaking points accrue per day per unit, and withdrawals usually carry a 7-14 day unbonding queue, so plan the exit well before you need the funds.`,
    `If ${p.name} lists several operator or strategy options, split the position across two of them, ${c.perTx} for the second deposit, so the account shows deliberate allocation rather than a default click.`,
  ],
  Chain: (p, c) => [
    `Bridge a working balance to ${p.name} and keep it there: ${c.bridge}; a chain's future token, if any, rewards wallets that hold and use funds on the chain itself.`,
    `Transact on ${p.name} weekly for at least 12 weeks: swaps, a lending deposit and one NFT or naming action if the ecosystem has them, each at ${c.perTx}, building the distinct-days and distinct-contracts history chains measure.`,
    `Use at least three different native applications on ${p.name} rather than one, about 30 minutes a week, since breadth of contracts touched is a standard sybil filter and costs only the per-transaction fees.`,
    `Keep a residual balance on the chain instead of draining it to zero; snapshots of chain activity usually weight wallets that still hold funds when the count is taken.`,
  ],
  RWA: (p, c) => [
    `Complete ${p.name}'s onboarding on ${c.label} first, including any KYC or accreditation check it requires; expect 20-40 minutes and no transaction cost, and note some RWA products are restricted by jurisdiction.`,
    `Make a first investment at the product's minimum (often $100-1,000 for tokenised treasury or credit products) and hold it to at least one full yield or reporting cycle, typically 30-90 days.`,
    `Add a second, smaller position in a different asset on ${p.name} after the first settles, so the account holds more than one product; the second deposit runs ${c.perTx} plus any platform fee it discloses.`,
    `Keep records of every statement the platform issues; RWA positions are the least liquid on this board, so size them as money you can leave for 6-12 months.`,
  ],
  Payments: (p, c) => [
    `Set up a ${p.name} account or wallet on ${c.label} and make a first real payment or transfer through it; the action runs ${c.perTx} and setup takes about 15 minutes.`,
    `Route a recurring real payment (a subscription, a contractor, a remittance) through ${p.name} monthly for at least 3 months; payment products reward transaction count and retention, and each payment runs ${c.perTx}.`,
    `Hold a working balance in the account between payments rather than emptying it after each one; average balance over 90 days is a cheaper signal to earn than extra transactions.`,
  ],
  Insurance: (p, c) => [
    `Stake capital into ${p.name}'s underwriting pool on ${c.label}; the stake runs ${c.perTx}, and underwriting capital usually locks for 30-90 days, so use funds you will not need this quarter.`,
    `Buy one real cover policy through ${p.name} for a position you actually hold elsewhere; the premium is typically 2-5% of the covered amount per year, and holding both sides of the market is the usage pattern insurers reward.`,
    `Keep the stake through at least one full lock cycle and restake the rewards once, about 10 minutes and ${c.perTx}, rather than withdrawing at the first unlock.`,
  ],
  'Basis Trading': (p, c) => [
    `Deposit stablecoins into ${p.name}'s basis or delta-neutral vault on ${c.label}; the deposit runs ${c.perTx} and the strategy is managed for you, so setup is about 10 minutes.`,
    `Hold for at least 90 days across several funding-rate cycles; basis yields vary week to week, and the accounts that stay through a low-funding month are the ones a points program can still see at the end.`,
    `Add a second deposit after the first month rather than one lump sum, ${c.perTx} extra, so the account's history spans more than a single day.`,
  ],
  CeDeFi: (p, c) => [
    `Deposit into ${p.name}'s main earn product on ${c.label} at the tier size suggested; the deposit runs ${c.perTx} and the position starts accruing immediately.`,
    `Hold for at least 90 days and take part in one other product the platform lists (a second vault or a fixed-term product), so the account is a customer rather than a single deposit; each extra action runs ${c.perTx}.`,
    `Turn on any loyalty or points tracking the platform offers from day one; retroactive credit for pre-program activity is common in this category but never guaranteed.`,
  ],
  'Governance Incentives': (p, c) => [
    `Take part in ${p.name}'s current incentive program exactly as its rules describe: hold or use the listed assets on ${c.label} for the program's full window, since incentive programs pay on the snapshot dates they publish, not on effort.`,
    `Budget the program's real cost before starting: gas at ${c.perTx} per action plus any spread on the required assets, and write down the program's end date so the position is not left running after the rewards stop.`,
    `Keep the qualifying position for the whole window, typically 4-12 weeks, and claim rewards into the same wallet at the end so the full history sits in one account.`,
  ],
  'Collateral Markets': (p, c) => [
    `Post collateral into ${p.name} on ${c.label} and open the smallest position its market allows, so the account is a live user of the market rather than a spectator; opening runs ${c.perTx}.`,
    `Keep collateral posted for at least 60 days and make one adjustment (a top-up or a partial withdrawal) each month, ${c.perTx} per action, which is the activity pattern collateral markets can measure.`,
    `Never let the position sit within 20% of its liquidation or margin threshold; check it weekly, about 5 minutes, since a forced liquidation ends the history and the position at once.`,
  ],
  'Staking Pool': (p, c) => [
    `Stake the pool's base asset through ${p.name} on ${c.label}; the stake runs ${c.perTx}, and staking positions are counted from the block the stake lands.`,
    `Hold the stake for at least 90 days and restake the rewards monthly, about 5 minutes and ${c.perTx} per restake, so the balance compounds and the account age grows.`,
    `Remember the exit queue before you start: unstaking from pools in this category typically takes days to weeks, so stake only funds with no near-term use.`,
  ],
  'Stablecoin Wrapper': (p, c) => [
    `Wrap or deposit the underlying stablecoin into ${p.name} on ${c.label} and hold the wrapped position; the deposit runs ${c.perTx} and takes about 10 minutes.`,
    `Use the wrapped asset in one integrated market (a lending market or pool that accepts it) rather than holding it idle, ${c.perTx} for the move, since integrations are what wrapper protocols count as adoption.`,
    `Hold the combined position for at least 90 days; wrappers accrue their yield or points slowly, and the gas of entering and leaving inside a month usually exceeds what a short stay earns.`,
  ],
};

const GENERIC: Playbook = (p, c) => [
  `Start using ${p.name} on ${c.label} the way its category is meant to be used: a first real deposit or position at the tier size below, which runs ${c.perTx} and takes about 15 minutes including wallet setup.`,
  `Return on a schedule rather than in one burst: one genuine action a week for at least 12 weeks, each at ${c.perTx}, because duration and distinct active weeks are the two signals nearly every points program in this category family measures.`,
  `Hold the position for at least 90 days in total and keep the account's funds in one wallet, so the full history (first use, balance, duration) reads as one long-term user at any snapshot.`,
  `Set a monthly 15-minute review: if the protocol's TVL has fallen more than 40% from your entry or its team has gone silent, withdraw in an orderly way rather than waiting for an exit rush.`,
];

export function farmStepsFor(p: Protocol, ctx: FarmContext): string[] {
  const cost = chainCost(p.chains);
  const book = (p.category !== null && PLAYBOOKS[p.category]) || GENERIC;
  const steps = [...book(p, cost)];
  steps.push(
    `Size the whole plan to ${p.name}'s scale: it holds ${money(p.tvl_usd)} of TVL as of the snapshot, so ${sizeTier(p.tvl_usd)}.`,
  );
  if (ctx.watchlist) {
    steps.push(
      `${p.name} sits on the snapshot's watchlist (TVL at or above the $50M floor with no token recorded), so it is one of the board's core positions: prioritise it over smaller names when capital is limited.`,
    );
  }
  if (ctx.ageDays !== null && ctx.ageDays >= 730) {
    steps.push(
      `${p.name} has run about ${Math.floor(ctx.ageDays / 365)} years with no token recorded; long-running protocols that launch tend to weight early, long-held accounts, so starting the history now matters more than its size.`,
    );
  }
  return steps.slice(0, 8);
}
