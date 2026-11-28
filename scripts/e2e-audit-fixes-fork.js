// E2E of the 28.11.2026 audit fixes on a FORK of a live testnet, against the real venue (Uniswap V2 + V3 on Sepolia,
// the Gemba V2 on GembaChain) and our live GembaSwapRouterV2. Reads the factories from the record that
// deploy-audit-fixes.js wrote (REC=...). On the fork only, the factory owner is impersonated to point the voucher
// signer at a local test key, so vouchers can be signed here; nothing of this touches the live chain.
//
//   npx hardhat node --fork <rpc>             (in another shell)
//   REC=scripts/deployed-audit-fix-rehearsal-sepolia.json NET_AS=sepolia npx hardhat run scripts/e2e-audit-fixes-fork.js --network localhost
const { ethers, network } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");
const path = require("path");

const OWNER = "0xB0Bf76b7BE2DA59DF1332754701b74b3f4e73225";
const VENUE = {
  sepolia: { v2Router: "0xeE567Fe1712Faf6149d80dA1E6934E354124CfE3", gembaV2: "0x6Dd6D546b75b5146C1e4D9fBd436892B6DEbA7FE",
    usdc: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238" },
  gembatestnet: { v2Router: "0x49Da581bf5C09aE24312574D4835d416EE5eEfd5", gembaV2: "0x3b540321147dD267FA178Cb6bffA5E80E3CD9218" },
};
const E = (x) => ethers.parseEther(String(x));
const DL = 9_999_999_999n;
const V2R = ["function addLiquidityETH(address,uint,uint,uint,address,uint) payable returns (uint,uint,uint)",
  "function swapExactETHForTokensSupportingFeeOnTransferTokens(uint,address[],address,uint) payable",
  "function swapExactTokensForETHSupportingFeeOnTransferTokens(uint,uint,address[],address,uint)", "function WETH() view returns (address)"];
const GR2 = ["function swapETHForTokens(address,uint256,uint256) payable returns (uint256)",
  "function swapTokensForETH(address,uint256,uint256,uint256) returns (uint256)"];

let n = 0;
const ok = (m) => console.log(`  ok ${++n} ${m}`);
const must = async (p, m) => { try { await p; } catch (e) { return ok(`${m} → refused (${(e.shortMessage || e.message).slice(0, 70)})`); } throw new Error(`NOT refused: ${m}`); };

async function main() {
  const netName = process.env.NET_AS;
  const rec = require(path.resolve(process.env.REC));
  const v = VENUE[netName];
  const [, creator, buyer, buyer2, voucherKey] = await ethers.getSigners();
  for (const a of [creator, buyer, buyer2]) await network.provider.send("hardhat_setBalance", [a.address, "0x56BC75E2D63100000"]); // 100
  await network.provider.send("hardhat_impersonateAccount", [OWNER]);
  await network.provider.send("hardhat_setBalance", [OWNER, "0x56BC75E2D63100000"]);
  const owner = await ethers.getSigner(OWNER);

  const sign = async (f, who) => {
    const vch = { orderId: ethers.hexlify(ethers.randomBytes(32)), feeWei: 0n, expiresAt: BigInt((await time.latest()) + 3600) };
    const domain = { name: "GembaTools", version: "1", chainId: (await ethers.provider.getNetwork()).chainId, verifyingContract: await f.getAddress() };
    const types = { CreateVoucher: [{ name: "creator", type: "address" }, { name: "contractType", type: "uint8" }, { name: "orderId", type: "bytes32" },
      { name: "feeWei", type: "uint256" }, { name: "expiresAt", type: "uint64" }] };
    const sig = await voucherKey.signTypedData(domain, types, { creator: who.address, contractType: Number(await f.CONTRACT_TYPE()), ...vch });
    return [vch, sig];
  };

  // ── Advanced v2 ──
  const F = await ethers.getContractAt("GembaERC20AdvancedFactory", rec.contracts.erc20advanced.address);
  await (await F.connect(owner).setVoucherSigner(voucherKey.address)).wait();
  const p = { name: "Fork Guard", symbol: "FGD", decimals: 18, totalSupply: 1_000_000n, presaleAmount: 100_000n, taxReceiver: creator.address,
    buyTax: 100, sellTax: 100, transferTax: 0, taxOnBuy: true, taxOnSell: true, taxOnTransfer: false,
    antiBotDuration: 300, antiBotMaxWalletBps: 200, antiBotSellBurnBps: 3000 };
  const addr = await F.connect(creator).createToken.staticCall(p, ...(await sign(F, creator)));
  await (await F.connect(creator).createToken(p, ...(await sign(F, creator)))).wait();
  const t = await ethers.getContractAt("GembaERC20Advanced", addr);
  const r2 = new ethers.Contract(v.v2Router, V2R, creator);
  const weth = await r2.WETH();
  const v2f = await ethers.getContractAt(["function getPair(address,address) view returns (address)"], await F.v2Factory());
  if ((await t.mainPair()) !== (await v2f.getPair(addr, weth)) || !(await t.isDexPair(await t.mainPair()))) throw new Error("pool not created/registered");
  ok(`token ${addr} created through the live factory; its V2 pool ${await t.mainPair()} exists and is registered`);
  if (t.interface.getFunction("setBanned") || t.interface.getFunction("startAntiBot")) throw new Error("ban / old anti-bot still there");
  ok("no ban list, no owner-started anti-bot");

  // presale before trading, then a non-owner may not seed the pool
  await (await t.connect(creator).openPresale(E(100_000), E(100_000), E(100_000))).wait();
  await (await t.connect(buyer2).buyPresale({ value: E(0.5) })).wait();
  ok(`presale: 0.5 ETH → ${ethers.formatEther(await t.balanceOf(buyer2.address))} tokens, no anti-bot limit`);
  await (await t.connect(buyer2).approve(v.v2Router, E(1000))).wait();
  await must(r2.connect(buyer2).addLiquidityETH(addr, E(1000), 0, 0, buyer2.address, DL, { value: E(0.01) }), "a presale buyer seeding the pool before the owner");

  // the owner's liquidity opens trading and starts the guard
  await (await t.connect(creator).approve(v.v2Router, E(400_000))).wait();
  await (await r2.addLiquidityETH(addr, E(400_000), 0, 0, creator.address, DL, { value: E(10) })).wait();
  if (!(await t.isAntiBotActive())) throw new Error("guard not active after the owner's liquidity");
  ok(`owner's liquidity → trading open, guard until ${new Date(Number(await t.antiBotEndsAt()) * 1000).toISOString()}`);

  // buys through our live GembaSwapRouterV2 and the plain V2 router
  const g2 = new ethers.Contract(v.gembaV2, GR2, buyer);
  await must(g2.swapETHForTokens(addr, 0, DL, { value: E(0.8) }), "a buy above 2 % through GembaSwapRouterV2");
  await (await g2.swapETHForTokens(addr, 0, DL, { value: E(0.2) })).wait();
  const got = await t.balanceOf(buyer.address);
  if (got === 0n || got > E(20_000)) throw new Error(`buy result ${got}`);
  ok(`a buy below the limit → ${ethers.formatEther(got)} tokens (≤ 20 000)`);
  const s0 = await t.totalSupply();
  await (await t.connect(buyer).approve(v.gembaV2, got)).wait();
  await (await g2.swapTokensForETH(addr, got, 0, DL)).wait();
  const burned = s0 - (await t.totalSupply());
  if (burned !== (got * 3000n) / 10000n) throw new Error(`burned ${burned}`);
  ok(`a sell in the window goes through; exactly 30 % burned (${ethers.formatEther(burned)})`);

  await time.increase(301);
  await (await g2.swapETHForTokens(addr, 0, DL, { value: E(2) })).wait();
  const big = await t.balanceOf(buyer.address);
  if (big <= E(20_000)) throw new Error("still capped after the window");
  const s1 = await t.totalSupply();
  await (await t.connect(buyer).approve(v.gembaV2, big)).wait();
  await (await g2.swapTokensForETH(addr, big, 0, DL)).wait();
  if ((await t.totalSupply()) !== s1) throw new Error("burned after the window");
  ok(`after 5 min: ${ethers.formatEther(big)} bought (no limit), sold with nothing burned`);
  await (await t.connect(creator).renounceOwnership()).wait();
  ok("owner can renounce after trading opened");

  // ── ERC1155 ──
  const M = await ethers.getContractAt("GembaERC1155Factory", rec.contracts.erc1155.address);
  await (await M.connect(owner).setVoucherSigner(voucherKey.address)).wait();
  const cp = { name: "Fork 1155", symbol: "F55", numberOfIds: 3n, supplyPerToken: 100n, uri: "ipfs://x/", contractURI: "ipfs://c",
    royaltyReceiver: creator.address, royaltyFee: 500 };
  let caddr;
  try { caddr = await M.connect(creator).createToken.staticCall(cp, ...(await sign(M, creator))); }
  catch (e) { throw new Error(`1155 createToken shape: ${e.shortMessage || e.message}`); }
  await (await M.connect(creator).createToken(cp, ...(await sign(M, creator)))).wait();
  const c = await ethers.getContractAt("GembaERC1155", caddr);
  await must(c.connect(creator).mintBatch(creator.address, [1, 1, 1], [100, 100, 100]), "ERC1155 mintBatch [1,1,1]×100 with cap 100");
  await (await c.connect(creator).mintBatch(creator.address, [1, 1, 2], [60, 40, 100])).wait();
  ok(`ERC1155 ${caddr}: batch exactly at the cap mints (id 1 = ${await c["totalSupply(uint256)"](1)})`);

  // ── V3 router (Sepolia) ──
  if (rec.contracts.swapRouter) {
    const R = await ethers.getContractAt("GembaSwapRouter", rec.contracts.swapRouter.address, buyer);
    await must(R.swapETHForTokens(v.usdc, 3000, 1, 1n << 100n, DL, { value: E(1) }), "V3 swap with a non-zero price limit");
    const usdc = await ethers.getContractAt(["function balanceOf(address) view returns (uint256)"], v.usdc);
    const b0 = await usdc.balanceOf(buyer.address);
    await (await R.swapETHForTokens(v.usdc, 3000, 1, 0, DL, { value: E(0.01) })).wait();
    ok(`V3 swap with limit 0 fills on the real Sepolia WETH/USDC pool → ${(await usdc.balanceOf(buyer.address)) - b0} USDC units`);
  }
  console.log(`E2E FORK (${netName}) PASSED — ${n} checks`);
}
main().catch((e) => { console.error("E2E FAILED:", e.shortMessage || e.message); process.exit(1); });
