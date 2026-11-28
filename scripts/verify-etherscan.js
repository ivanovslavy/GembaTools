// Verifies the contracts of a record file on Etherscan (API v2) with the exact standard-JSON input hardhat compiled,
// and polls checkverifystatus until Etherscan says Pass / Fail — `hardhat verify` waits silently and can hang for
// many minutes on a busy queue (28.11.2026). The API key is read from .env and never printed.
//   VERIFY_FILE=scripts/deployed-audit-fix-sepolia.json npx hardhat run scripts/verify-etherscan.js --network sepolia
const { artifacts, ethers, network } = require("hardhat");
const path = require("path");

const NAMES = { erc20advanced: "GembaERC20AdvancedFactory", erc1155: "GembaERC1155Factory", swapRouter: "GembaSwapRouter" };
const API = "https://api.etherscan.io/v2/api";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const rec = require(path.resolve(process.env.VERIFY_FILE));
  const chainid = String((await ethers.provider.getNetwork()).chainId);
  const key = process.env.ETHERSCAN_API_KEY;
  if (!key) throw new Error("ETHERSCAN_API_KEY missing");
  const list = Object.entries(rec.contracts).map(([k, v]) => [k, v.address, v.args, v.fqn]);
  if (rec.extraRouterUnused) list.push(["swapRouter", rec.extraRouterUnused.address, rec.contracts.swapRouter.args]);
  let failed = 0;
  for (const [k, address, args, fqnOverride] of list) {
    const q = new URLSearchParams({ chainid, module: "contract", action: "getsourcecode", address, apikey: key });
    const have = await fetch(`${API}?${q}`).then((r) => r.json());
    if (have.result?.[0]?.SourceCode) { console.log(`already verified ${k} ${address}`); continue; }
    const name = NAMES[k];
    const fqn = fqnOverride || `contracts/${name}.sol:${name}`;   // a record may name the contract itself (fqn)
    const bi = await artifacts.getBuildInfo(fqn);
    const art = await artifacts.readArtifact(fqn);
    const body = new URLSearchParams({
      chainid, module: "contract", action: "verifysourcecode", apikey: key,
      contractaddress: address, codeformat: "solidity-standard-json-input", sourceCode: JSON.stringify(bi.input),
      contractname: fqn, compilerversion: `v${bi.solcLongVersion}`,
      constructorArguements: new ethers.Interface(art.abi).encodeDeploy(args).slice(2),
    });
    const sub = await fetch(`${API}?chainid=${chainid}`, { method: "POST", body }).then((r) => r.json());
    if (sub.status !== "1") { console.log(`FAILED submit ${k} ${address}: ${sub.result}`); failed++; continue; }
    let res = "Pending";
    for (let i = 0; i < 40 && /pending|queue/i.test(res); i++) {
      await sleep(6000);
      const s = new URLSearchParams({ chainid, module: "contract", action: "checkverifystatus", guid: sub.result, apikey: key });
      res = (await fetch(`${API}?${s}`).then((r) => r.json())).result;
    }
    const ok = /pass|already verified/i.test(res);
    console.log(`${ok ? "verified" : "FAILED"} ${k} ${address} — ${res}`);
    if (!ok) failed++;
  }
  process.exitCode = failed ? 1 : 0;   // not process.exit(): it cuts piped output that is not flushed yet
})().catch((e) => { console.error(e.message); process.exitCode = 1; });
