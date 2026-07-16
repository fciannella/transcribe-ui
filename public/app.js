const DEFAULT_PROMPT = "Transcribe the following:<|audio|>";
const AUDIO_TOKEN = "<|audio|>";
const PROMPT_PRESETS = [
  DEFAULT_PROMPT,
  "Transcribe the recording in Polish. Translate if necessary.<|audio|>",
  "Listen and transcribe the audio. The recording is from the <DOMAIN> field. Terminology that may appear:",
  "Transcribe this audio with punctuation and capitalization. Include all spoken words and verbal fillers. Write numbers in their standard written form. Put speaker tags on the transcription.<|audio|>",
];

const els = {
  messages: document.getElementById("messages"),
  modelName: document.getElementById("modelName"),
  status: document.getElementById("status"),
  composer: document.getElementById("composer"),
  prompt: document.getElementById("promptInput"),
  system: document.getElementById("systemInput"),
  maxTokens: document.getElementById("maxTokens"),
  temperature: document.getElementById("temperature"),
  record: document.getElementById("recordButton"),
  upload: document.getElementById("uploadButton"),
  uploadInput: document.getElementById("audioUpload"),
  youtube: document.getElementById("youtubeButton"),
  youtubeDialog: document.getElementById("youtubeDialog"),
  youtubeForm: document.getElementById("youtubeForm"),
  youtubeUrl: document.getElementById("youtubeUrl"),
  youtubeCancel: document.getElementById("youtubeCancelButton"),
  youtubeCloseDialog: document.getElementById("youtubeCloseDialogButton"),
  youtubeSubmit: document.getElementById("youtubeSubmitButton"),
  youtubePlayer: document.getElementById("youtubePlayer"),
  youtubeFrame: document.getElementById("youtubeFrame"),
  youtubePlayerClose: document.getElementById("youtubePlayerClose"),
  audioToken: document.getElementById("audioTokenButton"),
  clear: document.getElementById("clearButton"),
  send: document.getElementById("sendButton"),
  promptPresets: Array.from(document.querySelectorAll("[data-prompt-preset]")),
  audioList: document.getElementById("audioList"),
  waveformBars: Array.from(document.querySelectorAll("#recordWaveform span")),
};

const state = {
  busy: false,
  recording: false,
  recorder: null,
  chunks: [],
  stream: null,
  audios: [],
  nextAudioId: 1,
  discardRecording: false,
  meter: null,
  meterFrame: 0,
  meterLevel: 0,
  messages: [],
};

init();

async function init() {
  renderMessages();
  bindEvents();
  await loadConfig();
  await checkHealth();
}

function bindEvents() {
  els.composer.addEventListener("submit", async (event) => {
    event.preventDefault();
    await sendMessage();
  });

  els.record.addEventListener("click", async () => {
    if (state.recording) {
      stopRecording();
    } else {
      await startRecording();
    }
  });

  els.upload.addEventListener("click", () => {
    els.uploadInput.click();
  });

  els.uploadInput.addEventListener("change", async () => {
    await attachUploadedAudios(els.uploadInput.files || []);
    els.uploadInput.value = "";
  });

  els.youtube.addEventListener("click", () => {
    openYoutubeDialog();
  });

  els.youtubeForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    await transcribeYoutubeUrl();
  });

  els.youtubeCancel.addEventListener("click", () => {
    closeYoutubeDialog();
  });

  els.youtubeCloseDialog.addEventListener("click", () => {
    closeYoutubeDialog();
  });

  els.youtubeDialog.addEventListener("cancel", () => {
    closeYoutubeDialog();
  });

  els.youtubePlayerClose.addEventListener("click", () => {
    closeYoutubePlayer();
  });

  els.audioToken.addEventListener("click", () => {
    insertAudioToken();
  });

  els.prompt.addEventListener("dragenter", handlePromptDrag);
  els.prompt.addEventListener("dragover", handlePromptDrag);
  els.prompt.addEventListener("dragleave", () => {
    els.prompt.classList.remove("drag-over");
  });
  els.prompt.addEventListener("drop", async (event) => {
    await handlePromptDrop(event);
  });
  els.prompt.addEventListener("input", () => {
    if (state.audios.length) {
      setStatus(audioStatusText(), "ready");
    }
  });

  els.clear.addEventListener("click", () => {
    clearConversation();
  });

  for (const button of els.promptPresets) {
    button.addEventListener("click", () => {
      applyPromptPreset(Number(button.dataset.promptPreset));
    });
  }
}

