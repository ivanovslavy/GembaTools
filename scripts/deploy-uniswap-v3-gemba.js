// Uniswap V3 on GembaBlockchain testnet (821207) — the OFFICIAL bytecode from npm (@uniswap/v3-core 1.0.1,
// @uniswap/v3-periphery 1.4.4, @uniswap/swap-router-contracts 1.3.1; BUSL expired 2023 → GPL), so the pool init code
// hash is the official 0xe34f…8b54 every Uniswap library computes pool addresses with — plus our GembaSwapRouter on top,
// exactly as on Sepolia (30 bp, sqrtPriceLimitX96 must be 0, owner/fee recipient 0xB0Bf…).
//
//   SIGNER=deployer GEMBATESTNET_RPC_URL=https://rpc2.gembascan.io npx hardhat run scripts/deploy-uniswap-v3-gemba.js --network gembatestnet
//   NET_AS=gembatestnet SIGNER=deployer npx hardhat run … --network localhost     (rehearsal on a fork)
//
// Deploys: UniswapV3Factory (+ fee tier 0.01 % / spacing 1, as on mainnet), NFTDescriptor (library) →
// NonfungibleTokenPositionDescriptor (label "GMB"), NonfungiblePositionManager, QuoterV2, TickLens, SwapRouter02,
// GembaSwapRouter. Ownership of the factory and of GembaSwapRouter goes to OWNER at the end.
// ⚠ GembaBlockchain's Uniswap V2 is NOT the official bytecode (other pair init code hash), so SwapRouter02's V2 functions
// cannot find its pairs — only its V3 functions are used here; V2 goes through the chain's own V2 router.
// Idempotent (record file + a minute of patience for "no code"); the key is read in-process and never printed.
const { ethers, network } = require("hardhat");
const fs = require("fs");
const path = require("path");

const OWNER = "0xB0Bf76b7BE2DA59DF1332754701b74b3f4e73225";
const WGMB = "0x4A74DB9c9cE285960d01B53a626945DDd100e8d8";
const V2_FACTORY = "0x15752A99d2e06d001F5d228AA158EbD687276DB4";
const POOL_INIT_CODE_HASH = "0xe34f199b19b2b4f47f68442619d555527d244f78a3297ea89325f843f87b8b54";
const A = (p) => require(p);
const ART = {
  factory: A("@uniswap/v3-core/artifacts/contracts/UniswapV3Factory.sol/UniswapV3Factory.json"),
  pool: A("@uniswap/v3-core/artifacts/contracts/UniswapV3Pool.sol/UniswapV3Pool.json"),
  nftDescriptorLib: A("@uniswap/v3-periphery/artifacts/contracts/libraries/NFTDescriptor.sol/NFTDescriptor.json"),
  descriptor: A("@uniswap/v3-periphery/artifacts/contracts/NonfungibleTokenPositionDescriptor.sol/NonfungibleTokenPositionDescriptor.json"),
  npm: A("@uniswap/v3-periphery/artifacts/contracts/NonfungiblePositionManager.sol/NonfungiblePositionManager.json"),
  quoterV2: A("@uniswap/v3-periphery/artifacts/contracts/lens/QuoterV2.sol/QuoterV2.json"),
  tickLens: A("@uniswap/v3-periphery/artifacts/contracts/lens/TickLens.sol/TickLens.json"),
  swapRouter02: A("@uniswap/swap-router-contracts/artifacts/contracts/SwapRouter02.sol/SwapRouter02.json"),
};

/** Put a deployed library address into a bytecode at its link references. */
function link(art, libs) {
  let bc = art.bytecode.replace(/^0x/, "");
  for (const [file, names] of Object.entries(art.linkReferences || {})) {
    for (const [name, refs] of Object.entries(names)) {
      const addr = libs[name]; if (!addr) throw new Error(`no address for library ${file}:${name}`);
      for (const { start, length } of refs) bc = bc.slice(0, start * 2) + addr.toLowerCase().replace(/^0x/, "") + bc.slice((start + length) * 2);
    }
  }
  return "0x" + bc;
}

