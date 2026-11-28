// RECOVERY (28.11.2026): 2 SepoliaETH sent by mistake to 0x4A74DB9c…e8d8 on Sepolia — the address of WGMB on
// GembaBlockchain testnet, i.e. CREATE(founder 0x5578…a5dC, nonce 109). On Sepolia the founder was at nonce 8, so:
//   1. burn nonces up to 108 with 0-value transfers to 0x…dEaD (explicit nonces, each one mined before the next);
//   2. at nonce 109 deploy contracts/recovery/SepoliaWgmbForwarder.sol → it appears at 0x4A74… and sends the balance
//      to 0x8eB8…e298, and forwards every future payment there.
// ⚠ The nonce-109 deploy is the ONE shot: if it reverted the address would be gone for ever. So the script stops on
// anything unexpected (wrong chain, code already there, nonce not what it should be, deploy gas estimate failing).
//   KEY_FILE=<file holding the founder key> RPC=<sepolia rpc> node scripts/recover-sepolia-wgmb-address.js
// The key is found by deriving each 64-hex string's address in-process — nothing from the file is ever printed.
const fs = require("fs");
const { ethers } = require("ethers");

const FOUNDER = "0x5578c75F22dE0bf1caA4BdD46BA28406C696a5dC";
const TARGET = "0x4A74DB9c9cE285960d01B53a626945DDd100e8d8";
const OWNER = "0x8eB8Bf106EbC9834a2586D04F73866C7436Ce298";
const NONCE = 109;
const DEAD = "0x000000000000000000000000000000000000dEaD";
const art = require("../artifacts/contracts/recovery/SepoliaWgmbForwarder.sol/SepoliaWgmbForwarder.json");

(async () => {
  const provider = new ethers.JsonRpcProvider(process.env.RPC);
  const { chainId } = await provider.getNetwork();
  if (chainId !== 11155111n) throw new Error(`chain ${chainId} is not Sepolia`);
  if (ethers.getCreateAddress({ from: FOUNDER, nonce: NONCE }) !== TARGET) throw new Error("CREATE address mismatch");

  let wallet = null;
  for (const m of fs.readFileSync(process.env.KEY_FILE, "utf8").matchAll(/(?:0x)?([0-9a-fA-F]{64})(?![0-9a-fA-F])/g)) {
    try { const w = new ethers.Wallet("0x" + m[1]); if (w.address === FOUNDER) { wallet = w.connect(provider); break; } } catch {}
  }
  if (!wallet) throw new Error("founder key not found in KEY_FILE");

  if ((await provider.getCode(TARGET)) !== "0x") throw new Error("target already has code");
  const before = await provider.getBalance(TARGET), owner0 = await provider.getBalance(OWNER);
  console.log(`target ${ethers.formatEther(before)} ETH · founder ${ethers.formatEther(await provider.getBalance(FOUNDER))} ETH`);

  const fee = await provider.getFeeData();
  const maxFeePerGas = (fee.maxFeePerGas ?? fee.gasPrice) * 3n + 1_000_000_000n, maxPriorityFeePerGas = 1_000_000_000n;
  let n = await provider.getTransactionCount(FOUNDER, "pending");
  if (n !== (await provider.getTransactionCount(FOUNDER, "latest"))) throw new Error("founder has pending transactions");
  if (n > NONCE) throw new Error(`founder already at nonce ${n} > ${NONCE}`);
  console.log(`founder nonce ${n} → burning ${NONCE - n}`);
  // ONE tx at a time (an EIP-7702-delegated account, as the founder is on Sepolia, may have only one pending tx in geth),
  // robust to a load-balanced public RPC whose nodes lag each other: the truth is the MINED nonce; a send/wait error is
  // logged and the same nonce sent again until it is mined. Only nonces < 109 are ever sent here.
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let errs = 0;
  while (n < NONCE) {
    try {
      const tx = await wallet.sendTransaction({ to: DEAD, value: 0n, nonce: n, gasLimit: 21000n, maxFeePerGas, maxPriorityFeePerGas, type: 2 });
      await tx.wait(1, 180_000);
    } catch (e) {
      if (++errs > 80) throw new Error("too many RPC errors — stopped (nothing at nonce 109 was sent)");
      console.log(`  nonce ${n}: ${String(e.error?.message || e.info?.error?.message || e.shortMessage || e.message).slice(0, 140)} — retry`);
      await sleep(6000);
    }
    let mined; try { mined = await provider.getTransactionCount(FOUNDER, "latest"); } catch { await sleep(5000); continue; }
    if (mined > NONCE) throw new Error(`founder nonce ${mined} > ${NONCE} — something else used the key; NOT deploying`);
    if (mined > n) { n = mined; if (n % 10 === 0 || n === NONCE) console.log(`  nonces up to ${n - 1} mined`); }
  }
  await sleep(15000);   // let the RPC's nodes agree before the one-shot deploy

  const data = art.bytecode;
  let rc = null;
  for (let i = 0; i < 40 && !rc; i++) {
    try {
      const now = await provider.getTransactionCount(FOUNDER, "latest"), pend = await provider.getTransactionCount(FOUNDER, "pending");
      if (now > NONCE) {   // nonce 109 is used: it must have been OUR deploy (only it is ever sent at 109) — find it by the code
        if ((await provider.getCode(TARGET)) === "0x") throw new Error("FATAL: nonce 109 used but no code at the target");
        rc = { hash: "(sent in an earlier attempt)", status: 1, contractAddress: TARGET }; break;
      }
      if (now !== NONCE || pend !== NONCE) { console.log(`  waiting: latest ${now}, pending ${pend}`); await sleep(6000); continue; }
      const est = await provider.estimateGas({ from: FOUNDER, data, nonce: NONCE });
      const tx = await wallet.sendTransaction({ data, nonce: NONCE, gasLimit: est * 3n + 100_000n, maxFeePerGas, maxPriorityFeePerGas, type: 2 });
      rc = await tx.wait(1, 240_000);
    } catch (e) {
      if (String(e.message).startsWith("FATAL")) throw e;
      console.log(`  deploy: ${String(e.error?.message || e.info?.error?.message || e.shortMessage || e.message).slice(0, 140)} — retry`);
      await sleep(8000);
    }
  }
  if (!rc) throw new Error("deploy not confirmed after retries");
  console.log(`deploy tx ${rc.hash} status ${rc.status} contract ${rc.contractAddress}`);
  if (rc.status !== 1 || rc.contractAddress !== TARGET) throw new Error("deploy did not land on the target");

  const c = new ethers.Contract(TARGET, art.abi, provider);
  console.log(`OWNER() = ${await c.OWNER()}`);
  console.log(`target now ${ethers.formatEther(await provider.getBalance(TARGET))} ETH · e298 +${ethers.formatEther((await provider.getBalance(OWNER)) - owner0)} ETH`);
})().catch((e) => { console.error(e.shortMessage || e.message || e); process.exitCode = 1; });
