import path from "node:path";
import { pathToFileURL } from "node:url";
import { Worker, MessageChannel, receiveMessageOnPort } from "node:worker_threads";

const WORKER_SCRIPT = `
import { parentPort, workerData } from "node:worker_threads";
import { spawn } from "node:child_process";
import readline from "node:readline";

const child = spawn(workerData.teloraBin, ["sdk-host", "--sdk", workerData.sdkPath], {
  stdio: ["pipe", "pipe", "pipe"],
});

const pending = [];
let stderrTail = "";
let closedReason = null;

function replySync(item, payload) {
  item.port.postMessage(payload);
  item.port.close();
  Atomics.store(item.signal, 0, 1);
  Atomics.notify(item.signal, 0, 1);
}

function failAll(reason) {
  if (!closedReason) closedReason = reason;
  while (pending.length > 0) {
    const item = pending.shift();
    replySync(item, { ok: false, error: reason });
  }
}

child.stderr.on("data", (chunk) => {
  stderrTail = (stderrTail + chunk.toString("utf8")).slice(-4096);
});

child.on("error", (err) => {
  failAll("telora sdk-host spawn error: " + (err && err.message || String(err)));
});

child.on("exit", (code, sig) => {
  const detail = stderrTail.trim();
  const msg = "telora sdk-host exited (code=" + code + ", signal=" + sig + ")" + (detail ? ": " + detail : "");
  failAll(msg);
});

const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
rl.on("line", (line) => {
  const item = pending.shift();
  if (!item) return;
  replySync(item, { ok: true, line });
});

parentPort.on("message", (msg) => {
  if (msg.type === "close") {
    closedReason = "sdk host closed";
    try { child.stdin.end(); } catch {}
    try { child.kill(); } catch {}
    replySync(msg, { ok: true });
    process.exit(0);
  }
  if (closedReason) {
    replySync(msg, { ok: false, error: closedReason });
    return;
  }
  pending.push({ signal: msg.signal, port: msg.port });
  child.stdin.write(JSON.stringify(msg.req) + "\\n");
});
`;

function createWasmModelHost({ teloraBin = process.env.TELORA_BIN || "telora", sdkPath }) {
  const worker = new Worker(WORKER_SCRIPT, {
    eval: true,
    workerData: { teloraBin, sdkPath },
  });
  let isClosed = false;

  function sendSync(type, req) {
    const signal = new Int32Array(new SharedArrayBuffer(4));
    const { port1, port2 } = new MessageChannel();
    worker.postMessage({ type, req, signal, port: port2 }, [port2]);
    Atomics.wait(signal, 0, 0);
    const wrapped = receiveMessageOnPort(port1)?.message;
    port1.close();
    if (!wrapped) throw new Error("sdk host worker returned no response");
    if (!wrapped.ok) throw new Error(wrapped.error || "sdk host error");
    if (type === "close") return null;
    const resp = JSON.parse(wrapped.line);
    if (!resp.ok) throw new Error(resp.error || "sdk call failed");
    return resp.result;
  }

  return {
    info() {
      if (isClosed) throw new Error("wasmModel host is closed");
      return sendSync("req", { op: "info" });
    },
    callOp(name, plan, args) {
      if (isClosed) throw new Error("wasmModel host is closed");
      return sendSync("req", { op: "call_op", name, plan, args });
    },
    close() {
      if (isClosed) return;
      isClosed = true;
      try { sendSync("close", null); } catch {}
      return worker.terminate();
    },
  };
}

function assert(cond, msg) {
  if (!cond) {
    throw new Error("assertion failed: " + msg);
  }
}

const sdkPath = path.resolve(process.argv[2]);
const planJsPath = path.resolve(process.argv[3]);
const wasmModel = createWasmModelHost({ sdkPath });

try {
  const planMod = await import(pathToFileURL(planJsPath).href);
  const plan = planMod.createModule({ wasmModel });

  const t0 = performance.now();
  const huawei = plan.network_devices_by_huawei(20);
  const fc = plan.fc_switches(10);
  const cpu = plan.server_avg_cpu(15);
  const elapsedMs = +(performance.now() - t0).toFixed(2);
  console.log(JSON.stringify({ elapsedMs, sdk: wasmModel.info(), huawei, fc, cpu }, null, 2));

  assert(huawei.sql.includes("EntNetworkElementView"), "huawei query uses EntNetworkElementView");
  assert(
    huawei.sql.includes("HUAWEI") || JSON.stringify(huawei.bindings).includes("HUAWEI"),
    "huawei query lowers manufacturer wire"
  );
  assert(huawei.max_rows === 20, "huawei max_rows == 20");

  assert(
    fc.sql.includes("HuaweiStorageDevice") && fc.sql.includes("FCSwitchDevice"),
    "fc query joins extension table FCSwitchDevice"
  );
  assert(fc.max_rows === 10, "fc max_rows == 10");

  assert(
    cpu.sql.toUpperCase().includes("AVG(") && cpu.sql.includes('"avg_cpu"') && cpu.sql.includes("GROUP BY"),
    "cpu query computes AVG over GROUP BY"
  );
  assert(cpu.max_rows === 15, "cpu max_rows == 15");
} finally {
  await wasmModel.close();
}
