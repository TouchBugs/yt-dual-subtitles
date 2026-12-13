import { spawn } from "node:child_process";
import { stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { createServer } from "node:net";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import timeline from "../content/timeline.js";

const GPU_OFFLOAD = /offloaded\s+([1-9]\d*)\/\d+\s+layers to GPU/i;

async function freePort() {
  const socket = createServer();
  const listening = once(socket, "listening");
  socket.listen(0, "127.0.0.1");
  await listening;
  const { port } = socket.address();
  await new Promise((resolve, reject) => socket.close(error => error ? reject(error) : resolve()));
  return port;
}

export function createLocalTranslation({ executable, model, spawnProcess = spawn }) {
  let current;
  let queue = Promise.resolve();
  const stop = () => {
    const worker = current;
    current = null;
    worker?.child.kill();
    return worker?.closed;
  };
  process.once("exit", stop);

  async function start(device, modelId, signal) {
    const url = `http://127.0.0.1:${await freePort()}`;
    const child = spawnProcess(executable, [
      "-m", model, "--host", "127.0.0.1", "--port", new URL(url).port,
      "-ngl", device === "gpu" ? "all" : "0", "-t", "4", "-c", "2048", "--parallel", "1",
      ...(device === "cpu" ? ["--device", "none"] : ["-lv", "4"]),
    ], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    const worker = { child, url, modelId, requested: device, closed: new Promise(resolve => child.once("close", resolve)) };
    current = worker;
    let log = "";
    let failure;
    let gpuOffloaded = false;
    child.on("error", error => { failure = error; });
    for (const stream of [child.stderr, child.stdout]) {
      stream.on("data", chunk => {
        const output = log.slice(-128) + chunk;
        if (device === "gpu" && !gpuOffloaded) gpuOffloaded = GPU_OFFLOAD.test(output);
        log = (log + chunk).slice(-65536);
      });
    }
    try {
      for (let attempt = 0; attempt < 160; attempt++) {
        signal?.throwIfAborted();
        if (failure || child.exitCode !== null || child.signalCode) throw failure || new Error("模型启动失败");
        const ready = await fetch(url + "/health", { signal: AbortSignal.timeout(350) }).then(r => r.ok, () => false);
        if (ready) {
          if (device === "gpu" && !gpuOffloaded) throw new Error("模型未使用 GPU，请检查推理运行程序、显卡驱动与显存");
          worker.device = device;
          return worker;
        }
        await delay(250);
      }
      throw new Error("模型启动超时");
    } catch (error) {
      console.warn("[yt-ds] llama-server:", log.slice(-1500));
      await stop();
      throw error;
    }
  }

  return function translate({ device, text, target, context, signal }) {
    const task = queue.then(async () => {
      signal?.throwIfAborted();
      if (!executable || !model) throw new Error("请配置 YTDS_LLAMA_SERVER 和 YTDS_TRANSLATION_MODEL");
      const info = await stat(model);
      const modelId = createHash("sha256").update(JSON.stringify([model, info.size, info.mtimeMs])).digest("hex").slice(0, 24);
      if (!current || current.modelId !== modelId || current.child.exitCode !== null || current.child.signalCode
        || (device !== "auto" && current.requested !== device) || (device === "auto" && !current.automatic)) {
        await stop();
        if (device === "auto") {
          try { await start("gpu", modelId, signal); }
          catch { signal?.throwIfAborted(); await start("cpu", modelId, signal); }
          current.automatic = true;
        } else {
          await start(device, modelId, signal);
        }
      }
      const result = { device: current.device, modelId };
      if (!text) return result;
      const language = target === "zh" ? "Simplified Chinese" : "English";
      const previous = context?.previous ?? [];
      const next = context?.next ?? [];
      const outputRules = `Translate [Source Text] faithfully and completely into ${language}. Return only its translation, with no introduction, labels, explanations, notes, or Markdown. Do not add speaker markers.`;
      const plainPrompt = `${outputRules}\n\n[Source Text]\n${text}`;
      const reference = [...previous, ...next].join("\n");
      const contextualPrompt = `[Background Information]\n${reference}\n\n${outputRules} Use the background only to understand the source.\n\n[Source Text]\n${text}`;
      const complete = async prompt => {
        const response = await fetch(current.url + "/v1/chat/completions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: AbortSignal.any([AbortSignal.timeout(60000), ...(signal ? [signal] : [])]),
          body: JSON.stringify({
            messages: [{ role: "user", content: prompt }],
            temperature: 0, max_tokens: 384,
          }),
        });
        if (!response.ok) throw new Error(`本机推理失败（HTTP ${response.status}）`);
        const choice = (await response.json()).choices?.[0];
        const translated = choice?.message?.content?.trim();
        if (!translated || choice.finish_reason === "length") throw new Error("模型没有返回完整译文");
        return translated;
      };
      const hasContext = previous.length || next.length;
      let translated = await complete(hasContext ? contextualPrompt : plainPrompt);
      if (hasContext && (timeline.hasExtraSpeakerMarkers(text, translated) || timeline.hasTranslationInstructions(text, translated))) {
        translated = await complete(plainPrompt);
      }
      if (timeline.hasTranslationInstructions(text, translated)) throw new Error("模型返回了翻译说明，请重试当前视频");
      return { ...result, text: translated };
    });
    queue = task.catch(() => {});
    return task;
  };
}
