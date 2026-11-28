# Gemba Tools

**No-code smart contract deployment platform with integrated DEX, token presale infrastructure, and NFT gallery.**

Deploy tokens, NFT collections, launch presales, showcase your NFTs, and trade — all from your browser. No coding required.

**Live Platform:** [gembatools.io](https://gembatools.io)  
**Company:** [GEMBA EOOD](https://gembait.com) (EIK: 208656371), Varna, Bulgaria  
**License:** MIT

---

## What is Gemba Tools?

Gemba Tools is a web-based SaaS platform where anyone can create and manage blockchain assets without writing code. Connect your wallet, fill in parameters, pay the creation fee (a EUR price per contract type — through GembaPay, or in the network's own coin at GembaPay's rate), and receive a fully independent, verified smart contract that you own forever.

**Key Principles:**
- **Non-custodial** — you own your contracts, we never hold your funds or keys
- **No proxies** — every contract is a standalone deployment with real bytecode, not a proxy or clone
- **Verified source code** — all contracts are automatically verified on block explorers
- **Immutable where it matters** — tax rates, royalty fees, and supply caps cannot be changed after deployment
- **Open source** — full source code available for audit

---

## Platform Features

### CREATE — Token & NFT Deployment

| Contract | Description | Price | Key Features |
|----------|-------------|-------|--------------|
| **ERC20 Token** | Standard fungible token | €29 | Custom name, symbol, decimals, supply. Burn support. |
| **ERC20 Tax Token** | Token with transfer tax | €49 | Configurable tax rate (max 25 %, `MAX_TAX = 2500` bp), owner excluded. Immutable after deploy. |
| **ERC721 Collection** | NFT collection | €59 | ERC2981 royalties (max 10 %), configurable max supply, mint/mintBatch, burn. Auto `.json` URI suffix. OpenSea compatible. |
| **ERC1155 Multi-Token** | Multi-token collection | €69 | 1–1000 token IDs, max supply per ID enforced, ERC2981 royalties, burn/burnBatch. No auto-mint at deploy. |
| **ERC721A Advanced** | Gas-optimized NFT collection | €89 | ERC721A batch minting, owner-signed signature minting (one orderId = one mint), batch transfer/burn up to 100 NFTs. |
| **ERC20 Advanced** | Token with tax, presale & anti-bot | €119 | Separate buy/sell/transfer tax (max 5 % each), built-in presale with buyer page and embed widget, a launch anti-bot fixed at creation (≤ 15 min, ≤ 3 % max wallet, ≤ 50 % burned sell), its own Uniswap V2 pool, exclusions. No ban list. |
| **Rocket Launch Token** | Fair-launch ERC20 with anti-bot guardian | €149 | The [Rocket Token](https://github.com/ivanovslavy/ERC20-Rocket) logic with the creator's own name, symbol and supply. Deployed together with its own **launcher**: 100 % of the supply + the coin go into a Uniswap V2 pair, trading opens and ownership is renounced in ONE transaction. Guardian for tier 1/2/3 blocks: 1/2/3 % max wallet on buys, 50/40/30 % sell tax **burned**; then no tax, no limit, no owner power. |
| **Personal Wallet** | 2-of-3 multisig savings wallet | €199 | The separately audited [PersonalWallet](https://github.com/ivanovslavy/personal-wallet), byte-for-byte: 2 of 3 owners move funds, a new recipient needs all 3 + a 72 h timelock that any one owner can veto, strict recipient/token allowlists, native/ERC-20/ERC-721/ERC-1155. |

**How the price is paid** (a backend switch, `GEMBAPAY_FEES` — see [docs/FEES.md](docs/FEES.md)):
- **GembaPay mode** — the EUR price is paid through GembaPay by card or PayPal, or in GMB at a 20 % discount when
  GembaPay offers GMB. The backend confirms the order with GembaPay and signs a one-time voucher with fee 0.
- **On-chain mode** — the same EUR price is converted to the network's coin (ETH, GMB, …) at GembaPay's rate and
  paid with the deploy transaction; the voucher carries that amount and the factory checks it.

Either way every factory creates **only** with that voucher (EIP-712, bound to creator + contract type + chain +
factory + a single-use order id + a deadline — [`contracts/fees/FeeVoucher.sol`](contracts/fees/FeeVoucher.sol)).
There is no fixed on-chain fee any more (the old 0.02–0.07 "ETH on every chain" is gone).

### SWAP — Integrated DEX

Trade any ERC20 token via Uniswap with a 0.3% platform fee — V3 for ordinary tokens, **V2 for fee-on-transfer
tokens** (Tax, Advanced and Rocket). A V3 pool reverts every sell of a taxed token (`IIA`: it demands exactly the
amount it asked for and a taxed transfer delivers less — proved on a Sepolia fork, 18.11.2026), so the app routes
those tokens to Uniswap V2 automatically, through **GembaSwapRouterV2** (same fee, same cap, same recipient as the
V3 router; it moves the token straight between the wallet and the pair, so a taxed token is taxed once). On a
network without Uniswap V3 (GembaBlockchain testnet) everything trades on V2.

- **ETH ↔ Token** — platform fee from ETH
- **Token ↔ ETH** — platform fee from ETH output
- **Token ↔ Token** — routed through WETH, platform fee always in ETH
- **ETH ↔ WETH** — wrap/unwrap with platform fee
- All swaps protected with `ReentrancyGuard` and `deadline` parameter
- Price quotes via Uniswap V3 QuoterV2

### LIQUIDITY — Uniswap V3 and V2 Management

- **Add Liquidity** — V3: create pools or add to existing ones (full range). Fee-on-transfer tokens (and every pair on
  a V2-only network) go into a **Uniswap V2** pair; the pair is created if needed.
- **Your Positions** — V3 position NFTs with real token amounts, and **V2 LP tokens** (ERC-20 — found from the tokens
  you created / picked / the chain's list, or by pasting a pair or token address)
- **Remove Liquidity** — V3: partial or full with fee collection. V2: 25/50/75/100 % straight from the pair to the
  wallet (a taxed token is taxed once), then unwrap the wrapped coin at no fee
- **Lock Liquidity** — V3: transfer the position NFT to the burn address. V2: send LP tokens to `0x…dEaD`

### MANAGE — Token & NFT Management

- **Your Collections** — manage ERC721/ERC1155/ERC721A collections, mint NFTs, batch operations
- **Burn Token** — burn ERC20 tokens from your wallet
- **Burn LP Position** — burn empty V3 position NFTs or lock liquidity forever
- **Renounce Ownership** — permanently give up contract ownership
- **Manage Tax Token** — view tax token configuration
- **Manage Advanced Token** — full dashboard: tax rates, presale (open/end/claim), the launch anti-bot (shown, fixed at creation), address exclusions, extra DEX pairs
- **Update Metadata** — update base URI and contract URI for NFT collections

### PRESALE — Token Launch Infrastructure

Every Advanced Token with presale allocation gets a complete launch system:

- **Presale tokens minted to contract at deployment** — no manual transfer needed, MetaMask-safe
- **Dedicated presale page** — `gembatools.io/presale/{contractAddress}` — shareable link for buyers
- **Embeddable widget** — iframe code for integration on external websites with "Powered by Gemba Tools"
- **Presale management** — open with rate and wallet limits, close, finalize (claim ETH + unsold tokens)
- **Live progress** — real-time sold percentage, remaining tokens, ETH collected
- **Buyer dashboard** — shows rate, wallet limit, already purchased amount

Presale flow:
1. Deploy Advanced Token with presale amount (e.g., 200M of 1B total supply)
2. 200M tokens minted to contract, 800M to your wallet
3. Open presale — set rate and max per wallet
4. Share presale link or embed widget on your website
5. Buyers connect wallet and purchase at fixed rate
6. Close presale → Claim ETH + unsold tokens

### GALLERY — NFT Collection Viewer

Every NFT collection deployed through Gemba Tools gets a gallery page:

- **Gallery page** — `gembatools.io/gallery/{contractAddress}` — browse all minted NFTs
- **Metadata display** — images, names, descriptions, attributes from IPFS/HTTP metadata
- **Multi-standard support** — ERC721, ERC721A, and ERC1155 collections auto-detected
- **Detail modal** — click any NFT for full-size image, all attributes, owner, and Etherscan link
- **Embeddable widget** — iframe code to showcase your collection on external websites
- **IPFS gateway** — automatic `ipfs://` to HTTP gateway resolution
- **Lazy loading** — loads NFTs in batches with skeleton placeholders

### INFO

- **Token List** — view all tokens created through the platform
- **About** — platform overview, features, security, company info

---

## Smart Contract Architecture

Each factory is a standalone contract carrying the full bytecode of its token template. When a user calls `createToken()`, the factory deploys a fresh, independent contract owned by the caller.

```
User connects wallet
        │
        ▼
┌─────────────────────┐
│   gembatools.io     │  React frontend
│   (React + wagmi)   │
└────────┬────────────┘
         │
         ▼
┌─────────────────────┐
│   Factory Contract  │  On-chain (one per token type)
│   createToken()     │
└────────┬────────────┘
         │ deploys
         ▼
┌─────────────────────┐
│   Token Contract    │  Independent, owned by user
│   (verified)        │  No proxy, no admin backdoor
└─────────────────────┘

Fee flow: backend voucher (EIP-712) → User → Factory: checks the voucher, burns its order id, forwards exactly the
voucher's native fee (0 when paid through GembaPay) to the Fee Recipient, refunds any excess — the factory holds 0.
```

### Branding

The token/NFT templates emit `CreatedViaGembaTools(address indexed token, string name, string symbol)` at deployment — visible in the block explorer Logs tab. (PersonalWallet is vendored unchanged and does not.)

---

## Contracts Overview

### Token Contracts (7 types)

**GembaERC20** — Standard ERC20 with burn support. OpenZeppelin v5.

**GembaERC20Tax** — ERC20 with immutable transfer tax. Tax rate locked at deployment (max 25 %, `MAX_TAX = 2500` bp). Owner excluded from tax. Tax receiver address configurable.

**GembaERC20Advanced** — Full-featured ERC20 with:
- Constructor accepts `AdvancedTokenParams` struct (file-level) to avoid stack-too-deep
- Presale tokens minted to contract at deployment (no manual transfer needed)
- Separate buy/sell/transfer tax rates (each max 5%, configurable by owner)
- Owner chooses where tax applies: buy only, sell only, transfer only, or any combination
- Built-in presale: set rate, max per wallet, open/close, finalize and claim ETH + unsold tokens
- Dedicated presale buyer page at `gembatools.io/presale/{contractAddress}`
- Embeddable presale widget (iframe) for external websites
- Anti-bot protection: configurable duration, max wallet limit, 1 tx per block
- Address exclusions: manual exclude, optional presale buyer exclusion or reduced rate
- Ban list: owner can ban addresses (cannot ban self)
- DEX pair detection: owner adds LP pair addresses for buy/sell tax logic
- Trades on Uniswap V2 — a taxed transfer cannot be sold out of a V3 pool; the app routes it automatically

**GembaRocketToken + GembaRocketLauncher + GembaRocketFactory (Rocket, type 8)** — the Rocket Token logic
(v2 hardening, 16.11.2026) with one change: name, symbol and supply are the creator's.
- The factory deploys, in one call, the **launcher** (owned by the creator) and the **token** (minted 100 % to the
  launcher and owned by it), then binds them. Nobody — creator, factory, anyone — can call `setLp` / `executeTrading`
  except through the launcher, so the original one-way `setLp` trap cannot happen.
- `launcher.launch{value}(lpRecipient)` in ONE transaction: 100 % of the supply + the coin into the V2 pair
  (created if missing; liquidity minted through `pair.mint`, so a dust "griefing" sync into an empty pair cannot
  block the launch), LP tokens to `lpRecipient`, `setLp(pair)` (validated against the V2 factory),
  `executeTrading()`, `renounceOwnership()`.
- Guardian for tier1/2/3 BLOCKS from the opening block: max wallet on buys 1/2/3 % of the supply, sell tax
  50/40/30 % **burned**; tier3 ≤ 300 blocks (`MAX_TIER3`). After the window: no tax, no limit.
- Name 1–64 chars, symbol 1–8, supply 1 … 10^18 whole tokens (18 decimals).

**GembaERC721** — NFT collection with ERC2981 royalties. Auto-appends `.json` to tokenURI. Configurable URI suffix via `setURISuffix()`. Mint, mintBatch, burn.

**GembatoolsAdvancedNFT (ERC721A)** — Gas-optimized NFT collection based on Azuki's ERC721A:
- 70-85% gas savings on batch minting (up to 1,000 per tx)
- Signature minting (`mintWithSignature`) with ECDSA + replay protection
- Batch transfer by ID or sequential range (up to 100 per tx)
- Batch burn (up to 100 per tx)
- Blocks incoming ETH, ERC20, ERC721, ERC1155 transfers
- ERC2981 royalties (max 10%)

**GembaERC1155** — Multi-token collection with ERC1155Supply tracking:
- 1-1000 token IDs, max supply per ID enforced
- No auto-mint at deploy — owner mints on demand
- `uri()` returns `baseURI + id + ".json"`
- ERC2981 royalties, burn/burnBatch

### Swap Router

**GembaSwapRouter** — Wraps Uniswap V3 SwapRouter with platform fee:
- 0.3% fee on every swap, always collected as ETH
- Token → Token routed through WETH (two hops) for consistent ETH fee collection
- ETH ↔ WETH wrap/unwrap with fee
- `ReentrancyGuard` + `deadline` on all functions
- Max fee hardcapped at 1% (100bp)
- Owner can adjust fee and fee recipient

**GembaSwapRouterV2** — the Uniswap V2 sibling, for fee-on-transfer tokens. Same settings: 30 bp, 1 % cap, fee in
the native coin to the same recipient, same owner (set in the constructor).
- `swapETHForTokens` / `swapTokensForETH` / `swapTokensForTokens` (through WETH, fee between the hops)
- Its own V2 swap loop: the token goes **from the wallet straight to the pair** (one transfer → taxed once — routing
  through Uniswap's V2 router would tax it twice), the input is measured from the pair's real balance, the output
  from the recipient's real balance before `amountOutMin` is checked
- `ReentrancyGuard` + `deadline`; accepts ETH only from WETH; keeps nothing (proved over 40 randomized cases)

---

## Security

All contracts have been analyzed with Slither static analysis.

| Feature | Implementation |
|---------|---------------|
| Reentrancy protection | OpenZeppelin `ReentrancyGuard` on all state-changing functions |
| Access control | `Ownable` pattern with ownership transfer |
| Fee caps | Hard-coded maximum tax (5-10%) and swap fee (1%) |
| Input validation | All constructor and function parameters validated |
| CEI pattern | Checks-Effects-Interactions ordering in all ETH-handling functions |
| No proxy patterns | Every contract is standalone — no delegatecall, no Diamond, no UUPS |
| Replay protection | ECDSA signatures with `usedSignatures` mapping (ERC721A) |
| Front-running protection | Validate-then-execute pattern on batch operations |

---

## Tech Stack

### Smart Contracts
| Technology | Version | Purpose |
|------------|---------|---------|
| Solidity | 0.8.24 / 0.8.27 | Smart contract language |
| Hardhat | 2.x | Development & testing |
| OpenZeppelin | v5 | Security standards |
| ERC721A (Azuki) | latest | Gas-optimized NFT |
| Slither | latest | Security analysis |

### Frontend
| Technology | Version | Purpose |
|------------|---------|---------|
| React | 18 | UI framework |
| Vite | 6 | Build tool |
| wagmi | v2 | Wallet connection & contract interaction |
| viem | latest | Ethereum utilities |
| @tanstack/react-query | latest | Async state management |

### Infrastructure
| Service | Purpose |
|---------|---------|
| Hetzner VPS | Application hosting |
| Cloudflare | DNS, SSL, DDoS protection |
| Apache | Reverse proxy |
| systemd | Process management |

---

## Deployment

### Setup

```bash
git clone https://github.com/ivanovslavy/GembaTools.git
cd GembaTools
npm install
cp .env.example .env
```

Edit `.env` with your private key, RPC URLs, and block explorer API keys.

### Compile

```bash
npx hardhat compile
```

### Deploy

Deploy the 6 voucher-gated factories + the PersonalWallet factory (testnets only — the script refuses any other
chain id; the swap router is deployed separately by `scripts/deploy-production.js` and has no creation fee):

```bash
OWNER=0x… FEE_RECIPIENT=0x… VOUCHER_SIGNER=<address of the backend voucher key> \
  npx hardhat run scripts/deploy-vouchers.js --network sepolia        # or --network gembatestnet
npx hardhat run scripts/verify-vouchers.js --network sepolia          # Etherscan V2
npx hardhat run scripts/verify-blockscout.js --network gembatestnet   # gembascan (Blockscout)
```

The deploy record is written to `scripts/deployed-vouchers-<network>.json`.

### Supported Networks

**Testnets only.** Nothing is deployed on any mainnet.

| Network | Chain ID | Native coin | What is deployed |
|---------|----------|-------------|------------------|
| Sepolia | 11155111 | ETH | 8 factories (voucher-gated) + GembaSwapRouter (Uniswap V3) + GembaSwapRouterV2 (Uniswap V2) |
| GembaBlockchain Testnet | 821207 | GMB | 8 factories (voucher-gated) + GembaSwapRouterV2 (the chain's Uniswap V2; there is no V3) |

### Deployed Contracts (all verified)

Voucher signer (backend key): `0xcbD92139F15108Dc95590D74dC8A83a4946CE535` · Owner and fee recipient (since 20.11.2026): `0xB0Bf76b7BE2DA59DF1332754701b74b3f4e73225`

| Contract | Sepolia | GembaBlockchain Testnet |
|----------|---------|-------------------------|
| GembaERC20Factory | `0x53eDC1058AF1f2358D3ede976081065b414a0Bba` | `0xf4E91c67665C0e3cd9552BCD39633EDe28691cC6` |
| GembaERC20TaxFactory | `0x1ED31D4aB9FA8f6ca0C53e31e22E2c969CAE9CdB` | `0x5885360baE6e349e5D0B03d20F08dc57b3eaB7AA` |
| GembaERC20AdvancedFactory v2 (28.11.2026) | `0x95bc7f2670e817DB52181Bc0aca597a48639b42b` | `0x2a9ecEf31841Aa08Bd85Fb2c3D519885ED20d6d9` |
| GembaERC721Factory | `0x43e5c8a2703774fe1FD29E7814513723078A7567` | `0x81391720828956D533df4F7C3B764b36d1889666` |
| GembaERC721AFactory | `0x186981c897D5F395a0B376Cb9752ffEb1c73880a` | `0x8855E0c69F4461FE0dE577eA443dad5c1dBbA465` |
| GembaERC1155Factory (28.11.2026) | `0xc0FB05cF51AeEcE442AE45c3C7636Cc09035347E` | `0xD79D6FbD917e3cE54C28a10e56c924E0E6e35442` |
| GembaPersonalWalletFactory | `0x72b1fdf87c995757FAa490A3F77c6CDEC67bDB70` | `0x5F10c9385b5620ed8FDAFD08c8e4BbD86D3DF0ce` |
| GembaSwapRouter (30 bp, price limit must be 0 — 28.11.2026) | `0x120542336a928eC5A429919bDbA9D615E6d76B95` | `0x316ECf454fC85875B070D1c63d03F40D0946fc74` (on our Uniswap V3, see below) |
| GembaRocketFactory (18.11.2026) | `0x255D8ec901C01Ecf2193ADF8e8ab51dA5F265bf9` | `0x71Db662b9B0489B382C5fA82Ed211e2E662F385C` |
| GembaSwapRouterV2 (18.11.2026, 30 bp) | `0x6Dd6D546b75b5146C1e4D9fBd436892B6DEbA7FE` | `0x3b540321147dD267FA178Cb6bffA5E80E3CD9218` |

### Uniswap V3 on GembaBlockchain testnet (28.11.2026)

GembaBlockchain had only Uniswap V2. It now has the **official Uniswap V3** — the bytecode from npm (`@uniswap/v3-core` 1.0.1,
`@uniswap/v3-periphery` 1.4.4, `@uniswap/swap-router-contracts` 1.3.1; pool init code hash `0xe34f…8b54`, so every Uniswap
library computes the right pool addresses), deployed by `scripts/deploy-uniswap-v3-gemba.js` and verified on gembascan
from Uniswap's sources (`scripts/verify-uniswap-v3-gemba.js`, compiled bytecode == on-chain) — plus our `GembaSwapRouter`
on top, exactly as on Sepolia. Record: `scripts/deployed-uniswap-v3-gembatestnet.json`. Owner of the factory and of
GembaSwapRouter: `0xB0Bf…e73225`. Fee tiers 0.01 / 0.05 / 0.3 / 1 %.

| contract | GembaBlockchain testnet |
|---|---|
| UniswapV3Factory | `0x6B10501aAe5decA1EaC80BA2e0028cEcdeA217B6` |
| NonfungiblePositionManager | `0x90EfBf15F047b2652715D6D3d3fb17111382C8B7` |
| SwapRouter02 | `0x40BC6E83abA6Cc3548FE68932F4c09016257C32C` |
| QuoterV2 | `0x8af7146e7BE7Fa53faaF70235D409417e5A686A5` |
| TickLens | `0xC71d6eEFAD767457126b1fE147ee4881FE9C19C4` |
| NonfungibleTokenPositionDescriptor (label GMB) | `0xb1519B038F0D49f88251cc42B49c701Df44E892B` |
| NFTDescriptor (library) | `0xdA339772dC5Ae5C178875f62a927082816170B74` |
| **GembaSwapRouter** (30 bp, price limit must be 0) | `0x316ECf454fC85875B070D1c63d03F40D0946fc74` |
| WGMB (wrapped native) | `0x4A74DB9c9cE285960d01B53a626945DDd100e8d8` |

Notes: the chain's Uniswap V2 is another build (different pair init code hash), so **SwapRouter02's V2 functions cannot
reach its pairs** — V2 trades go through the chain's own V2 router / GembaSwapRouterV2. Public-node gas estimates under-count
V3's nested cold writes here (a first swap and a `decreaseLiquidity` ran out of gas at the plain estimate): send with
max(estimate × 2, 800 000). GembaBlockchain bills at least half the gas limit. E2E: `scripts/e2e-uniswap-v3-gemba.js`
(fork and LIVE, 8/8: pools at the official CREATE2 address, a position with its NFT, QuoterV2 == the swap's output, the
0.3 % fee exact, a non-zero price limit refused, liquidity removed).

The 28.11.2026 contracts fix the review of 26.11.2026 (Advanced H1/H2, ERC1155 F2, V3 router M-1) — see the last addendum of
[`SECURITY-AUDIT.md`](SECURITY-AUDIT.md); records in `scripts/deployed-audit-fix-<network>.json`. The factories they replace had created no tokens.

Uniswap V2 venue — Sepolia: factory `0xF62c03E08ada871A0bEb309762E260a7a6a880E6`, router `0xeE567Fe1712Faf6149d80dA1E6934E354124CfE3`,
WETH `0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14` · GembaBlockchain testnet: factory `0x15752A99d2e06d001F5d228AA158EbD687276DB4`,
router `0x49Da581bf5C09aE24312574D4835d416EE5eEfd5`, WGMB `0x4A74DB9c9cE285960d01B53a626945DDd100e8d8`. Deployed with
`scripts/deploy-rocket-v2.js` (records in `scripts/deployed-rocket-v2-<network>.json`); Sepolia verified on Etherscan,
GembaBlockchain on gembascan (`VERIFY_FILE=… scripts/verify-blockscout.js`).

---

## Revenue Model

| Source | Type | Description |
|--------|------|-------------|
| Contract creation | One-time | €29–€199 per contract (EUR via GembaPay, or the same price in the network's coin) |
| Swap platform fee | Recurring | 0.3% of every swap volume — V3 and V2 routers alike |
| Presale & Gallery | Viral | Free — drives platform adoption and brand exposure via embed widgets |

---

## Project Structure

```
GembaTools/
├── contracts/
│   ├── GembaERC20.sol                 # Standard ERC20
│   ├── GembaERC20Factory.sol
│   ├── GembaERC20Tax.sol              # ERC20 with immutable tax
│   ├── GembaERC20TaxFactory.sol
│   ├── GembaERC20Advanced.sol         # ERC20 with tax + presale + anti-bot
│   ├── GembaERC20AdvancedFactory.sol
│   ├── GembaERC721.sol                # NFT collection
│   ├── GembaERC721Factory.sol
│   ├── GembatoolsAdvancedNFT.sol      # Gas-optimized NFT (ERC721A)
│   ├── GembaERC721AFactory.sol
│   ├── GembaERC1155.sol               # Multi-token collection
│   ├── GembaERC1155Factory.sol
│   └── GembaSwapRouter.sol            # DEX swap with platform fee
├── scripts/
│   └── deploy.js                      # Deploy all contracts
├── deployed/                          # Deployment records
├── abi/                               # Exported ABIs
├── hardhat.config.js
├── .env.example
├── LICENSE
└── README.md
```

---

## Competitors

| Platform | Token Types | Swap/DEX | Presale Platform | NFT Gallery | Verified | Non-Proxy | Price |
|----------|-------------|----------|-----------------|-------------|----------|-----------|-------|
| **Gemba Tools** | 7 types | ✅ Uniswap V3 | ✅ Page + Embed | ✅ + Embed | ✅ | ✅ | €29–€199 |
| Bedrocktools | 3 types | ❌ | ❌ | ❌ | ✅ | ❌ (proxy) | 0.02–0.05 ETH |
| SmartContracts.tools | 2 types | ❌ | ❌ | ❌ | ✅ | ✅ | 0.01–0.03 ETH |
| Bitbond TokenTool | 4 types | ❌ | ❌ | ❌ | ✅ | ❌ | Subscription |
| PinkSale | 1 type | ❌ | ✅ (centralized) | ❌ | ❌ | ❌ | 1-2% fee |

---

## Links

| Resource | URL |
|----------|-----|
| Platform | [gembatools.io](https://gembatools.io) |
| GitHub | [github.com/ivanovslavy/GembaTools](https://github.com/ivanovslavy/GembaTools) |
| Company | [gembait.com](https://gembait.com) |
| Contact | contacts@gembait.com |

---

## License

MIT License — Copyright (c) 2025-2026 GEMBA EOOD

**Built by [GEMBA EOOD](https://gembait.com) — Blockchain Technology Studio, Varna, Bulgaria**
