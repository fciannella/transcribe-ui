# transcribe-ui

Browser UI for sending audio transcription and chat requests to an
OpenAI-compatible SpeechLM endpoint.

The UI supports:

- Audio file upload and microphone recording
- Multiple audio attachments with `<|audio|>` prompt tokens
- YouTube audio extraction when `ffmpeg` and `yt-dlp` are installed
- Local vLLM and authenticated NVIDIA Cloud Functions endpoints

## Run locally

Requires Node.js 22 or newer.

```bash
npm install
VLLM_URL=http://localhost:8000 npm start
```

Open [http://localhost:3000](http://localhost:3000).

To use an authenticated remote endpoint:

```bash
VLLM_URL=https://your-endpoint.example.com \
NVCF_API_KEY=your-api-key \
MODEL_NAME=your-model-name \
npm start
```

The API key is read by the Node server and is never sent to the browser.
Do not commit API keys or `.env` files.

## Deploy on Vercel

Import this repository into Vercel and configure:

```text
VLLM_URL=https://your-endpoint.example.com
NVCF_API_KEY=your-api-key
MODEL_NAME=your-model-name
```

The exported Express application runs as a Vercel Function. Vercel manages the
HTTP listener and TLS, so the local HTTPS environment variables are ignored
there.

Audio sent through the function is subject to Vercel's request payload limits.
The Docker-only YouTube extraction feature also requires `ffmpeg` and `yt-dlp`,
which are not included in the standard Vercel Node runtime.

## Run with Docker

```bash
docker build -t transcribe-ui .
docker run --rm -p 3000:3000 \
  -e VLLM_URL=http://host.docker.internal:8000 \
  -e MODEL_NAME=your-model-name \
  transcribe-ui
```

The Docker image includes `ffmpeg` and `yt-dlp` for YouTube audio extraction.

## Configuration

Common environment variables:

- `VLLM_URL`: OpenAI-compatible endpoint base URL
- `VLLM_API_KEY` or `NVCF_API_KEY`: optional upstream bearer token
- `MODEL_NAME`: model sent in chat completion requests
- `PORT`: HTTP port, default `3000`
- `MAX_TOKENS`: default maximum response tokens
- `MAX_AUDIO_ITEMS`: maximum attached audio items
- `ENABLE_HTTPS`: set to `0` to disable the optional HTTPS listener
- `HTTPS_PORT`: HTTPS port, default `3443`
