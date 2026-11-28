# GembaTools — Security Self-Audit

**Project:** GembaTools — no-code Web3 contract factory + Uniswap-V3 DEX toolkit
**Scope:** the 13 production Solidity contracts in [`contracts/`](contracts/)
**Network for live-fire:** Sepolia (the swap router needs a real Uniswap V3 deployment)
**Date:** 2026-08-02
**Auditor / sign-off:** **Slavcho Ivanov — Tech Lead, GembaIT**

---

## 1. Summary

Every production contract was put through a five-layer adversarial test programme —
unit/access/attack tests, property fuzzing, stateful invariants, static analysis,
symbolic execution — and then a **live-fire run on Sepolia** where the attacks were
executed as real on-chain transactions against a fresh deployment.

Six findings were identified (1 high, 4 medium/low, 1 low). **All were remediated**
and the fixes were re-verified both locally and on-chain. Final state (as of 2026-08-02 — a later review found more;
see the **2026-11-28 addendum** at the end):

| Layer | Result |
|-------|--------|
| Hardhat unit / access / attack / invariant tests | **41 / 41 pass** |
| Foundry property fuzzing | **2 fuzz × 10 000 runs — pass** |
| Foundry stateful invariants | **2 invariants × 10 240 calls — pass** |
| Slither static analysis | **33 results, 0 high, 0 real medium** |
| Mythril symbolic execution | **13 / 13 contracts — 0 issues** |
| Local E2E dry-run | **9 / 9 pass** |
| Sepolia live-fire (fixed bytecode) | **every attack DEFEATED** |

The full test sources are committed to this repository and reproducible with the
commands in [`TESTING.md`](TESTING.md).

## 2. Scope — contracts audited

Factories: `GembaERC20Factory`, `GembaERC20TaxFactory`, `GembaERC20AdvancedFactory`,
`GembaERC721Factory`, `GembaERC721AFactory`, `GembaERC1155Factory`.
Templates: `GembaERC20`, `GembaERC20Tax`, `GembaERC20Advanced`, `GembaERC721`,
`GembatoolsAdvancedNFT`, `GembaERC1155`.
DEX: `GembaSwapRouter` (Uniswap-V3 wrapper with a capped platform fee).

Solidity `0.8.27`, optimizer runs 200. Test/mock/attacker contracts live in
[`contracts/test/`](contracts/test/) and are **never** deployed by the factories.

## 3. Methodology — what & how it was tested

| # | Layer | Tooling | Files |
|---|-------|---------|-------|
| 1 | Unit, access-control, events, boundaries, real attacker contracts | Hardhat + Mocha/Chai | [`test/`](test/) (`01`–`10`) |
| 2 | Property fuzzing (tax conservation, presale caps) | Foundry `forge` | [`test-forge/FuzzTokens.t.sol`](test-forge/FuzzTokens.t.sol) |
| 3 | Stateful invariants (fee accounting, no trapped ETH) | Foundry `forge` | [`test-forge/InvariantFactory.t.sol`](test-forge/InvariantFactory.t.sol) |
| 4 | Static analysis | Slither | [`slither.sh`](slither.sh) |
| 5 | Symbolic execution | Mythril | [`myth-solc.json`](myth-solc.json) |
| 6 | Local E2E dry-run | Hardhat script | [`scripts/e2e-local.js`](scripts/e2e-local.js) |
| 7 | **Live-fire — real on-chain attacks** | Hardhat scripts | [`scripts/live-fire/`](scripts/live-fire/) |

Attacker/mocks include a reentrant factory caller, a rejecting fee recipient, a
reentrant swap fee-recipient, a fee-on-transfer ERC20, and a non-standard
(no-bool-return) approve token — each targeting a specific class of vulnerability.

## 4. Findings & remediation

