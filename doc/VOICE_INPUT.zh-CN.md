# 语音输入

[English](VOICE_INPUT.md)

接入外部语音转文字 API 后，可在 Chat 和 Code 输入框中边说边将语音实时转为文字。浏览器录制的音频只发送给你自己的 ClaudeWeb 服务端，再由服务端代理转发给语音模型，API Key 不会暴露给浏览器。

## 快速上手：创建并配置 Groq 语音转文字 API（免费额度够用）

Groq 推理速度极快，免费额度即可满足日常语音输入需求：

1. 打开 [console.groq.com](https://console.groq.com/)，登录你的账号。

   ![Groq 登录界面](images/voice-groq-login.png)

2. 登录进入主界面后，点击 **Create API Key**，等待自动创建完毕。

   ![Groq 主界面点击 Create API Key](images/voice-groq-dashboard.png)

3. 创建好后，立刻将 API Key（`gsk_...`）复制并保存到本地——该密钥仅展示一次。

   ![复制保存 Groq API Key](images/voice-groq-apikey.png)

4. 打开 ClaudeWeb，进入 **设置 → 任务与会话**，找到 **语音输入** 区块，保持 **接口协议** 为 `OpenAI 兼容 REST`，修改以下 4 处即可：
   1. 开启 **启用语音输入** 开关。
   2. 将 **API Base URL** 改为 `https://api.groq.com/openai/v1`。
   3. 在 **API Key** 中填入刚才在 Groq 创建的密钥。
   4. 将 **模型名称** 改为 `whisper-large-v3-turbo`。
   5. 可先点 **测试连接** 验证连通性，最后点击 **保存**。

   ![ClaudeWeb 语音输入配置界面](images/voice-settings-zh-CN.png)

## 使用前提

- **HTTPS 或 `localhost`**：浏览器仅在安全上下文中开放麦克风权限（`navigator.mediaDevices.getUserMedia`）。
  - 通过 SSH 隧道访问（`http://localhost:3001` 或 `http://127.0.0.1:3001`）已属于安全上下文，可直接使用。
  - 若直接通过远程域名或 IP 访问，需使用 **HTTPS**（例如配置反向代理开启 TLS）；明文 `http://<服务器IP>:3001` 会被浏览器禁用麦克风。
- 任意 OpenAI 兼容语音转文字服务商的 API Key 与模型，或运行在本机 `localhost` / `127.0.0.1` 的自建 Whisper 服务。

## 全部配置项说明

在 **设置 → 任务与会话 → 语音输入** 中可配置以下选项：

| 配置项 | 说明 |
| --- | --- |
| **启用语音输入** | 开启或关闭输入框的语音听写与语音直发功能。首次填写 API Key 与模型并保存时会自动开启。 |
| **接口协议** | 可选 **OpenAI 兼容 REST**（`/audio/transcriptions`）或 **OpenAI Realtime（WebSocket 实时流）**（`/realtime?intent=transcription`）。 |
| **API Base URL** | 服务商接口根地址（如 `https://api.groq.com/openai/v1` 或 `https://api.openai.com/v1`）。若未包含末尾路径，ClaudeWeb 会自动补全 `/audio/transcriptions` 或 `/realtime?intent=transcription`。 |
| **API Key** | 仅保存在服务端数据库（`app_config`），前端仅展示脱敏预览；本机自建服务（`localhost` / `127.0.0.1`）可留空。 |
| **模型名称** | 转写模型 ID（例如 `whisper-large-v3-turbo`、`whisper-1`、`gpt-4o-mini-transcribe`）。 |
| **识别语言** | 保持 **自动检测**，或指定语言（如 `中文 (zh)`）以提高识别准确率与标点质量。 |
| **停顿检测灵敏度** | 说话停顿多久（`500 毫秒`、`700 毫秒` 或 `1.2 秒`）后触发 REST 分段实时上屏，或在语音直发模式下自动发送。 |

保存后立即对所有已打开的输入框生效，无需刷新页面。

## 其他常用服务商参考

### OpenAI Realtime（真·逐字实时流式）

通过服务端 `/voice-ws` WebSocket 代理转发，边说边逐字实时上屏，延迟最低：

- **接口协议**：`OpenAI Realtime（WebSocket 实时流）`
- **API Base URL**：`https://api.openai.com/v1`
- **模型名称**：`gpt-4o-mini-transcribe` 或 `gpt-4o-transcribe`

### OpenAI 兼容 REST（停顿分段实时上屏）

浏览器端自动检测说话停顿，每说完一小句即时上传至 `/audio/transcriptions`（并带上文做上下文衔接）实时追加进输入框：

| 服务商 | API Base URL | 推荐模型 |
| --- | --- | --- |
| **Groq**（速度极快，含免费额度） | `https://api.groq.com/openai/v1` | `whisper-large-v3-turbo` |
| **硅基流动 SiliconFlow**（国内直连） | `https://api.siliconflow.cn/v1` | `FunAudioLLM/SenseVoiceSmall` |
| **OpenAI** | `https://api.openai.com/v1` | `whisper-1` 或 `gpt-4o-mini-transcribe` |
| **本机自建 Whisper**（Speaches / `faster-whisper-server`） | `http://127.0.0.1:8000/v1` | 本机加载的 Whisper 模型（可不填 API Key） |

## 输入框操作说明

### Chat 模式

- **麦克风图标（`🎙`）**：开启实时听写，文字边说边填入输入框；点击 **✓** 完成并保留文字以便继续编辑，点击 **取消** 或按 `Esc` 放弃本次语音并恢复原草稿。
- **下拉箭头（`⌄`）**：展开麦克风选择菜单与实时音量电平条，可切换不同麦克风，选择按浏览器本地记住。
- **声波图标（`·|‖|·`，输入框为空时显示）**：开启语音直发模式，说完停顿片刻后自动将识别文字发送给 Claude；随时可点 **取消** 或按 `Esc` 中断。

### Code 模式

- **麦克风图标（`🎙`）**：在单行胶囊输入框内直接开启实时听写；有文字后按 `Enter` 或点击回车图标（`↵`）发送。

## 安全与隐私

- 语音 API Key 仅存储在服务端 SQLite `app_config` 表中，`GET /api/voice/config` 仅返回脱敏片段，且不包含在备份归档内。
- 浏览器音频仅经由已认证的 `/api/voice/transcribe` 或 `/voice-ws` 发送至你自己的 ClaudeWeb 服务器，由服务端转发给所配置的语音接口。
- 麦克风设备 ID 仅保存在当前浏览器本地（`localStorage`）。

## 常见问题排查

- **提示「尚未配置语音输入」**：前往 **设置 → 任务与会话 → 语音输入** 填入 Base URL、API Key 与模型并保存。
- **提示「使用麦克风需要 HTTPS」**：通过反代配置 HTTPS 域名，或使用 SSH 隧道从 `http://localhost:3001` 打开。
- **提示「未检测到麦克风」或权限被拒**：检查电脑是否已接入麦克风，并在浏览器站点权限中允许当前地址使用麦克风。
- **测试连接失败**：确认所选 **接口协议** 与服务商一致（例如 Groq 和硅基流动应选 **OpenAI 兼容 REST**，而非 Realtime WebSocket），并核对模型名与账号额度。

[返回 ClaudeWeb](../README.zh-CN.md)
