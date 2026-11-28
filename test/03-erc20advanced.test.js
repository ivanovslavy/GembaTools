const { expect } = require("chai");
const { loadFixture, time } = require("@nomicfoundation/hardhat-network-helpers");
const { ethers } = require("hardhat");
const PairArt = require("@uniswap/v2-core/build/UniswapV2Pair.json");
const { deployAll, createAdvanced, advParams, vx, FEE } = require("./helpers/fixtures");

const E = (x) => ethers.parseEther(String(x));
const DEADLINE = 9_999_999_999n;
const SUPPLY = 1_000_000n;           // whole tokens

const base = (over = {}) => ({
  name: "Adv", symbol: "ADV", decimals: 18, totalSupply: SUPPLY, presaleAmount: 0n,
  taxReceiver: ethers.ZeroAddress, buyTax: 0, sellTax: 0, transferTax: 0,
  taxOnBuy: false, taxOnSell: false, taxOnTransfer: false, ...over,
});
// 5 minutes, 2 % max wallet on buy, 30 % of a sell burned
const GUARD = { antiBotDuration: 300, antiBotMaxWalletBps: 200, antiBotSellBurnBps: 3000 };

/** The owner (alice) adds liquidity through the real Uniswap V2 router: 500 000 tokens + 10 ETH. */
async function addLiquidity(f, t, who = f.alice, tokens = E(500_000), eth = E(10)) {
  await t.connect(who).approve(await f.v2Router.getAddress(), tokens);
  return f.v2Router.connect(who).addLiquidityETH(await t.getAddress(), tokens, 0, 0, who.address, DEADLINE, { value: eth });
}
async function buy(f, t, who, eth) {
  return f.v2Router.connect(who).swapExactETHForTokensSupportingFeeOnTransferTokens(
    0, [await f.v2Weth.getAddress(), await t.getAddress()], who.address, DEADLINE, { value: E(eth) });
}
async function sell(f, t, who, amount) {
  await t.connect(who).approve(await f.v2Router.getAddress(), amount);
  return f.v2Router.connect(who).swapExactTokensForETHSupportingFeeOnTransferTokens(
    amount, 0, [await t.getAddress(), await f.v2Weth.getAddress()], who.address, DEADLINE);
}

