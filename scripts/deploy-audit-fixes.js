// Deploys the fixes of the 26.11.2026 audit (28.11.2026):
//   erc20advanced — GembaERC20AdvancedFactory v2 (H1 no ban list, H2 capped launch guard, own V2 pool, presale remainder)
//   erc1155       — GembaERC1155Factory (F2: mintBatch cap checked after minting)
//   swapRouter    — GembaSwapRouter V3 (M-1: sqrtPriceLimitX96 must be 0) — Sepolia only, GembaChain has no V3
//
//   SIGNER=owner    npx hardhat run scripts/deploy-audit-fixes.js --network sepolia       (the owner 0xB0Bf… pays)
//   SIGNER=deployer npx hardhat run scripts/deploy-audit-fixes.js --network gembatestnet  (DEPLOYER_PRIVATE_KEY pays)
//
// Owner and fee recipient of every new contract = OWNER; voucher signer = the backend signer (unchanged). The router is
// Ownable(msg.sender): if the signer is not OWNER its ownership is transferred to OWNER at once. Idempotent: a contract
// already in the record file with code on chain is not deployed again. The key is read inside this process; it is
// never printed. Writes scripts/deployed-audit-fix-<network>.json (the shape verify-blockscout.js reads).
const { ethers, network } = require("hardhat");
const fs = require("fs");
const path = require("path");

const OWNER = "0xB0Bf76b7BE2DA59DF1332754701b74b3f4e73225";
const SIGNER_ADDR = "0xcbD92139F15108Dc95590D74dC8A83a4946CE535";
const NET = {
  sepolia: {
    v2Factory: "0xF62c03E08ada871A0bEb309762E260a7a6a880E6", weth: "0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14",
    v3: { router: "0x3bFA4769FB09eefC5a80d6E87c3B9C650f7Ae48E", weth9: "0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14", fee: 30n },
    old: { erc20advanced: "0x99c950E41F889d9247674237f7B5c65ADaDE426B", erc1155: "0x21BedCc6641968697A46B780B3326Bfa96C062fC", swapRouter: "0x3c96FD37bFfD548898ba7CE11F97EB437A7B126B" },
  },
  gembatestnet: {
    v2Factory: "0x15752A99d2e06d001F5d228AA158EbD687276DB4", weth: "0x4A74DB9c9cE285960d01B53a626945DDd100e8d8",
    v3: null,
    old: { erc20advanced: "0x925f751d84817F079389B0be1727ae06c7206def", erc1155: "0x0671fe22Ab79E59BB014F41A3a18d38b8850FF84" },
  },
};

function signer() {
  const which = process.env.SIGNER;
  if (which === "owner") {
    const j = JSON.parse(fs.readFileSync(path.join(process.env.HOME, ".config/gembatools/owner-2026-11-20.json"), "utf8"));
    return new ethers.NonceManager(new ethers.Wallet(j.privateKey || j.key || j.pk, ethers.provider));
  }
  if (which === "deployer") return ethers.getSigners().then((s) => new ethers.NonceManager(s[0]));
  throw new Error("set SIGNER=owner or SIGNER=deployer");
}

