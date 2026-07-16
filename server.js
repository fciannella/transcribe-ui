import express from "express";
import fs from "node:fs";
import os from "node:os";
import { execFile as execFileCallback } from "node:child_process";
import { randomUUID } from "node:crypto";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import selfsigned from "selfsigned";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const execFile = promisify(execFileCallback);

const app = express();
const port = Number(process.env.PORT || 3000);
const httpsPort = Number(process.env.HTTPS_PORT || 3443);
const enableHttps = process.env.ENABLE_HTTPS !== "0";
const publicHost = process.env.PUBLIC_HOST || "aiapps-030826.dyn.nvidia.com";
const certDir = process.env.CERT_DIR || "/certs";
const certPath = process.env.TLS_CERT_PATH || path.join(certDir, "frontend-cert.pem");
const keyPath = process.env.TLS_KEY_PATH || path.join(certDir, "frontend-key.pem");
const vllmUrl = (process.env.VLLM_URL || "http://localhost:8000").replace(/\/$/, "");
const upstreamApiKey = String(process.env.VLLM_API_KEY || process.env.NVCF_API_KEY || "").trim();
const modelName = process.env.MODEL_NAME || "n3nt-step-12800";
const defaultMaxTokens = Number(process.env.MAX_TOKENS || 16384);
const defaultTemperature = Number(process.env.TEMPERATURE || 0);
const audioToken = "<|audio|>";
const maxAudioItems = Number(process.env.MAX_AUDIO_ITEMS || 6);
const maxYoutubeDurationSeconds = Number(process.env.YOUTUBE_MAX_DURATION_SECONDS || 3600);
const maxYoutubeAudioBytes = Number(process.env.YOUTUBE_MAX_AUDIO_BYTES || 180 * 1024 * 1024);
const youtubeCookiesFile = String(process.env.YOUTUBE_COOKIES_FILE || "").trim();
const youtubeCookiesFromBrowser = String(process.env.YOUTUBE_COOKIES_FROM_BROWSER || "").trim();
const youtubeExtractorArgs = String(process.env.YOUTUBE_EXTRACTOR_ARGS || "").trim();
const youtubeJsRuntimes = String(process.env.YOUTUBE_JS_RUNTIMES || "node").trim();
const youtubeRemoteComponents = String(process.env.YOUTUBE_REMOTE_COMPONENTS || "ejs:github").trim();

app.use(express.json({ limit: "256mb" }));
app.use(express.static(path.join(__dirname, "public")));

app.get("/n3nt-demo-cert.pem", (_req, res) => {
  if (!fs.existsSync(certPath)) {
    res.status(404).send("Certificate has not been generated yet.");
    return;
  }
  res.type("application/x-pem-file").send(fs.readFileSync(certPath, "utf8"));
});

app.get("/api/config", (_req, res) => {
  res.json({
    model: modelName,
    defaultMaxTokens,
    defaultTemperature,
  });
});

app.get("/api/health", async (_req, res) => {
  try {
    const upstream = await fetch(`${vllmUrl}/v1/models`, {
      headers: upstreamHeaders(),
      signal: AbortSignal.timeout(5000),
    });
    const body = await upstream.text();
    res.status(upstream.ok ? 200 : 502).type("application/json").send(body);
  } catch (error) {
    res.status(502).json({ ok: false, error: error.message });
  }
});


app.post("/api/youtube", async (req, res) => {
  let url;
  try {
    url = normalizeYouTubeUrl(String(req.body.url || ""));
  } catch (error) {
    res.status(400).json({ error: error.message });
    return;
  }

  let tmpDir = "";
  try {
    tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "n3nt-youtube-"));
    const info = await getYouTubeInfo(url, tmpDir);
    const duration = Number(info.duration || 0);

    if (Number.isFinite(duration) && duration > maxYoutubeDurationSeconds) {
      res.status(413).json({
        error: `YouTube video is ${formatDuration(duration)}, which exceeds the ${formatDuration(maxYoutubeDurationSeconds)} limit.`,
      });
      return;
    }

    const wavPath = await downloadYouTubeWav(url, tmpDir);
    const stat = await fs.promises.stat(wavPath);
    if (stat.size > maxYoutubeAudioBytes) {
      res.status(413).json({ error: "Extracted YouTube audio is too large for this demo." });
      return;
    }

    const title = String(info.title || "YouTube audio");
    const data = await fs.promises.readFile(wavPath, "base64");
    res.json({
      title,
      duration: Number.isFinite(duration) && duration > 0 ? duration : null,
      webpageUrl: info.webpage_url || url,
      embedUrl: youTubeEmbedUrl(info.webpage_url || url),
      filename: `${sanitizeFilename(title)}.wav`,
      audio: {
        data,
        format: "wav",
      },
    });
  } catch (error) {
    const status = Number.isInteger(error.status) ? error.status : 502;
    res.status(status).json({ error: commandErrorMessage(error) });
  } finally {
    if (tmpDir) {
      await fs.promises.rm(tmpDir, { recursive: true, force: true });
    }
  }
});