describe("GembaERC20Advanced v2", () => {
  // ─────────────────────────────── unchanged behaviour ───────────────────────────────
  it("dex-pair buy/sell tax + transfer tax; owner/excluded exempt; MAX_TAX 5%", async () => {
    const { advancedFactory, alice, bob, carol } = await loadFixture(deployAll);
    const t = await createAdvanced(advancedFactory, alice, base({
      taxReceiver: carol.address, buyTax: 500, sellTax: 500, transferTax: 200,
      taxOnBuy: true, taxOnSell: true, taxOnTransfer: true,
    }));
    const [, , , , , mallory, outsider] = await ethers.getSigners();
    await t.connect(alice).setDexPair(bob.address, true); // an extra registered pair: taxes only, no guard
    await t.connect(alice).transfer(outsider.address, 100_000n);
    expect(await t.balanceOf(outsider.address)).to.equal(100_000n);
    await t.connect(outsider).transfer(mallory.address, 10_000n);
    expect(await t.balanceOf(mallory.address)).to.equal(9_800n);
    await t.connect(outsider).transfer(bob.address, 10_000n);
    expect(await t.balanceOf(bob.address)).to.equal(9_500n);
    await expect(t.connect(alice).setTaxRates(501, 0, 0)).to.be.reverted;
  });

  it("presale: buy respects rate + per-wallet cap; finalize sends ETH + unsold to owner", async () => {
    const { advancedFactory, alice, bob } = await loadFixture(deployAll);
    const t = await createAdvanced(advancedFactory, alice, base({ presaleAmount: 100_000n }));
    await t.connect(alice).openPresale(1000n * 10n ** 18n, E(100_000), E(5000));
    await t.connect(bob).buyPresale({ value: E(2) });
    expect(await t.balanceOf(bob.address)).to.equal(E(2000));
    await expect(t.connect(bob).buyPresale({ value: E(4) })).to.be.reverted;
    await t.connect(alice).closePresale();
    const ownerBefore = await ethers.provider.getBalance(alice.address);
    await t.connect(alice).finalizePresale();
    expect(await ethers.provider.getBalance(alice.address)).to.be.gt(ownerBefore);
  });

  it("finalizePresale returns EVERYTHING unsold, also the part never opened (was locked forever)", async () => {
    const { advancedFactory, alice } = await loadFixture(deployAll);
    const t = await createAdvanced(advancedFactory, alice, base({ presaleAmount: 100_000n }));
    await t.connect(alice).openPresale(E(1000), E(10_000), E(10_000)); // opens only 10 000 of the 100 000
    await t.connect(alice).closePresale();
    await t.connect(alice).finalizePresale();
    expect(await t.balanceOf(await t.getAddress())).to.equal(0n);
    expect(await t.balanceOf(alice.address)).to.equal(E(SUPPLY));
    const t2 = await createAdvanced(advancedFactory, alice, base({ presaleAmount: 100_000n }));
    await t2.connect(alice).finalizePresale(); // never opened
    expect(await t2.balanceOf(await t2.getAddress())).to.equal(0n);
    expect(await t2.balanceOf(alice.address)).to.equal(E(SUPPLY));
  });

  // ─────────────────────────────── H1: no ban list ───────────────────────────────
  it("H1: there is no ban list — setBanned/isBanned and the old anti-bot setters are gone", async () => {
    const { advancedFactory, alice } = await loadFixture(deployAll);
    const t = await createAdvanced(advancedFactory, alice, base(GUARD));
    for (const fn of ["setBanned", "isBanned", "configureAntiBot", "startAntiBot", "lastTxBlock", "antiBotEnabled", "antiBotStartTime"]) {
      expect(t.interface.getFunction(fn), fn).to.equal(null);
    }
    expect(await t.VERSION()).to.equal("2.0.0");
    expect(await advancedFactory.VERSION()).to.equal("2.0.0");
  });

  // ─────────────────────────────── the pool ───────────────────────────────
  it("creates its own V2 pool (token/WETH) at deploy and registers it", async () => {
    const f = await loadFixture(deployAll);
    const t = await createAdvanced(f.advancedFactory, f.alice, base(GUARD));
    const pair = await f.v2Factory.getPair(await t.getAddress(), await f.v2Weth.getAddress());
    expect(pair).to.not.equal(ethers.ZeroAddress);
    expect(await t.mainPair()).to.equal(pair);
    expect(await t.isDexPair(pair)).to.equal(true);
    expect(await t.tradingOpen()).to.equal(false);
    expect(await t.antiBotDuration()).to.equal(300n);
    expect(await t.antiBotMaxWalletBps()).to.equal(200n);
    expect(await t.antiBotSellBurnBps()).to.equal(3000n);
  });

  it("a pool pre-created by someone else for the predicted address does not block the deploy — it is reused", async () => {
    const f = await loadFixture(deployAll);
    const fa = await f.advancedFactory.getAddress();
    const predicted = ethers.getCreateAddress({ from: fa, nonce: await ethers.provider.getTransactionCount(fa) });
    await f.v2Factory.connect(f.mallory).createPair(predicted, await f.v2Weth.getAddress());
    const t = await createAdvanced(f.advancedFactory, f.alice, base(GUARD));
    expect(await t.getAddress()).to.equal(predicted);
    expect(await t.mainPair()).to.equal(await f.v2Factory.getPair(predicted, await f.v2Weth.getAddress()));
  });

  // ─────────────────────────────── trading opens with the owner's liquidity ───────────────────────────────
  it("before the owner's first liquidity nobody else can use the pool; the owner's liquidity opens trading once", async () => {
    const f = await loadFixture(deployAll);
    const t = await createAdvanced(f.advancedFactory, f.alice, base(GUARD));
    await t.connect(f.alice).transfer(f.bob.address, E(1000));
    // bob holds tokens but may not seed the pool (wrong price / start the clock)
    await t.connect(f.bob).approve(await f.v2Router.getAddress(), E(1000));
    await expect(f.v2Router.connect(f.bob).addLiquidityETH(await t.getAddress(), E(1000), 0, 0, f.bob.address, DEADLINE, { value: E(1) }))
      .to.be.reverted;
    await expect(t.connect(f.bob).transfer(await t.mainPair(), 1n)).to.be.revertedWithCustomError(t, "TradingNotOpen");
    await expect(t.connect(f.alice).renounceOwnership()).to.be.revertedWithCustomError(t, "RenounceBeforeTradingOpen");

    const tx = await addLiquidity(f, t);
    const ts = (await ethers.provider.getBlock((await tx.wait()).blockNumber)).timestamp;
    await expect(tx).to.emit(t, "TradingOpened").withArgs(ts, ts + 300);
    expect(await t.tradingOpenedAt()).to.equal(BigInt(ts));
    expect(await t.isAntiBotActive()).to.equal(true);

    // a second liquidity add later does NOT restart the clock
    await time.increase(100);
    await addLiquidity(f, t, f.alice, E(1000), E(0.02));
    expect(await t.tradingOpenedAt()).to.equal(BigInt(ts));
    // after opening the owner may renounce
    await expect(t.connect(f.alice).renounceOwnership()).to.not.be.reverted;
  });

  // ─────────────────────────────── H2: the guard ───────────────────────────────
  it("H2 guard, BUY: the buyer's balance after a buy may not exceed 2 % of the initial supply", async () => {
    const f = await loadFixture(deployAll);
    const t = await createAdvanced(f.advancedFactory, f.alice, base(GUARD));
    await addLiquidity(f, t);
    const limit = E(20_000);
    expect(await t.currentMaxWallet()).to.equal(limit);
    // ~0.6 ETH buys ~28 000 tokens from a 500 000 / 10 ETH pool → above the limit
    await expect(buy(f, t, f.bob, 0.6)).to.be.reverted; // the pair wraps AntiBotMaxWalletExceeded in TRANSFER_FAILED
    await buy(f, t, f.bob, 0.2);                           // ~9 800 tokens
    const got = await t.balanceOf(f.bob.address);
    expect(got).to.be.gt(0n).and.lte(limit);
    await expect(buy(f, t, f.bob, 0.3)).to.be.reverted;    // would push bob over the limit
  });

  it("H2 guard, SELL: always possible; exactly 30 % is burned (to nobody), the rest goes to the pool", async () => {
    const f = await loadFixture(deployAll);
    const t = await createAdvanced(f.advancedFactory, f.alice, base(GUARD));
    await addLiquidity(f, t);
    await buy(f, t, f.bob, 0.2);
    const bal = await t.balanceOf(f.bob.address);
    const pair = await t.mainPair();
    const pairBefore = await t.balanceOf(pair);
    const supplyBefore = await t.totalSupply();
    const tx = await sell(f, t, f.bob, bal);
    const burn = (bal * 3000n) / 10000n;
    await expect(tx).to.emit(t, "AntiBotBurned").withArgs(f.bob.address, burn);
    expect(await t.totalSupply()).to.equal(supplyBefore - burn);
    expect(await t.totalAntiBotBurned()).to.equal(burn);
    expect((await t.balanceOf(pair)) - pairBefore).to.equal(bal - burn);
    expect(await t.balanceOf(f.alice.address)).to.equal(E(500_000)); // the owner received nothing from the burn
  });

  it("H2 guard: ends by itself at exactly openedAt + duration — then no limit and no burn, forever", async () => {
    const f = await loadFixture(deployAll);
    const t = await createAdvanced(f.advancedFactory, f.alice, base(GUARD));
    await addLiquidity(f, t);
    const end = await t.antiBotEndsAt();
    await time.setNextBlockTimestamp(end);       // the first block at `end` is already outside the window
    await buy(f, t, f.bob, 2);                   // ~83 000 tokens, far above 2 %
    expect(await t.isAntiBotActive()).to.equal(false);
    expect(await t.currentMaxWallet()).to.equal(0n);
    expect(await t.currentSellBurnBps()).to.equal(0n);
    const bal = await t.balanceOf(f.bob.address);
    expect(bal).to.be.gt(E(20_000));
    const supply = await t.totalSupply();
    await sell(f, t, f.bob, bal);
    expect(await t.totalSupply()).to.equal(supply);  // nothing burned
    await time.increase(365 * 24 * 3600);
    expect(await t.isAntiBotActive()).to.equal(false);
  });

  it("H2 guard never touches wallet-to-wallet transfers, presale purchases or the owner", async () => {
    const f = await loadFixture(deployAll);
    const t = await createAdvanced(f.advancedFactory, f.alice, base({ ...GUARD, presaleAmount: 100_000n }));
    await t.connect(f.alice).openPresale(E(100_000), E(100_000), E(100_000));
    await addLiquidity(f, t, f.alice, E(400_000));
    expect(await t.isAntiBotActive()).to.equal(true);
    // presale during the window: 0.5 ETH → 50 000 tokens (5 %), no limit
    await t.connect(f.carol).buyPresale({ value: E(0.5) });
    expect(await t.balanceOf(f.carol.address)).to.equal(E(50_000));
    // wallet → wallet: 50 000 to bob, no limit
    await t.connect(f.carol).transfer(f.bob.address, E(50_000));
    expect(await t.balanceOf(f.bob.address)).to.equal(E(50_000));
    // the owner sells in the window: nothing burned
    const supply = await t.totalSupply();
    await sell(f, t, f.alice, E(10_000));
    expect(await t.totalSupply()).to.equal(supply);
    // Removing liquidity through the router's ETH path sends the tokens pair → ROUTER → owner; pair → router is a
    // "buy" by the router and is capped, so liquidity cannot leave through the router during the window (no rug in
    // the launch minutes). Straight to the owner (pair → owner) it can; after the window the router path works.
    const pair = new ethers.Contract(await t.mainPair(), PairArt.abi, f.alice);
    const lp = await pair.balanceOf(f.alice.address);
    await pair.approve(await f.v2Router.getAddress(), lp);
    await expect(f.v2Router.connect(f.alice).removeLiquidityETHSupportingFeeOnTransferTokens(
      await t.getAddress(), lp / 4n, 0, 0, f.alice.address, DEADLINE)).to.be.reverted;
    await expect(f.v2Router.connect(f.alice).removeLiquidity(
      await t.getAddress(), await f.v2Weth.getAddress(), lp / 4n, 0, 0, f.alice.address, DEADLINE)).to.not.be.reverted;
    await time.increase(301);
    await expect(f.v2Router.connect(f.alice).removeLiquidityETHSupportingFeeOnTransferTokens(
      await t.getAddress(), lp / 4n, 0, 0, f.alice.address, DEADLINE)).to.not.be.reverted;
  });

  it("old griefing (0-token transfer to the pool each block) no longer blocks anyone's sale", async () => {
    const f = await loadFixture(deployAll);
    const t = await createAdvanced(f.advancedFactory, f.alice, base(GUARD));
    await addLiquidity(f, t);
    await buy(f, t, f.bob, 0.2);
    await t.connect(f.mallory).transfer(await t.mainPair(), 0n);
    await expect(sell(f, t, f.bob, await t.balanceOf(f.bob.address))).to.not.be.reverted;
  });

  it("settings 0 mean off: duration 0 = no guard; max wallet 0 = no limit; burn 0 = no burn", async () => {
    const f = await loadFixture(deployAll);
    const off = await createAdvanced(f.advancedFactory, f.alice, base({ antiBotDuration: 0, antiBotMaxWalletBps: 300, antiBotSellBurnBps: 5000 }));
    await addLiquidity(f, off);
    expect(await off.isAntiBotActive()).to.equal(false);
    await buy(f, off, f.bob, 2);
    expect(await off.balanceOf(f.bob.address)).to.be.gt(E(30_000));
    const noLimit = await createAdvanced(f.advancedFactory, f.alice, base({ antiBotDuration: 600, antiBotMaxWalletBps: 0, antiBotSellBurnBps: 0 }));
    await addLiquidity(f, noLimit, f.alice, E(400_000));
    expect(await noLimit.isAntiBotActive()).to.equal(true);
    await buy(f, noLimit, f.carol, 2);
    const s = await noLimit.totalSupply();
    await sell(f, noLimit, f.carol, await noLimit.balanceOf(f.carol.address));
    expect(await noLimit.totalSupply()).to.equal(s);
  });

  it("the caps are hard: duration <= 15 min, max wallet <= 3 %, burn <= 50 % — at their maximum they work", async () => {
    const f = await loadFixture(deployAll);
    for (const [over, msg] of [
      [{ antiBotDuration: 901 }, "anti-bot longer than 15 minutes"],
      [{ antiBotMaxWalletBps: 301 }, "anti-bot max wallet above 3%"],
      [{ antiBotSellBurnBps: 5001 }, "anti-bot sell burn above 50%"],
    ]) {
      const vs = await vx(f.advancedFactory, f.alice);
      await expect(f.advancedFactory.connect(f.alice).createToken(advParams(base(over)), ...vs, { value: FEE }))
        .to.be.revertedWith(`GembaERC20Advanced: ${msg}`);
    }
    const max = await createAdvanced(f.advancedFactory, f.alice, base({ antiBotDuration: 900, antiBotMaxWalletBps: 300, antiBotSellBurnBps: 5000 }));
    await addLiquidity(f, max);
    expect(await max.antiBotEndsAt() - await max.tradingOpenedAt()).to.equal(900n);
  });

  it("works through GembaSwapRouterV2 too (buy capped, sell burned)", async () => {
    const f = await loadFixture(deployAll);
    const router = await (await ethers.getContractFactory("GembaSwapRouterV2")).deploy(
      f.owner.address, await f.v2Factory.getAddress(), await f.v2Weth.getAddress(), f.feeRecipient.address, 30n);
    const t = await createAdvanced(f.advancedFactory, f.alice, base(GUARD));
    await addLiquidity(f, t);
    await expect(router.connect(f.bob).swapETHForTokens(await t.getAddress(), 0, DEADLINE, { value: E(0.6) })).to.be.reverted;
    await router.connect(f.bob).swapETHForTokens(await t.getAddress(), 0, DEADLINE, { value: E(0.2) });
    const bal = await t.balanceOf(f.bob.address);
    await t.connect(f.bob).approve(await router.getAddress(), bal);
    const s = await t.totalSupply();
    await router.connect(f.bob).swapTokensForETH(await t.getAddress(), bal, 0, DEADLINE);
    expect(s - await t.totalSupply()).to.equal((bal * 3000n) / 10000n);
  });

  it("randomized: 40 tokens with random guard settings — sells never revert, burn is exact, the limit is never exceeded", async () => {
    const f = await loadFixture(deployAll);
    let seed = 20261128;
    const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    const [, , , , , , , , u1, u2, u3] = await ethers.getSigners();
    const users = [u1, u2, u3];
    for (let k = 0; k < 40; k++) {
      const g = { antiBotDuration: 60 + rnd(841), antiBotMaxWalletBps: rnd(301), antiBotSellBurnBps: rnd(5001) };
      const t = await createAdvanced(f.advancedFactory, f.alice, base({ ...g, name: `R${k}`, symbol: `R${k}` }));
      await addLiquidity(f, t, f.alice, E(500_000), E(10));
      const limit = g.antiBotMaxWalletBps === 0 ? null : (E(SUPPLY) * BigInt(g.antiBotMaxWalletBps)) / 10000n;
      for (let step = 0; step < 6; step++) {
        const u = users[rnd(3)];
        if (rnd(2) === 0) {
          const before = await t.balanceOf(u.address);
          try { await buy(f, t, u, (1 + rnd(30)) / 100); } catch { /* refused: the limit */ }
          const after = await t.balanceOf(u.address);
          if (limit !== null && after > before) expect(after).to.be.lte(limit);
        } else {
          const bal = await t.balanceOf(u.address);
          if (bal === 0n) continue;
          const amt = bal / BigInt(1 + rnd(3));
          const s0 = await t.totalSupply();
          await sell(f, t, u, amt);                       // must never revert
          const active = await t.isAntiBotActive();
          const burned = s0 - await t.totalSupply();
          expect(burned).to.equal(active ? (amt * BigInt(g.antiBotSellBurnBps)) / 10000n : 0n);
        }
      }
      // after the window: nothing burned, no limit
      await time.increase(g.antiBotDuration + 1);
      const u = users[rnd(3)];
      await buy(f, t, u, 1);
      const bal = await t.balanceOf(u.address);
      const s0 = await t.totalSupply();
      await sell(f, t, u, bal);
      expect(await t.totalSupply()).to.equal(s0);
    }
  });
});
