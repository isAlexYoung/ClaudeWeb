# Voice input

[中文](VOICE_INPUT.zh-CN.md)

Transcribe speech directly into the Chat and Code composers using an external speech-to-text API. Audio is captured in your browser and proxied through your ClaudeWeb server so your provider API key never leaves the server.

## Quick start with Groq (free tier)

Groq's free tier is fast and plenty for everyday voice dictation.

1. Open [console.groq.com](https://console.groq.com/) and sign in to your account.

   ![Groq sign-in page](images/voice-groq-login.png)

2. On the dashboard after signing in, click **Create API Key** and wait for it to be generated automatically.

   ![Groq dashboard Create API Key](images/voice-groq-dashboard.png)

3. Copy and save the generated API key (`gsk_...`) locally right away — it is only displayed once.

   ![Copy your Groq API key](images/voice-groq-apikey.png)

4. Open ClaudeWeb, go to **Settings → Tasks & sessions**, scroll to **Voice input**, and update these four fields (keeping **Transcription protocol** on `OpenAI-compatible REST`):
   1. Turn on **Enable voice input**.
   2. Set **API Base URL** to `https://api.groq.com/openai/v1`.
   3. Paste the Groq **API Key** you just created.
   4. Set **Model** to `whisper-large-v3-turbo`.
   5. Optionally click **Test connection**, then click **Save**.

   ![ClaudeWeb Voice input settings for Groq](images/voice-settings-en.png)

## Requirements

- **HTTPS or `localhost`**: browsers only expose microphone access (`navigator.mediaDevices.getUserMedia`) in a secure context.
  - Accessing ClaudeWeb through an SSH tunnel (`http://localhost:3001` or `http://127.0.0.1:3001`) already counts as a secure context.
  - Accessing a remote server by hostname or IP requires HTTPS (for example via a reverse proxy with TLS). Plain `http://<server-ip>:3001` blocks microphone access in the browser.
- An API key and transcription model from any OpenAI-compatible speech-to-text provider, or a local self-hosted Whisper server running on `localhost` / `127.0.0.1`.

## All settings reference

Open **Settings → Tasks & sessions** and scroll to **Voice input**:

| Field | Description |
| --- | --- |
| **Enable voice input** | Turns voice dictation and hands-free voice mode on or off. Saving your first API key and model turns this on automatically. |
| **Transcription protocol** | Choose **OpenAI-compatible REST** (`/audio/transcriptions`) or **OpenAI Realtime (WebSocket)** (`/realtime?intent=transcription`). |
| **API Base URL** | Root URL of your provider (for example `https://api.openai.com/v1` or `https://api.groq.com/openai/v1`). ClaudeWeb appends `/audio/transcriptions` or `/realtime?intent=transcription` automatically unless already present. |
| **API Key** | Secret bearer token stored only in ClaudeWeb's server database (`app_config`). Never returned to the browser in full; optional for loopback (`localhost` / `127.0.0.1`) endpoints. |
| **Model** | Transcription model identifier (for example `whisper-large-v3-turbo`, `whisper-1`, or `gpt-4o-mini-transcribe`). |
| **Recognition language** | Leave on **Auto-detect** or pick a language to improve accuracy and punctuation. |
| **Pause detection** | Silence duration (`500 ms`, `700 ms`, or `1.2 s`) before flushing a live segment in REST mode or auto-sending in hands-free voice mode. |

Click **Test connection** to verify your URL, key, and model before or after saving, then click **Save**. Changes take effect immediately in open composers without reloading the page.

## Other supported providers

### OpenAI Realtime (true word-by-word live streaming)

Lowest-latency experience: words stream into the message box as you speak over a proxied WebSocket (`/voice-ws`).

- **Protocol**: `OpenAI Realtime (WebSocket)`
- **API Base URL**: `https://api.openai.com/v1`
- **Model**: `gpt-4o-mini-transcribe` or `gpt-4o-transcribe`

### OpenAI-compatible REST (pause-based live streaming)

Works with almost any OpenAI-compatible transcription service. ClaudeWeb detects natural speech pauses on the client and uploads each spoken phrase to `/audio/transcriptions` with recent text as continuity context, appending text into the box while you continue speaking.

| Provider | API Base URL | Example Model |
| --- | --- | --- |
| **Groq** (fast, free tier) | `https://api.groq.com/openai/v1` | `whisper-large-v3-turbo` |
| **OpenAI** | `https://api.openai.com/v1` | `whisper-1` or `gpt-4o-mini-transcribe` |
| **SiliconFlow** | `https://api.siliconflow.cn/v1` | `FunAudioLLM/SenseVoiceSmall` |
| **Self-hosted Whisper** (Speaches / `faster-whisper-server`) | `http://127.0.0.1:8000/v1` | Your loaded Whisper model (API Key optional) |

## Using voice input in the composer

### Chat mode

- **Microphone icon** (`🎙`): starts live dictation into the message box. Click **✓** to finish and keep the text for editing, or **Cancel** (or press `Esc`) to discard the voice input and restore your previous draft.
- **Dropdown chevron** (`⌄`): opens the microphone selector with a live input level meter so you can pick a specific microphone. Your selection is remembered per browser.
- **Waveform icon** (`·|‖|·`, shown when the box is empty): starts hands-free voice mode. Speak your prompt and pause — ClaudeWeb transcribes and sends the message automatically. Click **Cancel** (or press `Esc`) to abort.

### Code mode

- **Microphone icon** (`🎙`): starts live dictation directly inside the single-row Code composer. Once text is present, press `Enter` or click the return icon (`↵`) to send.

## Security and privacy

- Your voice provider API key is stored only in ClaudeWeb's server-side `app_config` table, masked in `GET /api/voice/config`, and excluded from backup archives.
- Browser audio is transmitted only to your own ClaudeWeb server over authenticated `/api/voice/transcribe` or `/voice-ws` endpoints, which forward it to your configured provider.
- Microphone device IDs are saved locally in the browser (`localStorage`) because hardware device IDs are browser-specific.

## Troubleshooting

- **Voice input not configured**: open **Settings → Tasks & sessions → Voice input**, enter your Base URL, API Key, and Model, and click **Save**.
- **HTTPS required for microphone**: switch to `https://` via a reverse proxy, or connect via an SSH tunnel at `http://localhost:3001`.
- **No microphone found / Microphone access blocked**: verify an input device is connected and microphone permission is allowed for the ClaudeWeb origin in your browser settings.
- **Connection test failed**: double-check that the selected **Transcription protocol** matches your provider (for example, Groq and SiliconFlow use **OpenAI-compatible REST**, not Realtime WebSocket) and that the model name is valid for your account.

[Back to ClaudeWeb](../README.md)