app.post("/api/chat", async (req, res) => {
  const prompt = String(req.body.prompt || "").trim();
  const system = String(req.body.system || "").trim();
  const audioItems = normalizeAudioItems(req.body.audios ?? req.body.audio);
  const maxTokens = clampNumber(req.body.max_tokens, 1, 16384, defaultMaxTokens);
  const temperature = clampNumber(req.body.temperature, 0, 2, defaultTemperature);

  if (!prompt && audioItems.length === 0) {
    res.status(400).json({ error: "Prompt or audio is required." });
    return;
  }
  if (audioItems.length > maxAudioItems) {
    res.status(400).json({ error: `At most ${maxAudioItems} audio objects are supported.` });
    return;
  }

  const audioTokenCount = countAudioTokens(prompt);
  if (audioTokenCount !== audioItems.length) {
    res.status(400).json({
      error: `Found ${audioTokenCount} <|audio|> token${audioTokenCount === 1 ? "" : "s"} but ${audioItems.length} audio object${audioItems.length === 1 ? "" : "s"}. Match them before sending.`,
    });
    return;
  }

  const content = buildContent(prompt, audioItems);

  const messages = [];
  if (system) {
    messages.push({ role: "system", content: system });
  }
  messages.push({ role: "user", content });

  const payload = {
    model: modelName,
    messages,
    max_tokens: maxTokens,
    temperature,
    stream: true,
  };

  try {
    const upstream = await fetch(`${vllmUrl}/v1/chat/completions`, {
      method: "POST",
      headers: upstreamHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15 * 60 * 1000),
    });

    if (!upstream.ok) {
      const rawText = await upstream.text();
      let raw;
      try {
        raw = JSON.parse(rawText);
      } catch {
        raw = { text: rawText };
      }
      res.status(upstream.status).json({
        error: raw?.error?.message || rawText || `vLLM returned ${upstream.status}`,
        raw,
      });
      return;
    }

    res.status(200);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();

    if (!upstream.body) {
      res.write(`data: ${JSON.stringify({ error: "vLLM returned an empty stream." })}\n\n`);
      res.write("data: [DONE]\n\n");
      res.end();
      return;
    }

    const reader = upstream.body.getReader();
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) {
          break;
        }
        if (res.writableEnded) {
          break;
        }
        res.write(Buffer.from(value));
      }
    } catch (error) {
      if (!res.writableEnded) {
        res.write(`data: ${JSON.stringify({ error: error.message })}\n\n`);
        res.write("data: [DONE]\n\n");
      }
    } finally {
      reader.releaseLock();
      if (!res.writableEnded) {
        res.end();
      }
    }
  } catch (error) {
    if (res.headersSent) {
      res.write(`data: ${JSON.stringify({ error: error.message })}\n\n`);
      res.write("data: [DONE]\n\n");
      res.end();
      return;
    }
    res.status(502).json({ error: error.message });
  }
});

// Vercel invokes the exported Express application as a function and manages
// HTTP ports and TLS. Local and container deployments still need listeners.
if (!process.env.VERCEL) {
  http.createServer(app).listen(port, "0.0.0.0", () => {
    console.log(`Frontend listening on http://0.0.0.0:${port}`);
    console.log(`Proxying vLLM at ${vllmUrl}`);
  });

  if (enableHttps) {
    const credentials = getTlsCredentials();
    https.createServer(credentials, app).listen(httpsPort, "0.0.0.0", () => {
      const host = publicHost || "localhost";
      console.log(`Frontend listening on https://0.0.0.0:${httpsPort}`);
      console.log(`Remote recording URL: https://${host}:${httpsPort}`);
      console.log(`Demo certificate: ${certPath}`);
    });
  }
}

