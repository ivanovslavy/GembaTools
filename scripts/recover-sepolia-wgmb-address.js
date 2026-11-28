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
  // batches of 16 (a node's per-account pending slots); each batch fully mined before the next
  while (n < NONCE) {
    const txs = [];
    for (const end = Math.min(n + 16, NONCE); n < end; n++)
      txs.push(await wallet.sendTransaction({ to: DEAD, value: 0n, nonce: n, gasLimit: 21000n, maxFeePerGas, maxPriorityFeePerGas, type: 2 }));
    for (const tx of txs) { const rc = await tx.wait(); if (rc.status !== 1) throw new Error(`nonce ${tx.nonce} failed`); }
    console.log(`  nonces up to ${n - 1} mined`);
  }

  const now = await provider.getTransactionCount(FOUNDER, "latest");
  if (now !== NONCE || (await provider.getTransactionCount(FOUNDER, "pending")) !== NONCE) throw new Error(`nonce is ${now}, not ${NONCE} — NOT deploying`);
  const data = art.bytecode;
  const est = await provider.estimateGas({ from: FOUNDER, data, nonce: NONCE });
  const tx = await wallet.sendTransaction({ data, nonce: NONCE, gasLimit: est * 3n + 100_000n, maxFeePerGas, maxPriorityFeePerGas, type: 2 });
  const rc = await tx.wait();
  console.log(`deploy tx ${rc.hash} status ${rc.status} contract ${rc.contractAddress}`);
  if (rc.status !== 1 || rc.contractAddress !== TARGET) throw new Error("deploy did not land on the target");

  const c = new ethers.Contract(TARGET, art.abi, provider);
  console.log(`OWNER() = ${await c.OWNER()}`);
  console.log(`target now ${ethers.formatEther(await provider.getBalance(TARGET))} ETH · e298 +${ethers.formatEther((await provider.getBalance(OWNER)) - owner0)} ETH`);
})().catch((e) => { console.error(e.shortMessage || e.message); process.exitCode = 1; });
