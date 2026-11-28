// E2E of Uniswap V3 + GembaSwapRouter on GembaBlockchain testnet — on a fork (REC=rehearsal record) or LIVE (REC=the live
// record, LIVE=1: a throw-away key derived from the deployer key + run id is funded with a few GMB and swept back at the end).
// A plain GembaERC20 (the product's own contract) is paired with WGMB:
//   pools at 0.01 % and 0.3 % created through the position manager (pool address == the official CREATE2 formula),
//   a full-range position minted (its NFT has a tokenURI), QuoterV2 quotes, GembaSwapRouter GMB → token and back with the
//   0.3 % platform fee exact and the output == the quoter's, a non-zero price limit refused, liquidity removed and collected.
//   REC=scripts/deployed-uniswap-v3-rehearsal-gembatestnet.json npx hardhat run scripts/e2e-uniswap-v3-gemba.js --network localhost
//   LIVE=1 REC=scripts/deployed-uniswap-v3-gembatestnet.json GEMBATESTNET_RPC_URL=https://rpc2.gembascan.io npx hardhat run scripts/e2e-uniswap-v3-gemba.js --network gembatestnet
const { ethers } = require("hardhat");
const path = require("path");

const OWNER = "0xB0Bf76b7BE2DA59DF1332754701b74b3f4e73225";
const WGMB = "0x4A74DB9c9cE285960d01B53a626945DDd100e8d8";
const INIT = "0xe34f199b19b2b4f47f68442619d555527d244f78a3297ea89325f843f87b8b54";
const E = (x) => ethers.parseEther(String(x));
const NPM = ["function createAndInitializePoolIfNecessary(address,address,uint24,uint160) payable returns (address)",
  "function mint((address token0,address token1,uint24 fee,int24 tickLower,int24 tickUpper,uint256 amount0Desired,uint256 amount1Desired,uint256 amount0Min,uint256 amount1Min,address recipient,uint256 deadline)) payable returns (uint256 tokenId,uint128 liquidity,uint256 amount0,uint256 amount1)",
  "function positions(uint256) view returns (uint96,address,address,address,uint24,int24,int24,uint128,uint256,uint256,uint128,uint128)",
  "function decreaseLiquidity((uint256 tokenId,uint128 liquidity,uint256 amount0Min,uint256 amount1Min,uint256 deadline)) payable returns (uint256,uint256)",
  "function collect((uint256 tokenId,address recipient,uint128 amount0Max,uint128 amount1Max)) payable returns (uint256,uint256)",
  "function burn(uint256) payable", "function tokenURI(uint256) view returns (string)",
  "event IncreaseLiquidity(uint256 indexed tokenId, uint128 liquidity, uint256 amount0, uint256 amount1)"];
const QUOTER = ["function quoteExactInputSingle((address tokenIn,address tokenOut,uint256 amountIn,uint24 fee,uint160 sqrtPriceLimitX96)) returns (uint256 amountOut,uint160,uint32,uint256)"];
const FACTORY = ["function getPool(address,address,uint24) view returns (address)"];
const WETH = ["function deposit() payable", "function approve(address,uint256) returns (bool)", "function balanceOf(address) view returns (uint256)", "function withdraw(uint256)"];

let n = 0;
const ok = (m) => console.log(`  ok ${++n} ${m}`);
const DL = () => BigInt(Math.floor(Date.now() / 1000) + 3600);
// gas = max(estimate × 2, 800 000), as the app does: the first swap in a fresh V3 pool on GembaBlockchain ran out of gas
// inside the pool at the plain estimate (28.11.2026, 199 857 of 203 559)
const padded = async (fn, args, ov = {}) => { const g = (await fn.estimateGas(...args, ov)) * 2n; return { ...ov, gasLimit: g > 800_000n ? g : 800_000n }; };

