// Verifies the official Uniswap V3 contracts deployed on GembaBlockchain testnet (scripts/deployed-uniswap-v3-gembatestnet.json)
// on gembascan (Blockscout v2, standard JSON input). Sources come from the same npm packages the bytecode came from,
// compiled with solc 0.7.6 and Uniswap's own settings (bytecodeHash "none"); a setting is accepted only if the compiled
// runtime equals the on-chain code (immutables and library links masked) — then that exact input is submitted.
//   SRC=<uniswap checkouts> SOLC=<path to solc-js 0.7.6 package> node scripts/verify-uniswap-v3-gemba.js
const fs = require("fs");
const path = require("path");
const { ethers } = require("ethers");
const solc = require(process.env.SOLC || "solc");

const ROOT = path.join(__dirname, "..", "node_modules");
const BASE = "https://gembascan.io";
const rec = require("./deployed-uniswap-v3-gembatestnet.json");
const provider = new ethers.JsonRpcProvider("https://rpc2.gembascan.io");

// [record key, package dir, source path, contract, optimizer runs to try (Uniswap's configs)]
const JOBS = [
  ["UniswapV3Factory", "@uniswap/v3-core", "contracts/UniswapV3Factory.sol", "UniswapV3Factory", [800]],
  ["NFTDescriptor", "@uniswap/v3-periphery", "contracts/libraries/NFTDescriptor.sol", "NFTDescriptor", [1000, 2000, 1000000]],
  ["NonfungibleTokenPositionDescriptor", "@uniswap/v3-periphery", "contracts/NonfungibleTokenPositionDescriptor.sol", "NonfungibleTokenPositionDescriptor", [1000]],
  ["NonfungiblePositionManager", "@uniswap/v3-periphery", "contracts/NonfungiblePositionManager.sol", "NonfungiblePositionManager", [2000]],
  ["QuoterV2", "@uniswap/v3-periphery", "contracts/lens/QuoterV2.sol", "QuoterV2", [1000000]],
  ["TickLens", "@uniswap/v3-periphery", "contracts/lens/TickLens.sol", "TickLens", [1000000]],
  ["SwapRouter02", "@uniswap/swap-router-contracts", "contracts/SwapRouter02.sol", "SwapRouter02", [1000000, 600, 2000, 800]],
];

/** Resolve an import as node would, starting from the importing package. */
// The npm packages ship interfaces and libraries but NOT the main contracts' sources: those come from a checkout of
// github.com/Uniswap/<repo> (SRC=<dir with v3-core, v3-periphery, swap-router-contracts>). The job's own package is read
// from the checkout, its dependencies from node_modules; the bytecode comparison below proves the sources are the ones.
function resolver(pkgDir) {
  const tryDirs = (p) => {
    const own = p.startsWith(`${pkgDir}/`) && process.env.SRC ? [path.join(process.env.SRC, pkgDir.replace("@uniswap/", ""), p.slice(pkgDir.length + 1))] : [];
    return [...own, path.join(ROOT, pkgDir, "node_modules", p), path.join(ROOT, p)];
  };
  return (p) => {
    for (const f of tryDirs(p)) if (fs.existsSync(f)) return { contents: fs.readFileSync(f, "utf8") };
    return { error: `not found: ${p}` };
  };
}
function collect(pkgDir, entry) {
  const sources = {}; const find = resolver(pkgDir);
  const queue = [`${pkgDir}/${entry}`];
  while (queue.length) {
    const key = queue.shift(); if (sources[key]) continue;
    const r = find(key); if (r.error) throw new Error(r.error);
    sources[key] = { content: r.contents };
    const dir = path.posix.dirname(key);
    for (const m of r.contents.matchAll(/import\s+(?:[^'"]*from\s+)?['"]([^'"]+)['"]/g)) {
      const imp = m[1].startsWith(".") ? path.posix.normalize(path.posix.join(dir, m[1])) : m[1];
      queue.push(imp);
    }
  }
  return sources;
}
const mask = (hex, refs) => {
  const b = Buffer.from(hex.replace(/^0x/, ""), "hex");
  for (const r of refs) b.fill(0, r.start, r.start + r.length);
  return b.toString("hex");
};

(async () => {
  for (const [key, pkg, entry, name, runsList] of JOBS) {
    const address = rec.contracts[key].address;
    const have = await fetch(`${BASE}/api?module=contract&action=getsourcecode&address=${address}`).then((r) => r.json()).catch(() => null);
    if (have?.result?.[0]?.SourceCode) { console.log(`already verified ${key}`); continue; }
    const onchain = await provider.getCode(address);
    const sources = collect(pkg, entry);
    let found = null;
    for (const runs of runsList) {
      const input = { language: "Solidity", sources,
        settings: { optimizer: { enabled: true, runs }, metadata: { bytecodeHash: "none" }, evmVersion: "istanbul",
          outputSelection: { "*": { "*": ["evm.deployedBytecode.object", "evm.deployedBytecode.immutableReferences", "evm.deployedBytecode.linkReferences"] } } } };
      if (key === "NonfungibleTokenPositionDescriptor") input.settings.libraries = { [`${pkg}/contracts/libraries/NFTDescriptor.sol`]: { NFTDescriptor: rec.contracts.NFTDescriptor.address } };
      const out = JSON.parse(solc.compile(JSON.stringify(input)));
      const errs = (out.errors || []).filter((e) => e.severity === "error");
      if (errs.length) { console.log(`${key} runs ${runs}: compile error ${errs[0].formattedMessage.slice(0, 160)}`); continue; }
      const c = out.contracts[`${pkg}/${entry}`][name];
      const refs = Object.values(c.evm.deployedBytecode.immutableReferences || {}).flat();
      // a library's runtime starts with PUSH20 <its own address> (the call-protection check): mask those 20 bytes
      if (key === "NFTDescriptor") refs.push({ start: 1, length: 20 });
      const same = mask(c.evm.deployedBytecode.object, refs) === mask(onchain, refs);
      console.log(`${key} runs ${runs}: ${same ? "MATCH" : "differs"}`);
      if (same) { found = { input, runs }; break; }
    }
    if (!found) { console.log(`✗ ${key}: no matching settings — not submitted`); continue; }
    const fd = new FormData();
    fd.append("compiler_version", "v0.7.6+commit.7338295f");
    fd.append("contract_name", `${pkg}/${entry}:${name}`);
    fd.append("autodetect_constructor_args", "true");
    fd.append("license_type", key === "UniswapV3Factory" ? "bsl_1_1" : "gnu_gpl_v2");
    const submitInput = { ...found.input, settings: { ...found.input.settings, outputSelection: { "*": { "*": ["*"] } } } };
    fd.append("files[0]", new Blob([JSON.stringify(submitInput)], { type: "application/json" }), "input.json");
    const r = await fetch(`${BASE}/api/v2/smart-contracts/${address}/verification/via/standard-input`, { method: "POST", body: fd });
    let ok = false;
    for (let i = 0; i < 30 && !ok; i++) {
      await new Promise((res) => setTimeout(res, 5000));
      const j = await fetch(`${BASE}/api?module=contract&action=getsourcecode&address=${address}`).then((x) => x.json()).catch(() => null);
      ok = !!j?.result?.[0]?.SourceCode;
    }
    console.log(`${ok ? "✓ verified" : "✗ NOT verified"} ${key} ${address} (runs ${found.runs}; ${r.status})`);
  }
})().catch((e) => { console.error(e.message); process.exitCode = 1; });