| # | Severity | Finding | Fix | Verified |
|---|----------|---------|-----|----------|
| **A1** | 🔴 High | `GembatoolsAdvancedNFT.mintWithSignature` signed hash was `keccak(to,orderId,nonce)` — no `address(this)`/`chainid`, so one owner signature was valid on **every collection that owner deploys and on every chain** (cross-contract / cross-chain replay). | hash bound to the collection + chain: `keccak(to,orderId,nonce,address(this),block.chainid)` | Hardhat test 06 + live-fire: replay **DEFEATED** on the 2nd collection |
| **A2** | 🟠 Medium | `usedOrders[orderId]` was written but **never checked** — an orderId could authorise unlimited mints (bump the nonce, re-sign). | `require(!usedOrders[orderId])` — one order = one mint | Hardhat test 06 + live-fire: reuse **DEFEATED** |
| **A3** | 🟠 Medium | `GembaSwapRouter` swaps pulled `amountIn` then swapped `amountIn`; a fee-on-transfer token left the router short → revert (whole FoT token class unusable). | measure `balanceAfter − balanceBefore` and swap the actual amount received | Hardhat test 09 — FoT swap succeeds |
| **A4** | 🟠 Medium | Router used `approve` (not `forceApprove`) — USDT-style / no-bool-return tokens reverted. | `SafeERC20.forceApprove` on all approve paths | Hardhat test 09 — no-return-approve token swaps |
| **A5** | 🟢 Low | `swapTokensForTokens` intermediate hop uses `amountOutMinimum:0` (sandwichable on hop 1). | **Accepted by design** — the overall output is still guarded by the final `amountOutMinimum`; a per-hop min would change the public signature. | documented |
| **A6** | 🟢 Low | `wrapETH` ignored the `WETH9.transfer` return value (Slither `unchecked-transfer`). | `require(WETH9.transfer(...), "weth transfer failed")` | Hardhat test 09 (`FalseReturnWETH9`) |

### Off-chain follow-up (not a contract change)
After A1/A2 the **owner-side signature-generation tool** (external to the app) must
bind the hash to the collection + chain and use a unique `orderId` per authorization:
```js
// ethers v6 — run by the collection OWNER
const hash = ethers.solidityPackedKeccak256(
  ["address","bytes32","uint256","address","uint256"],
  [to, orderId, nonce, collectionAddress, chainId]);
const signature = await ownerWallet.signMessage(ethers.getBytes(hash));
```
The consumer app's `mintWithSignature` call and all swap ABIs are unchanged.

## 5. Static-analysis classification (Slither, 33 results)

`reentrancy-eth = 0`, `unchecked-transfer = 0` (post-A6). Everything remaining is
informational / by-design:
- **`arbitrary-send-eth` (5)** — fee/refund/payout `.call{value:}` go to the
  owner-configured `feeRecipient` or to `msg.sender`, never an attacker-chosen
  address; all under `nonReentrant` + checks-effects-interactions. Not exploitable.
- **`low-level-calls`** — the `.call{value:}` ETH-send pattern (the recommended way).
- **`abi-encodePacked`** — flagged on the `tokenURI` string concat, not a hash
  pre-image (the signature hash uses only fixed-size types → no collision).
- **`block-timestamp` / `dangerous-strict-equalities`** — presale/anti-bot timing and
  the `antiBotStartTime == 0` unset check; inherent and safe.
- **`dead-code`, naming, cyclomatic-complexity, costly-loop, immutable suggestions**
  — cosmetic / gas only, no security impact.

## 6. Live-fire on Sepolia — on-chain evidence

Final deployment (fixed bytecode) exercised by the attack suite:

| Contract | Address |
|----------|---------|
| GembaERC20Factory | `0x29CbBCFEf1aFE73fcBC1a7e0EA9fFdd8C6913338` |
| GembaERC20TaxFactory | `0x97611041bD62a4c07004E62F362A6056DF69789D` |
| GembaERC20AdvancedFactory | `0xFdab668E80908862EF149BD631c73392f880165d` |
| GembaERC721Factory | `0x679E94e0Ce0511309131BA366BE99B5Cbd1F8468` |
| GembaERC721AFactory | `0x9689bEfB3346e0a36899C59aB7B62EfeBA260C5c` |
| GembaERC1155Factory | `0xb14FAdcd190CF6675D405B97547Cf8d7C058E573` |
| GembaSwapRouter | `0x26522E88eFf7bd0AeAa63cD1809a23B365144B48` |

Attack results (all real transactions): factory reentrancy — DEFEATED · NFT
cross-contract signature replay (A1) — DEFEATED · NFT orderId reuse (A2) — DEFEATED ·
exact-signature replay — DEFEATED · reentrant swap fee-recipient — DEFEATED ·
`wrapETH` real WETH — OK.

Testnet cost across three live-fire rounds (initial vulnerable + two fixed rounds):
**0.1088 Sepolia ETH**; all remaining test ETH was swept back to the project wallet.

## 7. How to reproduce