function openYoutubeDialog() {
  els.youtubeUrl.value = "";
  if (typeof els.youtubeDialog.showModal === "function") {
    els.youtubeDialog.showModal();
    window.setTimeout(() => els.youtubeUrl.focus(), 0);
    return;
  }

  const url = window.prompt("YouTube URL");
  if (url) {
    els.youtubeUrl.value = url;
    void transcribeYoutubeUrl();
  }
}

function closeYoutubeDialog() {
  if (els.youtubeDialog.open) {
    els.youtubeDialog.close();
  }
}

async function transcribeYoutubeUrl() {
  const url = els.youtubeUrl.value.trim();
  if (!url) {
    setStatus("Paste a YouTube URL first", "error");
    els.youtubeUrl.focus();
    return;
  }

  closeYoutubeDialog();
  setBusy(true);
  setStatus("Preparing YouTube audio", "ready");

  try {
    const response = await fetch("/api/youtube", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url }),
    });

    if (!response.ok) {
      throw new Error(await readErrorResponse(response));
    }

    const payload = await response.json();
    if (!payload?.audio?.data) {
      throw new Error("YouTube audio extraction returned no audio");
    }

    clearAudioAttachments({ silent: true });
    attachAudio(audioFromBase64(payload.audio.data, "audio/wav", payload.duration), payload.filename || "youtube-audio.wav", { silent: true });
    if (payload.embedUrl) {
      showYoutubePlayer(payload.embedUrl);
    }
    els.prompt.value = promptForSingleAudioSend();
    setStatus("YouTube audio attached. Edit the prompt, then Send.", "ready");
  } catch (error) {
    setStatus(error.message, "error");
  } finally {
    setBusy(false);
  }
}

function promptForSingleAudioSend() {
  const prompt = els.prompt.value.trim();
  if (countAudioTokens(prompt) === 1) {
    return prompt;
  }
  return DEFAULT_PROMPT;
}

function showYoutubePlayer(embedUrl) {
  const url = youtubePlayerUrl(embedUrl);
  if (!url) {
    return;
  }
  els.youtubeFrame.src = url;
  els.youtubePlayer.hidden = false;
}

function closeYoutubePlayer() {
  els.youtubePlayer.hidden = true;
  els.youtubeFrame.src = "";
}

function youtubePlayerUrl(embedUrl) {
  try {
    const url = new URL(embedUrl);
    url.searchParams.set("rel", "0");
    return url.toString();
  } catch {
    return "";
  }
}

async function loadConfig() {
  try {
    const response = await fetch("/api/config");
    const config = await response.json();
    els.modelName.textContent = config.model;
    els.maxTokens.value = config.defaultMaxTokens;
    els.temperature.value = config.defaultTemperature;
  } catch {
    els.modelName.textContent = "n3nt-step-12800";
  }
}

async function checkHealth() {
  setStatus("Connecting");
  try {
    const response = await fetch("/api/health");
    if (!response.ok) {
      throw new Error(`vLLM health returned ${response.status}`);
    }
    setStatus("Ready", "ready");
  } catch (error) {
    setStatus(formatRecordingError(error), "error");
  }
}