export default app;

function getTlsCredentials() {
  fs.mkdirSync(certDir, { recursive: true });
  if (!fs.existsSync(certPath) || !fs.existsSync(keyPath)) {
    const generated = selfsigned.generate([{ name: "commonName", value: publicHost || "localhost" }], {
      days: 365,
      keySize: 2048,
      algorithm: "sha256",
      extensions: [
        { name: "basicConstraints", cA: false },
        { name: "keyUsage", digitalSignature: true, keyEncipherment: true },
        { name: "extKeyUsage", serverAuth: true },
        { name: "subjectAltName", altNames: tlsAltNames() },
      ],
    });
    fs.writeFileSync(certPath, generated.cert, { mode: 0o644 });
    fs.writeFileSync(keyPath, generated.private, { mode: 0o600 });
  }
  return {
    cert: fs.readFileSync(certPath),
    key: fs.readFileSync(keyPath),
  };
}

function tlsAltNames() {
  const hosts = new Set(["localhost"]);
  for (const host of [publicHost, ...(process.env.TLS_ALT_NAMES || "").split(",")]) {
    const trimmed = host.trim();
    if (trimmed) {
      hosts.add(trimmed);
    }
  }
  const altNames = [...hosts].map((value) => ({ type: 2, value }));
  altNames.push({ type: 7, ip: "127.0.0.1" }, { type: 7, ip: "::1" });
  return altNames;
}

async function getYouTubeInfo(url, tmpDir) {
  const authArgs = await youTubeAuthArgs(tmpDir);
  const { stdout } = await runCommand("yt-dlp", ["--no-playlist", "--no-warnings", "--skip-download", "--dump-json", ...authArgs, url], {
    timeout: 120000,
    maxBuffer: 8 * 1024 * 1024,
  });
  return parseFirstJson(stdout);
}

async function downloadYouTubeWav(url, tmpDir) {
  const authArgs = await youTubeAuthArgs(tmpDir);
  await runCommand("yt-dlp", ["--no-playlist", "--no-warnings", "-f", "bestaudio/best", "-o", path.join(tmpDir, "source.%(ext)s"), ...authArgs, url], {
    timeout: 15 * 60 * 1000,
    maxBuffer: 4 * 1024 * 1024,
  });

  const sourcePath = await findDownloadedAudio(tmpDir);
  if (!sourcePath) {
    throw new Error("Could not find downloaded YouTube audio.");
  }

  const wavPath = path.join(tmpDir, "audio.wav");
  await runCommand("ffmpeg", ["-hide_banner", "-nostdin", "-y", "-i", sourcePath, "-vn", "-ac", "1", "-ar", "16000", "-f", "wav", wavPath], {
    timeout: 15 * 60 * 1000,
    maxBuffer: 4 * 1024 * 1024,
  });
  return wavPath;
}

async function youTubeAuthArgs(tmpDir) {
  const args = [];
  if (youtubeCookiesFile) {
    const workingCookiesFile = path.join(tmpDir, "cookies.txt");
    try {
      await fs.promises.access(workingCookiesFile);
    } catch {
      await fs.promises.copyFile(youtubeCookiesFile, workingCookiesFile);
    }
    args.push("--cookies", workingCookiesFile);
  }
  if (youtubeCookiesFromBrowser) {
    args.push("--cookies-from-browser", youtubeCookiesFromBrowser);
  }
  if (youtubeExtractorArgs) {
    args.push("--extractor-args", youtubeExtractorArgs);
  }
  if (youtubeJsRuntimes) {
    args.push("--js-runtimes", youtubeJsRuntimes);
  }
  if (youtubeRemoteComponents) {
    args.push("--remote-components", youtubeRemoteComponents);
  }
  return args;
}

async function runCommand(command, args, options) {
  try {
    return await execFile(command, args, options);
  } catch (error) {
    error.commandName = command;
    throw error;
  }
}