Everything is in this repository. See [`TESTING.md`](TESTING.md) for full detail:
```bash
npm install
git clone --depth 1 https://github.com/foundry-rs/forge-std.git lib/forge-std
npx hardhat test                     # 41 unit/access/attack/invariant tests
forge test                           # fuzz + invariants
./slither.sh                         # static analysis
# Mythril: myth analyze contracts/<C>.sol --solc-json myth-solc.json --solv 0.8.27
npx hardhat run scripts/e2e-local.js # local dry-run (no real ETH)
# Live-fire (needs a funded .env): scripts/live-fire/  (see scripts/live-fire/README.md)
```
Secrets (funding key, RPC, sweep targets) live only in a gitignored `.env`; see
[`.env.example`](.env.example).

## 8. Conclusion

All identified issues are remediated and re-verified on-chain. The production
contracts carry no known high- or medium-severity vulnerabilities. The remaining
Slither items are informational/by-design. GembaTools is, in my assessment, safe for
its intended use, subject to the off-chain signing follow-up in §4.

**Slavcho Ivanov**
Tech Lead, GembaIT
2026-08-02

---

## Addendum — 2026-11-02: fee vouchers + PersonalWallet factory (self-audit, same author)

**Still a self-audit** by the same author — not an independent audit. Scope: the changes below only; the 2026-08-02
findings and fixes above are unchanged.

**What changed**
- `contracts/fees/FeeVoucher.sol` (new): every factory creates only with a one-time EIP-712 voucher signed by the
  GembaTools backend, bound to creator (`msg.sender`), contract type, chain + factory (domain), a single-use
  `orderId` and `expiresAt`. The voucher carries the native fee (`feeWei`, 0 when the fee was paid through
  GembaPay). The fixed `creationFee` / `setCreationFee` were removed from all six factories.
- `contracts/GembaPersonalWalletFactory.sol` (new) + `contracts/PersonalWallet.sol` (vendored byte-for-byte from
  github.com/ivanovslavy/personal-wallet, creation keccak `0x520bb690…5322`, identical to the live wallets).

**Threats considered → control → test**

| Threat | Control | Proven by |
|---|---|---|
| Create without paying | no voucher → `BadVoucherSignature`; signer unset → nothing can be created | `11-fee-vouchers` (fail-closed, garbage sig, all 6 factories) |
| Reuse one payment for many contracts | `usedVouchers[orderId]` burned on first use | `11` single-use; Foundry `replay` handler, 0 successes |
| Use someone else's voucher | creator hashed in | `11` bound-to-creator; Foundry `steal` handler, 0 successes |
| Pay for a cheap type, deploy an expensive one | `CONTRACT_TYPE` hashed in | `11` bound-to-type |
| Replay on another chain / factory | EIP-712 domain (chainId, verifyingContract) | `11` bound-to-chain, bound-to-factory |
| Pay less than the signed fee | `msg.value >= feeWei` → `InsufficientFee` | `07`, `11`; Foundry `underpay` handler, 0 successes |
| Tamper the fee in a signed voucher | fee is signed | `11` fee-is-signed |
| Stale authorisation | `expiresAt` | `11` expires |
| Malleable signature twin | OpenZeppelin ECDSA (low-s only) | `11` malleable |
| Reentrancy via the refund | `nonReentrant`, effects before the refund | `09` (attacker now holds two VALID vouchers) |
| PersonalWallet built differently from the audited one | 0.8.28/viaIR/cancun override; keccak pinned; runtime == direct deployment | `12` (3 tests), Foundry fuzz checks `codehash` |
| Strict wallet with no escape hatch | factory refuses (`StrictModeNeedsRecipient`) | `12` |
| Factory as an owner (dead seat → 2-of-2) | factory refuses (`FactoryCannotOwn`) — **found by the new fuzzer** | `12`, `FuzzPersonalWalletFactory` |

**Results:** Hardhat 73/73 (41 original + 16 voucher + 11 PersonalWallet factory + 5 mint-signer tool) ·
Foundry: 3 invariants × 10 240 calls + 3 fuzz × 10 000 runs, pass · Slither on the new contracts: no high/medium
(one `encode-packed-collision` informational: the packed value is CREATE initcode, never hashed or compared).
Canaries: six defects re-introduced one at a time (single-use, signer check, expiry, fee check, creator hashing,
strict-without-recipient) — each turned the suite red (3 / 9 / 1 / 2 / 38 / 1 failures), restored = green.

**Deployed (testnets only, all verified):** see README → Deployed Contracts.

**Off-chain follow-up from 2026-08-02 — now closed:** `tools/mint-signer.js` is the collection owner's signing
tool for `mintWithSignature`; it signs `keccak(to, orderId, nonce, collection, chainId)` with a fresh random
`orderId`, refuses non-owner keys, already-used (on-chain) and already-issued (journal) orderIds
(`test/13-mint-signer.test.js`, 5 tests).