async function main() {
  const netName = process.env.NET_AS || network.name;   // NET_AS=sepolia on a localhost fork = rehearsal
  const cfg = NET[netName];
  if (!cfg) throw new Error(`no config for ${netName}`);
  const s = await signer();
  const from = await s.getAddress();
  const chainId = Number((await ethers.provider.getNetwork()).chainId);
  console.log(`network ${network.name} (${chainId}) · signer ${from} · balance ${ethers.formatEther(await ethers.provider.getBalance(from))}`);
  for (const a of [cfg.v2Factory, cfg.weth, ...(cfg.v3 ? [cfg.v3.router] : [])]) {
    if ((await ethers.provider.getCode(a)) === "0x") throw new Error(`${a} has no code`);
  }

  const file = path.join(__dirname, `deployed-audit-fix-${process.env.NET_AS ? `rehearsal-${netName}` : network.name}.json`);
  const rec = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8"))
    : { network: netName, chainId, owner: OWNER, feeRecipient: OWNER, voucherSigner: SIGNER_ADDR,
        reason: "audit 2026-11-26: H1/H2 (Advanced), F2 (ERC1155), M-1 (V3 router)", replaces: cfg.old, contracts: {} };
  const save = () => fs.writeFileSync(file, JSON.stringify(rec, null, 2) + "\n");

  // A load-balanced public RPC can answer from a node that has not seen the newest block yet: an address that
  // HAS code reads as "0x" for a while. So "no code" is believed only after a minute of asking (28.11.2026: one
  // short read made this script deploy the Sepolia router a second time).
  const codeAt = async (a, tries = 12) => {
    for (let i = 0; i < tries; i++) {
      if ((await ethers.provider.getCode(a)) !== "0x") return true;
      await new Promise((r) => setTimeout(r, 5000));
    }
    return false;
  };
  const deploy = async (key, name, args) => {
    const have = rec.contracts[key];
    if (have) {
      if (await codeAt(have.address)) { console.log(`= ${key} already at ${have.address}`); return have.address; }
      throw new Error(`${key} is in the record (${have.address}) but has no code after a minute — check by hand, not redeploying`);
    }
    const c = await (await ethers.getContractFactory(name, s)).deploy(...args);
    const rc = await c.deploymentTransaction().wait();
    rec.contracts[key] = { address: await c.getAddress(), args: args.map((a) => (typeof a === "bigint" ? a.toString() : a)), tx: rc.hash, block: rc.blockNumber, deployedAt: new Date().toISOString() };
    save();
    console.log(`✅ ${key} ${name} → ${rec.contracts[key].address} (tx ${rc.hash}, gas ${rc.gasUsed})`);
    return rec.contracts[key].address;
  };

  const adv = await deploy("erc20advanced", "GembaERC20AdvancedFactory", [OWNER, OWNER, SIGNER_ADDR, cfg.v2Factory, cfg.weth]);
  const m1155 = await deploy("erc1155", "GembaERC1155Factory", [OWNER, OWNER, SIGNER_ADDR]);
  let router = null;
  if (cfg.v3) {
    router = await deploy("swapRouter", "GembaSwapRouter", [cfg.v3.router, cfg.v3.weth9, OWNER, cfg.v3.fee]);
    await codeAt(router);
    const r = await ethers.getContractAt("GembaSwapRouter", router, s);
    if ((await r.owner()).toLowerCase() !== OWNER.toLowerCase()) {
      await (await r.transferOwnership(OWNER)).wait();
      console.log(`   router ownership → ${OWNER}`);
    }
  }

  for (const a of [adv, m1155, ...(router ? [router] : [])]) if (!(await codeAt(a))) throw new Error(`${a}: no code visible`);
  // on-chain checks against the factories they replace
  const checks = [];
  const eq = (label, got, want) => checks.push([label, String(got).toLowerCase(), String(want).toLowerCase()]);
  const A = await ethers.getContractAt("GembaERC20AdvancedFactory", adv);
  const oldA = await ethers.getContractAt("GembaERC20AdvancedFactory", cfg.old.erc20advanced);
  eq("adv.owner", await A.owner(), OWNER); eq("adv.feeRecipient", await A.feeRecipient(), OWNER);
  eq("adv.voucherSigner", await A.voucherSigner(), SIGNER_ADDR); eq("adv.VERSION", await A.VERSION(), "2.0.0");
  eq("adv.v2Factory", await A.v2Factory(), cfg.v2Factory); eq("adv.weth", await A.weth(), cfg.weth);
  eq("adv.CONTRACT_TYPE", await A.CONTRACT_TYPE(), await oldA.CONTRACT_TYPE());
  eq("adv.deployed", await A.getDeployedCount(), 0);
  const M = await ethers.getContractAt("GembaERC1155Factory", m1155);
  const oldM = await ethers.getContractAt("GembaERC1155Factory", cfg.old.erc1155);
  eq("1155.owner", await M.owner(), OWNER); eq("1155.voucherSigner", await M.voucherSigner(), SIGNER_ADDR);
  eq("1155.CONTRACT_TYPE", await M.CONTRACT_TYPE(), await oldM.CONTRACT_TYPE());
  if (router) {
    const R = await ethers.getContractAt("GembaSwapRouter", router);
    const oldR = await ethers.getContractAt("GembaSwapRouter", cfg.old.swapRouter);
    eq("router.owner", await R.owner(), OWNER); eq("router.feeRecipient", await R.feeRecipient(), OWNER);
    eq("router.uniswapRouter", await R.uniswapRouter(), await oldR.uniswapRouter());
    eq("router.WETH9", await R.WETH9(), await oldR.WETH9()); eq("router.platformFee", await R.platformFee(), await oldR.platformFee());
  }
  const bad = checks.filter(([, g, w]) => g !== w);
  for (const [l, g, w] of checks) console.log(`   ${g === w ? "ok " : "BAD"} ${l} = ${g}${g === w ? "" : ` (want ${w})`}`);
  if (bad.length) throw new Error(`${bad.length} on-chain check(s) failed`);
  rec.checkedAt = new Date().toISOString(); rec.checks = checks.length; save();
  console.log(`${checks.length}/${checks.length} on-chain checks ok · record ${path.basename(file)}`);
}

main().catch((e) => { console.error(e.shortMessage || e.message); process.exit(1); });