async function startRecording() {
  const supportError = getRecordingSupportError();
  if (supportError) {
    setStatus(supportError, "error");
    return;
  }

  try {
    state.stream = await getAudioStream();
    startAudioMeter(state.stream);
    const mimeType = pickMimeType();
    state.recorder = new MediaRecorder(state.stream, mimeType ? { mimeType } : undefined);
    state.chunks = [];

    state.recorder.addEventListener("dataavailable", (event) => {
      if (event.data.size > 0) {
        state.chunks.push(event.data);
      }
    });

    state.recorder.addEventListener("stop", async () => {
      try {
        if (state.discardRecording) {
          state.discardRecording = false;
          setStatus(audioStatusText(), "ready");
          return;
        }
        const recorded = new Blob(state.chunks, { type: state.recorder.mimeType || "audio/webm" });
        const wav = await blobToWav(recorded);
        attachAudio(wav, "speechlm-recording.wav");
      } catch (error) {
        setStatus(error.message, "error");
      } finally {
        cleanupRecordingResources();
      }
    });

    state.recorder.start();
    state.recording = true;
    els.record.classList.add("recording");
    els.record.querySelector(".record-label").textContent = "Stop";
    setStatus("Recording", "ready");
  } catch (error) {
    cleanupRecordingResources();
    setStatus(formatRecordingError(error), "error");
  }
}

function stopRecording({ discard = false } = {}) {
  if (discard) {
    state.discardRecording = true;
  }
  if (state.recorder && state.recorder.state !== "inactive") {
    state.recorder.stop();
  } else {
    cleanupRecordingResources();
  }
  state.recording = false;
  els.record.classList.remove("recording");
  els.record.querySelector(".record-label").textContent = "Record";
}

function clearConversation() {
  if (state.recording || (state.recorder && state.recorder.state !== "inactive")) {
    stopRecording({ discard: true });
  } else {
    cleanupRecordingResources();
  }
  state.chunks = [];
  state.messages = [];
  els.prompt.value = DEFAULT_PROMPT;
  els.system.value = "";
  renderMessages();
  setStatus(audioStatusText(), "ready");
}

function cleanupRecordingResources() {
  stopAudioMeter();
  state.stream?.getTracks().forEach((track) => track.stop());
  state.stream = null;
  state.recorder = null;
}

async function sendMessage() {
  const prompt = els.prompt.value.trim();
  const attachedAudios = [...state.audios];

  if (!prompt && attachedAudios.length === 0) {
    setStatus("Prompt or audio is required", "error");
    return;
  }

  const audioTokenCount = countAudioTokens(prompt);
  if (audioTokenCount !== attachedAudios.length) {
    setStatus(formatAudioTokenMismatch(audioTokenCount, attachedAudios.length), "error");
    return;
  }

  setBusy(true);
  pushMessage("user", prompt);
  const assistantIndex = pushMessage("assistant", "", { loading: true });

  try {
    const response = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        prompt,
        system: els.system.value.trim(),
        audios: attachedAudios.map((audio) => ({
          data: audio.base64,
          format: "wav",
        })),
        max_tokens: Number(els.maxTokens.value),
        temperature: Number(els.temperature.value),
      }),
    });

    if (!response.ok) {
      throw new Error(await readErrorResponse(response));
    }

    clearAudioAttachments({ silent: true });
    els.prompt.value = "";
    const assistantText = await readAssistantStream(response, assistantIndex);
    if (!assistantText) {
      updateMessage(assistantIndex, "(empty response)");
    }
    setStatus("Ready", "ready");
  } catch (error) {
    updateMessage(assistantIndex, `Error: ${error.message}`);
    setStatus(error.message, "error");
  } finally {
    setBusy(false);
  }
}

async function readAssistantStream(response, messageIndex) {
  const reader = response.body?.getReader();
  if (!reader) {
    throw new Error("Streaming responses are unavailable in this browser");
  }

  const decoder = new TextDecoder();
  let buffer = "";
  let assistantText = "";

  const handlePayload = (payload) => {
    if (payload === "[DONE]") {
      return;
    }
    let chunk;
    try {
      chunk = JSON.parse(payload);
    } catch {
      return;
    }
    if (chunk.error) {
      throw new Error(typeof chunk.error === "string" ? chunk.error : chunk.error.message || "vLLM stream failed");
    }
    const delta = extractDeltaText(chunk);
    if (delta) {
      assistantText += delta;
      updateMessage(messageIndex, assistantText);
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      buffer = processSseEvents(buffer, handlePayload);
    }
    buffer += decoder.decode();
    processSseEvents(buffer + "\n\n", handlePayload);
  } finally {
    reader.releaseLock();
  }

  return assistantText;
}