*Signed:* Slavcho Ivanov — Tech Lead, GembaIT · 2026-11-02 (self-audit)

---

## Addendum — 2026-11-18: Uniswap V2 router + Rocket launch token (self-audit, same author)

**Still a self-audit** by the same author — not an independent audit. Scope: the four new contracts below; nothing
deployed before is changed (`FeeVoucher` only gained the constant `TYPE_ROCKET = 8`).

**Why.** A fee-on-transfer token (GembaTools Tax and Advanced) in a Uniswap V3 pool can be bought but never sold:
the pool demands exactly `amountIn`, a taxed transfer delivers less, and every sell reverts `IIA` — for strangers
and for the tax-exempt owner alike (the router → pool hop is taxed). Proved on a Sepolia fork with the GembaTools
addresses. Such tokens must trade on Uniswap V2.

**What was added**
- `GembaSwapRouterV2` — V2 sibling of `GembaSwapRouter`: 30 bp, 1 % hard cap, fee in the native coin, owner from the
  constructor. Its own fee-on-transfer-safe swap loop (Uniswap V2 math, 997/1000): the token goes from the wallet
  straight to the pair (taxed once), input measured from the pair's balance, output from the recipient's balance.
- `GembaRocketToken` — the Rocket Token (ERC20-Rocket v2, 16.11.2026) with name/symbol/supply as parameters.
- `GembaRocketLauncher` — the only way to go live: 100 % supply + coin into the V2 pair via `pair.mint`, `setLp`,
  `executeTrading`, `renounceOwnership` in one transaction; owner = creator, bound to its token once by the factory.
- `GembaRocketFactory` — voucher-gated (type 8), deploys launcher + token + binds them in one call.

**Threats considered → control → test** (`test/14-rocket-and-v2router.test.js`, real Uniswap V2 bytecode)

| Threat | Control | Proven by |
|---|---|---|
| Taxed token sold twice-taxed (via an intermediate router hop) | token moves wallet → pair directly | "taxed ONCE" + 40-case randomized property |
| Platform fee skimmed or wrong | `fee = in × 30 / 10000`, exact; router keeps nothing | exact-fee assertions; router ETH/WETH balance 0 after 40 cases |
| Sandwich / bad price | `amountOutMin` checked against what the wallet REALLY received | "amountOutMin … REALLY received" |
| Stale tx | `deadline` | deadline test |
| Stray ETH into the router | `receive` only from WETH | "only weth" |
| Fee / recipient hijack, fee above 1 % | `onlyOwner`, `MAX_FEE = 100` | settings test |
| Rocket opened out of order (the original one-way `setLp` trap) | token owned by the launcher; creator/factory/anyone get `OwnableUnauthorizedAccount` | "nobody can go around the launcher" |
| Someone else launches / re-binds the launcher | `NotOwner`, `NotDeployer`, `TokenAlreadySet` | same |
| Partial launch, team allocation | supply in launcher must equal `totalSupply` | "launch is atomic" |
| Launch blocked by a dust sync into an empty pair (stock router quote divides by zero) | liquidity via `pair.mint` | "griefing does not block the launch" |
| Sniper window between liquidity and `setLp` | one transaction | "launch is atomic" |
| Honeypot by parameter (endless guardian) | `tier3 ≤ 300` | "rejects bad configs" |
| Pay for a cheap type, deploy a Rocket | `CONTRACT_TYPE = 8` in the voucher | "a voucher of another type…" |

**Canaries** — eight defects re-introduced one at a time, each turned test 14 red, restored = green:
`amountOutMin` unchecked (1 failing) · fee not taken (2) · token routed wallet → router → pair (2) · launch not
owner-gated (1) · no renounce (1) · stock-router precondition instead of `pair.mint` (1) · tier3 uncapped (1) ·
voucher not redeemed (1).

**Real venues (forks, the factory + router as deployed):** Sepolia (official Uniswap V2) and GembaBlockchain testnet
(its V2, WGMB) — create → launch through the launcher → buy → sell with the guardian tax burned → platform fee exact.

**Slither** (`--exclude-informational --exclude-low`): no high. Findings and why they stand:
`arbitrary-send-eth` in `swapTokensForETH` — the destination is `msg.sender`, the swapper itself;
`incorrect-equality` — `fee == 0` (skip), `supply != totalSupply` (deliberate fair-launch rule), the guardian tier
views (`b == 0`); `unused-return` — the `blockTimestampLast` of `getReserves`.

**Results:** Hardhat 86/86 (73 + 13 new). App e2e on forks: see GembaTools-app `e2e/specs/07`, `08`.

