// tests/fake-automine-node.js
// Node JSON-RPC tiruan yang meniru automining Hardhat: setiap transaksi
// langsung ditambang, dan nonce yang tidak sesuai ditolak dengan pesan yang
// sama seperti Hardhat ("Nonce too low..."). Dipakai untuk menguji skrip deploy.
//   node fake-automine-node.js <port> <path ke paket ethers>
const http = require("http");
const [port, ethersPath] = process.argv.slice(2);
const { ethers } = require(ethersPath);

const nonces = {};
const REG = new ethers.Interface(["function setBankEncPubKey(address bank, bytes pubKey)", "function getBankEncPubKey(address bank) view returns (bytes)"]);
const keys = {};
const receipts = {};
const code = {};
let block = 1;
const hex = (n) => "0x" + BigInt(n).toString(16);

function handle(method, params) {
  switch (method) {
    case "eth_chainId": return "0x7a69";
    case "net_version": return "31337";
    case "eth_blockNumber": return hex(block);
    case "eth_gasPrice": return hex(1e9);
    case "eth_maxPriorityFeePerGas": return hex(1e9);
    case "eth_getBalance": return hex(10n ** 22n);
    case "eth_estimateGas": return hex(3_000_000);
    case "eth_getTransactionCount": return hex(nonces[params[0].toLowerCase()] || 0);
    case "eth_getCode": return code[params[0].toLowerCase()] || "0x";
    case "eth_getBlockByNumber":
      return { number: hex(block), hash: ethers.toBeHex(block, 32), parentHash: ethers.ZeroHash, timestamp: hex(Math.floor(Date.now() / 1000)),
        baseFeePerGas: hex(1e9), gasLimit: hex(30_000_000), gasUsed: "0x0", miner: ethers.ZeroAddress, nonce: "0x0000000000000000",
        difficulty: "0x0", extraData: "0x", transactions: [] };
    case "eth_sendRawTransaction": {
      const tx = ethers.Transaction.from(params[0]);
      const from = tx.from.toLowerCase();
      const expected = nonces[from] || 0;
      if (tx.nonce !== expected) {
        const msg = `Nonce too low. Expected nonce to be ${expected} but got ${tx.nonce}. Note that transactions can't be queued when automining.`;
        throw { code: -32000, message: msg, data: { message: msg, data: null } };
      }
      nonces[from] = expected + 1;
      if (tx.to && tx.data && tx.data.startsWith(REG.getFunction("setBankEncPubKey").selector)) {
        const [bank, pk] = REG.decodeFunctionData("setBankEncPubKey", tx.data);
        keys[bank.toLowerCase()] = pk;
      }
      const contractAddress = tx.to ? null : ethers.getCreateAddress({ from: tx.from, nonce: tx.nonce });
      if (contractAddress) code[contractAddress.toLowerCase()] = "0x6080";
      receipts[tx.hash] = {
        transactionHash: tx.hash, transactionIndex: "0x0", blockHash: ethers.toBeHex(block, 32), blockNumber: hex(block),
        from: tx.from, to: tx.to, contractAddress, cumulativeGasUsed: "0x5208", gasUsed: "0x5208", effectiveGasPrice: hex(1e9),
        logs: [], logsBloom: "0x" + "00".repeat(256), status: "0x1", type: hex(tx.type),
      };
      receipts[tx.hash]._tx = { hash: tx.hash, from: tx.from, to: tx.to, nonce: hex(tx.nonce), value: hex(tx.value), input: tx.data,
        gas: hex(tx.gasLimit), gasPrice: hex(1e9), maxFeePerGas: hex(tx.maxFeePerGas || 1e9), maxPriorityFeePerGas: hex(tx.maxPriorityFeePerGas || 1e9),
        chainId: "0x7a69", type: hex(tx.type), blockNumber: hex(block), blockHash: receipts[tx.hash].blockHash, transactionIndex: "0x0",
        v: "0x0", r: tx.signature.r, s: tx.signature.s, yParity: hex(tx.signature.yParity), accessList: [] };
      block++;
      return tx.hash;
    }
    case "eth_getTransactionReceipt": { const r = receipts[params[0]]; if (!r) return null; const { _tx, ...rest } = r; return rest; }
    case "eth_getTransactionByHash": return receipts[params[0]] ? receipts[params[0]]._tx : null;
    case "eth_call": {
      const d = params[0].data || params[0].input || "0x";
      if (d.startsWith(REG.getFunction("getBankEncPubKey").selector)) {
        const [bank] = REG.decodeFunctionData("getBankEncPubKey", d);
        return REG.encodeFunctionResult("getBankEncPubKey", [keys[bank.toLowerCase()] || "0x"]);
      }
      return "0x";
    }
    default: throw { code: -32601, message: `method ${method} tidak ditiru` };
  }
}

http.createServer((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    const one = (m) => { if (process.env.TRACE) console.log(Date.now() % 100000, m.method, JSON.stringify(m.params||[]).slice(0,60)); try { return { jsonrpc: "2.0", id: m.id, result: handle(m.method, m.params || []) }; } catch (e) { return { jsonrpc: "2.0", id: m.id, error: e }; } };
    const msg = JSON.parse(body);
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(Array.isArray(msg) ? msg.map(one) : one(msg)));
  });
}).listen(Number(port), "127.0.0.1", () => console.log(`fake node :${port}`));