function processSseEvents(buffer, onPayload) {
  while (true) {
    const boundary = buffer.match(/\r?\n\r?\n/);
    if (!boundary) {
      return buffer;
    }
    const event = buffer.slice(0, boundary.index);
    buffer = buffer.slice(boundary.index + boundary[0].length);
    const payload = event
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n")
      .trim();
    if (payload) {
      onPayload(payload);
    }
  }
}

function extractDeltaText(chunk) {
  const choice = chunk?.choices?.[0];
  return normalizeContent(choice?.delta?.content ?? choice?.message?.content ?? chunk?.text ?? "");
}

function normalizeContent(content) {
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map((item) => (typeof item === "string" ? item : item?.text || ""))
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

async function readErrorResponse(response) {
  const text = await response.text();
  try {
    const parsed = JSON.parse(text);
    const error = parsed.error;
    if (typeof error === "string") {
      return error;
    }
    return error?.message || parsed?.raw?.error?.message || text || `Request failed with ${response.status}`;
  } catch {
    return text || `Request failed with ${response.status}`;
  }
}

function audioFromBase64(base64, mimeType = "audio/wav", duration = NaN) {
  return {
    blob: base64ToBlob(base64, mimeType),
    base64,
    duration: Number(duration),
  };
}

function base64ToBlob(base64, mimeType) {
  const binary = atob(base64);
  const chunkSize = 0x8000;
  const chunks = [];
  for (let offset = 0; offset < binary.length; offset += chunkSize) {
    const slice = binary.slice(offset, offset + chunkSize);
    const bytes = new Uint8Array(slice.length);
    for (let index = 0; index < slice.length; index += 1) {
      bytes[index] = slice.charCodeAt(index);
    }
    chunks.push(bytes);
  }
  return new Blob(chunks, { type: mimeType });
}

function attachAudio(audio, filename = "speechlm-audio.wav", { silent = false } = {}) {
  const name = filename.toLowerCase().endsWith(".wav") ? filename : `${filename.replace(/\.[^.]+$/, "")}.wav`;
  const url = URL.createObjectURL(audio.blob);
  state.audios.push({ ...audio, id: state.nextAudioId, name, url });
  state.nextAudioId += 1;
  renderAudioList();
  if (!silent) {
    setStatus(audioStatusText(), "ready");
  }
}

async function attachUploadedAudio(file, { silent = false } = {}) {
  if (!isAudioFile(file)) {
    if (!silent) {
      setStatus("Drop or upload an audio file", "error");
    }
    return false;
  }

  try {
    if (!silent) {
      setStatus("Preparing audio", "ready");
    }
    const wav = await blobToWav(file);
    attachAudio(wav, file.name || "speechlm-upload.wav", { silent });
    return true;
  } catch (error) {
    setStatus(`Could not read audio file: ${error.message}`, "error");
    return false;
  }
}

async function attachUploadedAudios(files) {
  const audioFiles = audioFilesFrom(files);
  if (!audioFiles.length) {
    setStatus("Drop or upload an audio file", "error");
    return;
  }

  setStatus(`Preparing ${audioFiles.length} audio ${audioFiles.length === 1 ? "file" : "files"}`, "ready");
  let attached = 0;
  for (const file of audioFiles) {
    if (await attachUploadedAudio(file, { silent: true })) {
      attached += 1;
    }
  }
  if (attached > 0) {
    setStatus(audioStatusText(), "ready");
  }
}

function clearAudioAttachments({ silent = false } = {}) {
  for (const player of els.audioList.querySelectorAll("audio")) {
    player.pause();
  }
  for (const audio of state.audios) {
    if (audio.url) {
      URL.revokeObjectURL(audio.url);
    }
  }
  state.audios = [];
  state.chunks = [];
  els.uploadInput.value = "";
  renderAudioList();
  if (!silent) {
    setStatus("Ready", "ready");
  }
}

function removeAudio(id) {
  const index = state.audios.findIndex((audio) => audio.id === id);
  if (index === -1) {
    return;
  }
  const [audio] = state.audios.splice(index, 1);
  if (audio.url) {
    URL.revokeObjectURL(audio.url);
  }
  renderAudioList();
  setStatus(state.audios.length ? audioStatusText() : "Audio removed", "ready");
}

function renderAudioList() {
  els.audioList.replaceChildren();
  els.audioList.hidden = state.audios.length === 0;

  for (const audio of state.audios) {
    const item = document.createElement("article");
    item.className = "audio-object";
    item.dataset.audioId = String(audio.id);

    const label = document.createElement("div");
    label.className = "audio-object-label";
    label.textContent = `${audio.name} (${formatDuration(audio.duration)})`;

    const player = document.createElement("audio");
    player.controls = true;
    player.src = audio.url;

    const download = document.createElement("a");
    download.className = "icon-button";
    download.href = audio.url;
    download.download = audio.name;
    download.title = "Download audio";
    download.setAttribute("aria-label", `Download ${audio.name}`);
    download.innerHTML = downloadIconSvg();

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "icon-button audio-remove";
    remove.title = "Remove audio";
    remove.disabled = state.busy;
    remove.setAttribute("aria-label", `Remove ${audio.name}`);
    remove.innerHTML = removeIconSvg();
    remove.addEventListener("click", () => removeAudio(audio.id));

    item.append(label, player, download, remove);
    els.audioList.append(item);
  }
}

function audioStatusText() {
  if (state.audios.length === 0) {
    return "Ready";
  }
  const audioCount = state.audios.length;
  const tokenCount = countAudioTokens(els.prompt.value || "");
  const audioLabel = `${audioCount} audio object${audioCount === 1 ? "" : "s"}`;
  if (tokenCount === audioCount) {
    return `${audioLabel} attached`;
  }
  return `${audioLabel} attached; ${tokenCount} <|audio|> token${tokenCount === 1 ? "" : "s"}`;
}

function formatAudioTokenMismatch(tokenCount, audioCount) {
  return `Found ${tokenCount} <|audio|> token${tokenCount === 1 ? "" : "s"} but ${audioCount} audio object${audioCount === 1 ? "" : "s"}. Match them before sending.`;
}

function formatDuration(duration) {
  if (!Number.isFinite(duration)) {
    return "unknown duration";
  }
  if (duration < 60) {
    return `${duration.toFixed(1)}s`;
  }
  const minutes = Math.floor(duration / 60);
  const seconds = Math.round(duration % 60).toString().padStart(2, "0");
  return `${minutes}:${seconds}`;
}

function downloadIconSvg() {
  return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="M7 10l5 5 5-5"/><path d="M12 15V3"/></svg>';
}

function removeIconSvg() {
  return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';
}

function setBusy(value) {
  state.busy = value;
  els.send.disabled = value;
  els.record.disabled = value;
  els.upload.disabled = value;
  els.youtube.disabled = value;
  els.youtubeUrl.disabled = value;
  els.youtubeSubmit.disabled = value;
  els.audioToken.disabled = value;
  els.clear.disabled = value;
  els.prompt.disabled = value;
  els.system.disabled = value;
  els.maxTokens.disabled = value;
  els.temperature.disabled = value;
  for (const button of els.promptPresets) {
    button.disabled = value;
  }
  for (const button of els.audioList.querySelectorAll("button.audio-remove")) {
    button.disabled = value;
  }
  if (value) {
    setStatus("Generating", "ready");
  }
}

function applyPromptPreset(index) {
  const preset = PROMPT_PRESETS[index];
  if (!preset) {
    return;
  }
  els.prompt.value = preset;
  els.prompt.focus();
  els.prompt.setSelectionRange(els.prompt.value.length, els.prompt.value.length);
  if (state.audios.length) {
    setStatus(audioStatusText(), "ready");
  }
}

function pushMessage(role, text, { loading = false } = {}) {
  state.messages.push({ role, text, loading });
  renderMessages();
  return state.messages.length - 1;
}

function updateMessage(index, text) {
  if (!state.messages[index]) {
    return;
  }
  state.messages[index].text = text;
  state.messages[index].loading = false;
  const body = els.messages.children[index]?.querySelector(".message-body");
  if (body) {
    renderMessageBody(body, state.messages[index]);
    els.messages.scrollTop = els.messages.scrollHeight;
  } else {
    renderMessages();
  }
}

function renderMessages() {
  els.messages.replaceChildren();
  for (const message of state.messages) {
    const item = document.createElement("article");
    item.className = `message ${message.role}`;

    const label = document.createElement("div");
    label.className = "message-label";
    label.textContent = message.role;

    const body = document.createElement("div");
    renderMessageBody(body, message);

    item.append(label, body);
    els.messages.append(item);
  }
  els.messages.scrollTop = els.messages.scrollHeight;
}

function renderMessageBody(container, message) {
  container.className = "message-body";
  container.removeAttribute("aria-label");
  container.replaceChildren();

  if (message.loading) {
    container.classList.add("typing");
    renderTypingDots(container);
    return;
  }

  const speakerTurns = message.role === "assistant" ? parseSpeakerTurns(message.text) : [];
  if (speakerTurns.length) {
    renderSpeakerTurns(container, speakerTurns);
    return;
  }

  container.textContent = message.text;
}

function parseSpeakerTurns(text) {
  const pattern = /<spk:(\d+)>/g;
  let match;
  let cursor = 0;
  let speaker = null;
  const turns = [];

  while ((match = pattern.exec(text)) !== null) {
    const segment = text.slice(cursor, match.index).trim();
    if (segment) {
      turns.push({ speaker, text: segment });
    }
    speaker = Number(match[1]);
    cursor = pattern.lastIndex;
  }

  if (speaker === null) {
    return [];
  }

  const tail = text.slice(cursor).trim();
  if (tail) {
    turns.push({ speaker, text: tail });
  }
  return turns.filter((turn) => turn.speaker !== null);
}

function renderSpeakerTurns(container, turns) {
  container.classList.add("speaker-formatted");
  const transcript = document.createElement("div");
  transcript.className = "speaker-transcript";

  for (const turn of turns) {
    const line = document.createElement("div");
    line.className = `speaker-transcript-line speaker-${speakerColorIndex(turn.speaker)}`;

    const label = document.createElement("span");
    label.className = "speaker-label";
    label.textContent = `spk:${turn.speaker}`;

    const text = document.createElement("span");
    text.className = "speaker-text";
    text.textContent = turn.text;

    line.append(label, text);
    transcript.append(line);
  }

  container.append(transcript);
}

function speakerColorIndex(speaker) {
  return Number.isInteger(speaker) && speaker >= 0 && speaker <= 3 ? String(speaker) : "other";
}

function renderTypingDots(container) {
  container.setAttribute("aria-label", "Assistant is preparing a response");
  for (let index = 0; index < 3; index += 1) {
    const dot = document.createElement("span");
    dot.className = "typing-dot";
    dot.style.setProperty("--dot-index", String(index));
    container.append(dot);
  }
}

function setStatus(text, kind = "") {
  els.status.textContent = text;
  els.status.className = `status ${kind}`.trim();
}

function countAudioTokens(text) {
  return text.split(AUDIO_TOKEN).length - 1;
}

function insertAudioToken() {
  const start = els.prompt.selectionStart ?? els.prompt.value.length;
  const end = els.prompt.selectionEnd ?? start;
  const before = els.prompt.value.slice(0, start);
  const after = els.prompt.value.slice(end);
  const prefix = before && !/\s$/.test(before) ? " " : "";
  const suffix = after && !/^\s/.test(after) ? " " : "";
  const insertion = `${prefix}${AUDIO_TOKEN}${suffix}`;
  els.prompt.value = `${before}${insertion}${after}`;
  const cursor = before.length + prefix.length + AUDIO_TOKEN.length;
  els.prompt.focus();
  els.prompt.setSelectionRange(cursor, cursor);
  if (state.audios.length) {
    setStatus(audioStatusText(), "ready");
  }
}

function handlePromptDrag(event) {
  if (containsAudioFile(event.dataTransfer?.items || event.dataTransfer?.files || [])) {
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    els.prompt.classList.add("drag-over");
  }
}

async function handlePromptDrop(event) {
  const files = audioFilesFrom(event.dataTransfer?.files || []);
  if (!files.length) {
    return;
  }
  event.preventDefault();
  els.prompt.classList.remove("drag-over");
  await attachUploadedAudios(files);
}

function containsAudioFile(items) {
  return Array.from(items).some((item) => {
    const type = item.type || "";
    const file = typeof item.getAsFile === "function" ? item.getAsFile() : item;
    return type.startsWith("audio/") || isAudioFile(file);
  });
}

function audioFilesFrom(files) {
  return Array.from(files).filter(isAudioFile);
}

function isAudioFile(file) {
  return Boolean(file) && (file.type.startsWith("audio/") || /\.(aac|aiff?|flac|m4a|mp3|ogg|opus|wav|webm)$/i.test(file.name || ""));
}

function startAudioMeter(stream) {
  stopAudioMeter();
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) {
    setWaveformLevel(0);
    return;
  }

  const context = new AudioContextClass();
  const analyser = context.createAnalyser();
  analyser.fftSize = 256;
  analyser.smoothingTimeConstant = 0.82;
  const source = context.createMediaStreamSource(stream);
  source.connect(analyser);

  state.meter = {
    context,
    analyser,
    source,
    samples: new Uint8Array(analyser.fftSize),
  };
  updateWaveform();
}