**Deployed 2026-11-18 (testnets only, verified):** see README → Deployed Contracts.

*Signed:* Slavcho Ivanov — Tech Lead, GembaIT · 2026-11-18 (self-audit)

## Addendum — 2026-11-28: fixes after the review of 2026-11-26

A review of 2026-11-26 found issues this self-audit had not: two **high** ones in the Advanced token that let its
owner stop every sale (a honeypot), and two medium ones. They are fixed in new contracts; the factories they replace
had created **0** tokens on either network and are no longer used by the app.

| # | Contract | Problem (before) | Fix |
|---|---|---|---|
| H1 | `GembaERC20Advanced` | `setBanned` on any address, the DEX pair included → nobody can sell; permanent after `renounceOwnership` | **ban list removed** |
| H2 | `GembaERC20Advanced` | anti-bot started by the owner at any time, any duration (100 years possible); "1 tx per block" keyed on the recipient = one sale per block for the whole token, griefable with 0-token transfers; the wallet cap also applied to the pair → every sell failed | **launch guard** fixed at creation: duration ≤ 15 min, max wallet on BUY ≤ 3 % of the initial supply (0 = none), BURNED sell share ≤ 50 % (0 = none). Starts by itself, once, with the owner's first liquidity; sells always possible; wallet-to-wallet, presale and the owner never limited |
| — | `GembaERC20Advanced` | pool unknown until the owner registered it by hand (unguarded first blocks) | the token **creates its own Uniswap-V2 pool** at deploy (reuses one pre-created for its predicted address) and registers it; nobody but the owner can use the pool before the owner's first liquidity; no renounce before that |
| — | `GembaERC20Advanced` | presale tokens never opened were locked in the contract forever | `finalizePresale` returns everything the contract holds |
| F2 | `GembaERC1155` | `mintBatch` with a repeated id passed the cap (100 → 300) | cap checked **after** minting, per id |
| M-1 | `GembaSwapRouter` (V3) | caller's `sqrtPriceLimitX96` → partial fills: ETH left in SwapRouter02 (anyone takes it with `refundETH`), tokens stuck here, fee on the whole amount | the parameter must be **0** (ABI unchanged); a swap fills completely or reverts, `amountOutMinimum` protects the buyer |

**Tests** — hardhat 100 (incl. `test/03` 16 Advanced v2 cases on real Uniswap V2 bytecode + a 40-token randomized
property: sells never revert, the burn is exact, the cap is never exceeded; `test/05` F2; `test/08` M-1) · forge
6 · **canaries**: eight defects re-introduced one at a time (duration uncapped, pool not locked, sell not burned, buy
not capped, renounce before trading, presale remainder, 1155 cap before mint, router price limit) — each turned its
test red, restored = green.

**Forks of the live networks** (`scripts/e2e-audit-fixes-fork.js`, real Uniswap V2/V3 + our live GembaSwapRouterV2):
Sepolia 14/14, GembaBlockchain 12/12.

**Deployed** (`scripts/deploy-audit-fixes.js`, records `scripts/deployed-audit-fix-<network>.json`; owner and fee
recipient `0xB0Bf…e73225`, voucher signer unchanged; live bytecode == this build with immutables masked):

| network | GembaERC20AdvancedFactory v2 | GembaERC1155Factory | GembaSwapRouter (V3) |
|---|---|---|---|
| Sepolia | `0x95bc7f2670e817DB52181Bc0aca597a48639b42b` | `0xc0FB05cF51AeEcE442AE45c3C7636Cc09035347E` | `0x120542336a928eC5A429919bDbA9D615E6d76B95` |
| GembaBlockchain testnet | `0x2a9ecEf31841Aa08Bd85Fb2c3D519885ED20d6d9` | `0xD79D6FbD917e3cE54C28a10e56c924E0E6e35442` | — (no V3) |

A second, identical V3 router `0x8E39cFD2E2f033Bf574BdCEDf368b16Eefd6fB33` exists on Sepolia: a lagging RPC read
"no code" for the first one and the script deployed again. Same owner, **not used anywhere**. The deploy script now
waits a minute before it believes "no code".

**Replaced (not used by the app any more):** Advanced `0x99c950E4…426B` / `0x925f751d…6def`, ERC1155
`0x21BedCc6…62fC` / `0x0671fe22…FF84`, V3 router `0x3c96FD37…126B`.

**Still open from the 2026-11-26 review:** H3 — the Rocket launcher mints 100 % of the LP to the creator, unlocked
(the creator can pull the pool after the guardian window).