async function main() {
  const rec = require(path.resolve(process.env.REC));
  const c = Object.fromEntries(Object.entries(rec.contracts).map(([k, v]) => [k, v.address]));
  const p = ethers.provider;
  let me, funder;
  if (process.env.LIVE) {
    funder = new ethers.NonceManager((await ethers.getSigners())[0]);
    const base = (await ethers.getSigners())[0];
    // DERIVED from the funder's key + a run id (not random): a run that dies half-way can be rebuilt with RUN=<id>
    // (28.11.2026: two runs with random keys left positions #1 and #2 — ~6 test GMB — unrecoverable)
    const run = process.env.RUN || String(Date.now());
    const fw = require("fs").readFileSync(require("path").join(__dirname, "..", ".env"), "utf8").match(/^DEPLOYER_PRIVATE_KEY=(?:")?((?:0x)?[0-9a-fA-F]{64})/m)[1];
    const pk = ethers.keccak256(ethers.concat([fw.startsWith("0x") ? fw : "0x" + fw, ethers.toUtf8Bytes(`gembatools-v3-e2e|${run}`)]));
    me = new ethers.NonceManager(new ethers.Wallet(pk, p));
    console.log(`run ${run} (rebuild the key with RUN=${run})`);
    await (await funder.sendTransaction({ to: await me.getAddress(), value: E(8) })).wait();
    console.log(`live · throw-away ${await me.getAddress()} funded with 8 GMB by ${await base.getAddress()}`);
  } else {
    me = new ethers.NonceManager((await ethers.getSigners())[1]);
  }
  const addr = await me.getAddress();
  try {
    // a plain GembaERC20 — the product's own token contract
    const T = await ethers.getContractFactory("GembaERC20", me);
    const token = await (await T.deploy("GembaTools V3 E2E", "GV3E", 18, 1_000_000n, addr)).waitForDeployment();
    const t = await token.getAddress();
    const tk = await ethers.getContractAt("GembaERC20", t, me);
    const [t0, t1] = t.toLowerCase() < WGMB.toLowerCase() ? [t, WGMB] : [WGMB, t];
    ok(`token ${t} (${ethers.formatEther(await tk.balanceOf(addr))} GV3E)`);

    const npm = new ethers.Contract(c.NonfungiblePositionManager, NPM, me);
    const f = new ethers.Contract(c.UniswapV3Factory, FACTORY, p);
    // price: 1 GMB = 10 000 GV3E → sqrtPriceX96 of token1/token0
    const ratio = t0 === WGMB ? 10_000 : 1 / 10_000;
    const sqrtP = BigInt(Math.floor(Math.sqrt(ratio) * 2 ** 48)) * (1n << 48n);
    for (const fee of [100, 3000]) {
      await (await npm.createAndInitializePoolIfNecessary(t0, t1, fee, sqrtP)).wait();
      const pool = await f.getPool(t0, t1, fee);
      const expected = ethers.getCreate2Address(c.UniswapV3Factory,
        ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(["address", "address", "uint24"], [t0, t1, fee])), INIT);
      if (pool.toLowerCase() !== expected.toLowerCase()) throw new Error(`pool ${pool} != CREATE2 ${expected}`);
      ok(`pool ${fee / 10000} % ${pool} == the official CREATE2 address`);
    }

    // full-range position at 0.3 %: 3 GMB + 30 000 GV3E
    const w = new ethers.Contract(WGMB, WETH, me);
    await (await w.deposit({ value: E(3) })).wait();
    await (await w.approve(c.NonfungiblePositionManager, E(3))).wait();
    await (await tk.approve(c.NonfungiblePositionManager, E(30_000))).wait();
    const [a0, a1] = t0 === WGMB ? [E(3), E(30_000)] : [E(30_000), E(3)];
    const mp = [{ token0: t0, token1: t1, fee: 3000, tickLower: -887220, tickUpper: 887220,
      amount0Desired: a0, amount1Desired: a1, amount0Min: 0, amount1Min: 0, recipient: addr, deadline: DL() }];
    const rc = await (await npm.mint(...mp, await padded(npm.mint, mp))).wait();
    const ev = rc.logs.map((l) => { try { return npm.interface.parseLog(l); } catch { return null; } }).find((x) => x?.name === "IncreaseLiquidity");
    const id = ev.args.tokenId;
    const uri = await npm.tokenURI(id);
    if (!uri.startsWith("data:application/json;base64,")) throw new Error("tokenURI");
    const meta = JSON.parse(Buffer.from(uri.split(",")[1], "base64").toString());
    ok(`position #${id} minted, liquidity ${ev.args.liquidity}; NFT "${meta.name.slice(0, 60)}…"`);

    // quote, then swap GMB → token through GembaSwapRouter: fee exactly 0.3 %, output == the quote of what reaches Uniswap
    const quoter = new ethers.Contract(c.QuoterV2, QUOTER, p);
    const R = await ethers.getContractAt("GembaSwapRouter", c.GembaSwapRouter, me);
    const amt = E(0.5), fee = (amt * 30n) / 10000n;
    const [quoted] = await quoter.quoteExactInputSingle.staticCall({ tokenIn: WGMB, tokenOut: t, amountIn: amt - fee, fee: 3000, sqrtPriceLimitX96: 0 });
    const fr0 = await p.getBalance(OWNER), b0 = await tk.balanceOf(addr);
    const buyArgs = [t, 3000, (quoted * 99n) / 100n, 0, DL()];
    await (await R.swapETHForTokens(...buyArgs, await padded(R.swapETHForTokens, buyArgs, { value: amt }))).wait();
    const got = (await tk.balanceOf(addr)) - b0;
    const feeGot = (await p.getBalance(OWNER)) - fr0;
    if (feeGot !== fee) throw new Error(`fee ${feeGot} != ${fee}`);
    if (got !== quoted) throw new Error(`out ${got} != quote ${quoted}`);
    ok(`GMB → GV3E via GembaSwapRouter: fee exactly 0.3 % (${ethers.formatEther(fee)} GMB to ${OWNER.slice(0, 8)}…), out ${ethers.formatEther(got)} == QuoterV2`);

    // M-1: a non-zero price limit is refused
    try { await R.swapETHForTokens.staticCall(t, 3000, 0, 1n << 100n, DL(), { value: amt }); throw new Error("NOT refused"); }
    catch (e) { if (/NOT refused/.test(e.message)) throw e; ok("non-zero sqrtPriceLimitX96 refused (\"price limit not supported\")"); }

    // token → GMB: fee taken from the GMB out
    await (await tk.approve(c.GembaSwapRouter, got)).wait();
    const fr1 = await p.getBalance(OWNER);
    const sellArgs = [t, 3000, got, 0, 0, DL()];
    await (await R.swapTokensForETH(...sellArgs, await padded(R.swapTokensForETH, sellArgs))).wait();
    if ((await p.getBalance(OWNER)) <= fr1) throw new Error("no fee on the way back");
    ok(`GV3E → GMB via GembaSwapRouter, fee ${ethers.formatEther((await p.getBalance(OWNER)) - fr1)} GMB`);

    // remove the liquidity, collect, burn the position
    const liq = (await npm.positions(id))[7];
    const dp = [{ tokenId: id, liquidity: liq, amount0Min: 0, amount1Min: 0, deadline: DL() }];
    await (await npm.decreaseLiquidity(...dp, await padded(npm.decreaseLiquidity, dp))).wait();
    const MAX = (1n << 128n) - 1n;
    const cp = [{ tokenId: id, recipient: addr, amount0Max: MAX, amount1Max: MAX }];
    await (await npm.collect(...cp, await padded(npm.collect, cp))).wait();
    await (await npm.burn(id, await padded(npm.burn, [id]))).wait();
    ok(`position #${id} emptied, collected, burned`);
    console.log(`E2E UNISWAP V3 (GembaBlockchain${process.env.LIVE ? ", LIVE" : ", fork"}) PASSED — ${n} checks`);
  } finally {
    if (process.env.LIVE) {   // unwrap and sweep everything back to the funder
      const w = new ethers.Contract(WGMB, WETH, me);
      const wb = await w.balanceOf(addr); if (wb > 0n) await (await w.withdraw(wb)).wait();
      const bal = await p.getBalance(addr); const gp = (await p.getFeeData()).gasPrice * 2n;
      if (bal > gp * 21000n) await (await me.sendTransaction({ to: await funder.getAddress(), value: bal - gp * 21000n, gasLimit: 21000n, gasPrice: gp })).wait();
      console.log(`swept back · throw-away left ${ethers.formatEther(await p.getBalance(addr))} GMB`);
    }
  }
}
main().catch((e) => { console.error("E2E FAILED:", e.shortMessage || e.message); process.exitCode = 1; });