function updateWaveform() {
  if (!state.meter) {
    setWaveformLevel(0);
    return;
  }

  const { analyser, samples } = state.meter;
  analyser.getByteTimeDomainData(samples);
  let sumSquares = 0;
  for (const sample of samples) {
    const centered = (sample - 128) / 128;
    sumSquares += centered * centered;
  }
  const rms = Math.sqrt(sumSquares / samples.length);
  const level = Math.min(1, Math.max(0, (rms - 0.012) * 8.5));
  state.meterLevel = state.meterLevel * 0.72 + level * 0.28;
  setWaveformLevel(state.meterLevel);
  state.meterFrame = requestAnimationFrame(updateWaveform);
}

function setWaveformLevel(level) {
  const time = performance.now();
  const mid = (els.waveformBars.length - 1) / 2;
  els.waveformBars.forEach((bar, index) => {
    const distance = Math.abs(index - mid) / Math.max(1, mid);
    const centerWeight = 1 - distance;
    const motion = (Math.sin(time / 120 + index * 0.95) + 1) / 2;
    const height = 2 + level * (5 + centerWeight * 16 + motion * 9);
    bar.style.setProperty("--bar-height", `${Math.max(2, Math.min(28, height)).toFixed(1)}px`);
    bar.style.opacity = String(0.32 + level * 0.58);
  });
}

