/* Dedicated Web Worker for opt-in Kokoro-82M neural TTS (/read).
   Runs ONNX Runtime Web WASM strictly from same-origin /kokoro/ while
   fetching quantized model weights (~86 MB, q8) from Hugging Face once
   and caching them in the browser's Cache API. */
import { env, KokoroTTS } from "/kokoro/kokoro.web.js";

const MODEL_ID = "onnx-community/Kokoro-82M-v1.0-ONNX";

env.wasmPaths = "/kokoro/";

let ttsPromise = null;

function ensureTts() {
  if (ttsPromise) return ttsPromise;
  const fileProgress = new Map();

  const report = (info) => {
    if (!info || typeof info !== "object") return;
    if (info.status === "progress" && info.file) {
      fileProgress.set(info.file, {
        loaded: Number(info.loaded) || 0,
        total: Number(info.total) || 0,
      });
      let loaded = 0;
      let total = 0;
      for (const p of fileProgress.values()) {
        loaded += p.loaded;
        total += p.total;
      }
      const fraction = total > 0 ? Math.min(0.99, loaded / total) : 0;
      self.postMessage({
        type: "progress",
        status: "downloading",
        file: info.file,
        loaded,
        total,
        fraction,
      });
    } else if (info.status === "initiate") {
      self.postMessage({
        type: "progress",
        status: "initiate",
        file: info.file || "",
        fraction: 0.02,
      });
    } else if (info.status === "done") {
      self.postMessage({
        type: "progress",
        status: "done",
        file: info.file || "",
      });
    }
  };

  ttsPromise = KokoroTTS.from_pretrained(MODEL_ID, {
    dtype: "q8",
    device: "wasm",
    progress_callback: report,
  }).catch((err) => {
    ttsPromise = null;
    throw err;
  });
  return ttsPromise;
}

self.addEventListener("message", async (event) => {
  const msg = event.data || {};
  if (msg.type === "load") {
    try {
      await ensureTts();
      self.postMessage({ type: "ready" });
    } catch (err) {
      self.postMessage({
        type: "error",
        id: msg.id,
        message: err instanceof Error ? err.message : String(err),
      });
    }
    return;
  }

  if (msg.type === "generate") {
    try {
      const tts = await ensureTts();
      const text = String(msg.text || "").trim();
      if (!text) {
        self.postMessage({ type: "audio", id: msg.id, pcm: new ArrayBuffer(0), sampleRate: 24000 });
        return;
      }
      const out = await tts.generate(text, {
        voice: msg.voice || "af_heart",
        speed: Number(msg.speed) || 1,
      });
      const samples =
        out.audio instanceof Float32Array ? new Float32Array(out.audio) : Float32Array.from(out.audio);
      self.postMessage(
        {
          type: "audio",
          id: msg.id,
          pcm: samples.buffer,
          sampleRate: Number(out.sampling_rate) || 24000,
        },
        [samples.buffer],
      );
    } catch (err) {
      self.postMessage({
        type: "error",
        id: msg.id,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }
});