async function main() {
  const netName = process.env.NET_AS || network.name;
  if (netName !== "gembatestnet") throw new Error("this script is for gembatestnet (821207) only");
  if (ethers.keccak256(ART.pool.bytecode) !== POOL_INIT_CODE_HASH) throw new Error("pool bytecode is not the official one");
  const s = new ethers.NonceManager((await ethers.getSigners())[0]);
  const from = await s.getAddress();
  console.log(`network ${network.name} as ${netName} · signer ${from} · balance ${ethers.formatEther(await ethers.provider.getBalance(from))}`);
  for (const a of [WGMB, V2_FACTORY]) if ((await ethers.provider.getCode(a)) === "0x") throw new Error(`${a} has no code`);

  const file = path.join(__dirname, `deployed-uniswap-v3-${process.env.NET_AS ? "rehearsal-" : ""}gembatestnet.json`);
  const rec = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8"))
    : { network: "gembatestnet", chainId: 821207, owner: OWNER, wrappedNative: WGMB, v2Factory: V2_FACTORY, poolInitCodeHash: POOL_INIT_CODE_HASH,
        packages: { "@uniswap/v3-core": "1.0.1", "@uniswap/v3-periphery": "1.4.4", "@uniswap/swap-router-contracts": "1.3.1" }, contracts: {} };
  const save = () => fs.writeFileSync(file, JSON.stringify(rec, null, 2) + "\n");
  const codeAt = async (a, tries = 12) => {
    for (let i = 0; i < tries; i++) { if ((await ethers.provider.getCode(a)) !== "0x") return true; await new Promise((r) => setTimeout(r, 5000)); }
    return false;
  };
  const deploy = async (key, abi, bytecode, args = [], source = null) => {
    const have = rec.contracts[key];
    if (have) {
      if (await codeAt(have.address)) { console.log(`= ${key} already at ${have.address}`); return have.address; }
      throw new Error(`${key} is in the record (${have.address}) but has no code after a minute — check by hand`);
    }
    const c = await new ethers.ContractFactory(abi, bytecode, s).deploy(...args);
    const rc = await c.deploymentTransaction().wait();
    rec.contracts[key] = { address: await c.getAddress(), args: args.map((a) => (typeof a === "bigint" ? a.toString() : a)),
      tx: rc.hash, block: rc.blockNumber, ...(source ? { source } : {}) };
    save();
    console.log(`✅ ${key} → ${rec.contracts[key].address} (gas ${rc.gasUsed})`);
    await codeAt(rec.contracts[key].address);
    return rec.contracts[key].address;
  };

  const factory = await deploy("UniswapV3Factory", ART.factory.abi, ART.factory.bytecode, [], "@uniswap/v3-core@1.0.1");
  const F = new ethers.Contract(factory, ART.factory.abi, s);
  if ((await F.feeAmountTickSpacing(100)) === 0n) { await (await F.enableFeeAmount(100, 1)).wait(); console.log("   fee tier 0.01 % (tick spacing 1) enabled"); }
  const lib = await deploy("NFTDescriptor", ART.nftDescriptorLib.abi, ART.nftDescriptorLib.bytecode, [], "@uniswap/v3-periphery@1.4.4");
  const descriptor = await deploy("NonfungibleTokenPositionDescriptor", ART.descriptor.abi, link(ART.descriptor, { NFTDescriptor: lib }),
    [WGMB, ethers.encodeBytes32String("GMB")], "@uniswap/v3-periphery@1.4.4");
  const npm = await deploy("NonfungiblePositionManager", ART.npm.abi, ART.npm.bytecode, [factory, WGMB, descriptor], "@uniswap/v3-periphery@1.4.4");
  const quoter = await deploy("QuoterV2", ART.quoterV2.abi, ART.quoterV2.bytecode, [factory, WGMB], "@uniswap/v3-periphery@1.4.4");
  const tickLens = await deploy("TickLens", ART.tickLens.abi, ART.tickLens.bytecode, [], "@uniswap/v3-periphery@1.4.4");
  const router02 = await deploy("SwapRouter02", ART.swapRouter02.abi, ART.swapRouter02.bytecode, [V2_FACTORY, factory, npm, WGMB], "@uniswap/swap-router-contracts@1.3.1");
  const G = await ethers.getContractFactory("GembaSwapRouter", s);
  const gemba = await deploy("GembaSwapRouter", G.interface.formatJson ? JSON.parse(G.interface.formatJson()) : G.interface.fragments,
    G.bytecode, [router02, WGMB, OWNER, 30n], "GembaTools contracts/GembaSwapRouter.sol");

  // hand over ownership
  const R = await ethers.getContractAt("GembaSwapRouter", gemba, s);
  if ((await R.owner()).toLowerCase() !== OWNER.toLowerCase()) { await (await R.transferOwnership(OWNER)).wait(); console.log(`   GembaSwapRouter owner → ${OWNER}`); }
  if ((await F.owner()).toLowerCase() !== OWNER.toLowerCase()) { await (await F.setOwner(OWNER)).wait(); console.log(`   UniswapV3Factory owner → ${OWNER}`); }

  // on-chain checks
  const checks = [];
  const eq = (l, g, w) => checks.push([l, String(g).toLowerCase(), String(w).toLowerCase()]);
  for (const [fee, sp] of [[100, 1], [500, 10], [3000, 60], [10000, 200]]) eq(`factory.tickSpacing(${fee})`, await F.feeAmountTickSpacing(fee), sp);
  eq("factory.owner", await F.owner(), OWNER);
  const N = new ethers.Contract(npm, ART.npm.abi, ethers.provider);
  eq("npm.factory", await N.factory(), factory); eq("npm.WETH9", await N.WETH9(), WGMB);
  const Q = new ethers.Contract(quoter, ART.quoterV2.abi, ethers.provider);
  eq("quoter.factory", await Q.factory(), factory); eq("quoter.WETH9", await Q.WETH9(), WGMB);
  const S2 = new ethers.Contract(router02, ART.swapRouter02.abi, ethers.provider);
  eq("router02.factory", await S2.factory(), factory); eq("router02.positionManager", await S2.positionManager(), npm); eq("router02.WETH9", await S2.WETH9(), WGMB);
  eq("gemba.owner", await R.owner(), OWNER); eq("gemba.feeRecipient", await R.feeRecipient(), OWNER);
  eq("gemba.uniswapRouter", await R.uniswapRouter(), router02); eq("gemba.WETH9", await R.WETH9(), WGMB); eq("gemba.platformFee", await R.platformFee(), 30);
  const D = new ethers.Contract(descriptor, ART.descriptor.abi, ethers.provider);
  eq("descriptor.nativeCurrencyLabel", await D.nativeCurrencyLabel(), "GMB");
  for (const [l, g, w] of checks) console.log(`   ${g === w ? "ok " : "BAD"} ${l} = ${g}${g === w ? "" : ` (want ${w})`}`);
  const bad = checks.filter(([, g, w]) => g !== w);
  if (bad.length) throw new Error(`${bad.length} on-chain check(s) failed`);
  rec.checkedAt = new Date().toISOString(); rec.checks = checks.length; save();
  console.log(`${checks.length}/${checks.length} checks ok · ${path.basename(file)} · tickLens ${tickLens}`);
}
main().catch((e) => { console.error(e.shortMessage || e.message); process.exitCode = 1; });