function stopAudioMeter() {
  if (state.meterFrame) {
    cancelAnimationFrame(state.meterFrame);
    state.meterFrame = 0;
  }
  state.meter?.source?.disconnect();
  state.meter?.context?.close?.();
  state.meter = null;
  state.meterLevel = 0;
  setWaveformLevel(0);
}

function getRecordingSupportError() {
  if (!window.isSecureContext && !isLocalHostname(location.hostname)) {
    if (location.protocol === "https:") {
      return "Microphone access needs a trusted HTTPS certificate. Trust the demo certificate, then reload this page.";
    }
    return `Microphone access requires HTTPS for this hostname. Open ${remoteHttpsUrl()} instead of ${location.origin}.`;
  }

  if (!window.MediaRecorder) {
    return "Audio recording requires the MediaRecorder API. Use current Chrome, Edge, or Firefox.";
  }

  const hasModernGetUserMedia = Boolean(navigator.mediaDevices?.getUserMedia);
  const hasLegacyGetUserMedia = Boolean(navigator.getUserMedia || navigator.webkitGetUserMedia || navigator.mozGetUserMedia);
  if (hasModernGetUserMedia || hasLegacyGetUserMedia) {
    return "";
  }

  return "Microphone capture is unavailable in this browser context.";
}

function remoteHttpsUrl() {
  const port = location.port === "3000" ? "3443" : location.port || "3443";
  return `https://${location.hostname}:${port}${location.pathname}${location.search}`;
}