async function findDownloadedAudio(tmpDir) {
  const entries = await fs.promises.readdir(tmpDir);
  for (const name of entries) {
    if (name === "audio.wav" || name === "cookies.txt" || name.endsWith(".part") || name.endsWith(".ytdl")) {
      continue;
    }
    const filePath = path.join(tmpDir, name);
    const stat = await fs.promises.stat(filePath);
    if (stat.isFile()) {
      return filePath;
    }
  }
  return "";
}

function parseFirstJson(stdout) {
  for (const line of String(stdout || "").split(/\r?\n/).filter(Boolean)) {
    try {
      return JSON.parse(line);
    } catch {
      // yt-dlp should emit exactly one JSON line, but skip non-JSON noise defensively.
    }
  }
  throw new Error("yt-dlp did not return video metadata.");
}

function normalizeYouTubeUrl(value) {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error("Paste a YouTube URL first.");
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Paste a valid YouTube URL.");
  }

  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, "");
  const allowed = hostname === "youtu.be" || hostname === "youtube.com" || hostname.endsWith(".youtube.com") || hostname === "youtube-nocookie.com" || hostname.endsWith(".youtube-nocookie.com");
  if (!allowed || !["http:", "https:"].includes(parsed.protocol)) {
    throw new Error("Only YouTube URLs are supported.");
  }

  parsed.hash = "";
  return parsed.toString();
}

function youTubeEmbedUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return "";
  }

  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, "");
  let videoId = "";
  if (hostname === "youtu.be") {
    videoId = parsed.pathname.split("/").filter(Boolean)[0] || "";
  } else if (parsed.pathname === "/watch") {
    videoId = parsed.searchParams.get("v") || "";
  } else {
    const parts = parsed.pathname.split("/").filter(Boolean);
    if (["embed", "shorts", "live"].includes(parts[0])) {
      videoId = parts[1] || "";
    }
  }

  if (!/^[A-Za-z0-9_-]{6,}$/.test(videoId)) {
    return "";
  }
  return `https://www.youtube.com/embed/${videoId}?rel=0`;
}

function sanitizeFilename(value) {
  const clean = String(value || "")
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 90);
  return clean || `youtube-${randomUUID().slice(0, 8)}`;
}

function commandErrorMessage(error) {
  if (error?.code === "ENOENT" && error?.commandName) {
    return `${error.commandName} is not installed in the frontend container.`;
  }
  const stderr = String(error?.stderr || "").trim();
  if (stderr.includes("Sign in to confirm") && !youtubeCookiesFile && !youtubeCookiesFromBrowser) {
    return "YouTube rejected anonymous extraction from this machine. Export YouTube cookies to a Netscape-format cookies.txt file, mount it into the frontend container, and set YOUTUBE_COOKIES_FILE=/youtube-cookies/cookies.txt.";
  }
  return stderr || error?.message || "YouTube audio extraction failed.";
}

function formatDuration(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  if (hours > 0) {
    return `${hours}h ${minutes}m ${rest}s`;
  }
  return `${minutes}m ${rest}s`;
}

function countAudioTokens(text) {
  return text.split(audioToken).length - 1;
}

function upstreamHeaders(extra = {}) {
  const headers = { ...extra };
  if (upstreamApiKey) {
    headers.Authorization = `Bearer ${upstreamApiKey}`;
  } else if (vllmUrl.includes("localhost") || vllmUrl.includes("127.0.0.1") || vllmUrl.includes("vllm:")) {
    headers.Authorization = "Bearer EMPTY";
  }
  return headers;
}

function buildContent(prompt, audioItems) {
  const content = [];
  const parts = prompt.split(audioToken);

  parts.forEach((part, index) => {
    const text = part.trim();
    if (text) {
      content.push({ type: "text", text });
    }
    if (index < audioItems.length) {
      content.push(makeAudioBlock(audioItems[index]));
    }
  });

  return content;
}

function normalizeAudioItems(value) {
  const items = Array.isArray(value) ? value : value?.data ? [value] : [];
  return items
    .filter((item) => item?.data)
    .map((item) => ({
      data: item.data,
      format: item.format || "wav",
    }));
}

function makeAudioBlock(audio) {
  const audioFormat = audio.format || "wav";
  return {
    type: "audio_url",
    audio_url: {
      url: `data:audio/${audioFormat};base64,${audio.data}`,
    },
  };
}

function clampNumber(value, min, max, fallback) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, parsed));
}