function isLocalHostname(hostname) {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1" || hostname === "[::1]";
}

function getAudioStream() {
  if (navigator.mediaDevices?.getUserMedia) {
    return navigator.mediaDevices.getUserMedia({ audio: true });
  }

  const legacyGetUserMedia = navigator.getUserMedia || navigator.webkitGetUserMedia || navigator.mozGetUserMedia;
  return new Promise((resolve, reject) => {
    legacyGetUserMedia.call(navigator, { audio: true }, resolve, reject);
  });
}

function formatRecordingError(error) {
  if (error?.name === "NotAllowedError" || error?.name === "PermissionDeniedError") {
    return "Microphone permission was denied. Allow microphone access in Chrome and try again.";
  }
  if (error?.name === "NotFoundError" || error?.name === "DevicesNotFoundError") {
    return "No microphone was found.";
  }
  if (error?.name === "NotReadableError" || error?.name === "TrackStartError") {
    return "The microphone is already in use or cannot be opened.";
  }
  if (error?.name === "SecurityError") {
    return "Microphone access is blocked for this origin. Open http://localhost:3000 or serve the demo over HTTPS.";
  }
  return error?.message || "Could not start recording.";
}

function pickMimeType() {
  const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"];
  return candidates.find((type) => MediaRecorder.isTypeSupported(type)) || "";
}

async function blobToWav(blob) {
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass || !window.OfflineAudioContext) {
    throw new Error("Audio conversion is unavailable in this browser");
  }

  const arrayBuffer = await blob.arrayBuffer();
  const context = new AudioContextClass();
  const decoded = await context.decodeAudioData(arrayBuffer.slice(0));

  const sampleRate = 16000;
  const channels = decoded.numberOfChannels;
  const mono = context.createBuffer(1, decoded.length, decoded.sampleRate);
  const monoData = mono.getChannelData(0);
  for (let ch = 0; ch < channels; ch += 1) {
    const data = decoded.getChannelData(ch);
    for (let i = 0; i < data.length; i += 1) {
      monoData[i] += data[i] / channels;
    }
  }

  await context.close();

  const targetLength = Math.ceil((mono.duration || decoded.duration) * sampleRate);
  const offline = new OfflineAudioContext(1, targetLength, sampleRate);
  const source = offline.createBufferSource();
  source.buffer = mono;
  source.connect(offline.destination);
  source.start(0);
  const rendered = await offline.startRendering();
  const wavBuffer = encodeWav(rendered.getChannelData(0), sampleRate);
  const wavBlob = new Blob([wavBuffer], { type: "audio/wav" });

  return {
    blob: wavBlob,
    base64: arrayBufferToBase64(wavBuffer),
    duration: rendered.duration,
  };
}

function encodeWav(samples, sampleRate) {
  const bytesPerSample = 2;
  const blockAlign = bytesPerSample;
  const buffer = new ArrayBuffer(44 + samples.length * bytesPerSample);
  const view = new DataView(buffer);

  writeString(view, 0, "RIFF");
  view.setUint32(4, 36 + samples.length * bytesPerSample, true);
  writeString(view, 8, "WAVE");
  writeString(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeString(view, 36, "data");
  view.setUint32(40, samples.length * bytesPerSample, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i += 1) {
    const sample = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
    offset += 2;
  }
  return buffer;
}

function writeString(view, offset, value) {
  for (let i = 0; i < value.length; i += 1) {
    view.setUint8(offset + i, value.charCodeAt(i));
  }
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}
