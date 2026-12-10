# 双语字幕助手 for YouTube 2.4.0

这是 [lproc2006/yt-dual-subtitles](https://github.com/lproc2006/yt-dual-subtitles) 的 GitHub Fork。TouchBugs 增加了字幕位置、独立字号、双语排列、跨字幕段的整句翻译和本机模型推理，并重新设计了扩展弹窗。

在 YouTube 视频页读取视频字幕。配置本机模型后，可以用 CPU 或 GPU 翻译。自动模式会依次尝试本机模型、浏览器内置翻译和 Google 在线翻译。视频没有字幕时，可调用本机 Whisper 语音识别。

> **首次处理请耐心等待 1–3 分钟。** 扩展会一次性提取并翻译整段字幕，处理完成后，同一视频会优先复用本地缓存。视频长度、字幕数量、网络状况和本机性能会影响实际时间。

本项目不是 YouTube、Google 或 Microsoft 的官方产品，也未获得这些公司的认可或背书。

## 核心功能

- 优先读取作者字幕或 YouTube 自动字幕。
- 自动判断中英文，也可手动指定英译中或中译英。
- 支持本机模型推理，可选择自动、CPU 或 GPU，弹窗显示实际使用的设备。
- 本机模型参考前后字幕翻译当前段，常见音效标记由扩展单独处理。
- 播放时将较长的译文按标点和词组分屏，每屏最多两行，优先跟随原字幕的切换点。缓存和 Markdown 导出保留完整译文。
- 视频没有字幕时，连接本机字幕服务下载音频并使用 Whisper 识别。本机服务首次启动时在 `server/.local-token` 生成本机配对口令（该文件不进入版本库）。扩展向本机服务握手取得口令，发布包不含固定共享口令。
- 支持原文与译文对照、仅译文、字号、背景和显示预设。
- 支持把当前字幕导出为 Markdown 原文、译文或双语稿。
- 翻译结果仅缓存在用户本机，可从扩展面板一键清除。
- 首次打开视频时明确显示处理进度和 1–3 分钟等待提示，避免把正常缓冲误认为加载失败。

## 隐私设计

- 扩展没有账号系统、广告、分析统计或开发者服务器。
- 使用本机模型时，待翻译字幕发送到本机 `127.0.0.1` 服务，由本机模型处理。
- 自动模式回退到 Google 在线翻译时，当前视频字幕文本会发送给 Google 翻译。
- 没有字幕时，扩展向本机 `127.0.0.1` 服务发送视频 ID。本机服务可能使用本机浏览器的 YouTube Cookie 请求视频信息和音频，并在本机运行 Whisper。
- 本机服务会自动尝试 Edge 和 Chrome 的 YouTube 会话；可用 `YTDS_COOKIE_BROWSER=edge` 或 `YTDS_COOKIE_BROWSER=chrome` 明确指定。
- 完整说明见 `privacy/privacy.html` 和 `PRIVACY.md`。

## 开发环境安装

1. 在 Chrome 打开 `chrome://extensions`，或在 Edge 打开 `edge://extensions`。
2. 开启“开发者模式”。
3. 选择“加载已解压的扩展程序”，并选择本项目目录。
4. 打开带有英文或中文字幕的 YouTube 视频进行验证。

已加载开发版本的用户可在扩展管理页点击「重新加载」，然后刷新 YouTube 页面。若正在使用本机模型，更新后也请重启本机服务，以启用上下文翻译。

## 发布包

运行：

```sh
./scripts/build-store-package.sh
```

脚本会在 `release/` 生成只包含扩展运行文件的 ZIP，并检查发布包中是否混入本地服务源码、Cookie 文件、缓存或测试文件。本机语音识别服务需作为独立配套程序安装。

商店文案、权限说明、审核步骤及素材清单位于 `store/`。公开产品主页、隐私政策和支持页位于 `docs/`，通过 GitHub Pages 发布。

## 支持与隐私

- 产品主页：https://lproc2006.github.io/yt-dual-subtitles/
- 隐私政策：https://lproc2006.github.io/yt-dual-subtitles/privacy.html
- 问题反馈：https://github.com/lproc2006/yt-dual-subtitles/issues

## 本机模型的推理设备

弹窗里的「推理设备」可选自动、CPU 或 GPU。自动优先尝试本机 GPU，再尝试本机 CPU。若本机模型无法启动，自动模式会继续尝试浏览器内置翻译，必要时使用 Google 在线翻译。手动选择 CPU 或 GPU 时，扩展使用指定设备，启动失败会显示原因。

Windows 下安装 Bun，并准备 [llama.cpp Windows Vulkan 版](https://github.com/ggml-org/llama.cpp/releases/tag/b13043)和 [Hy‑MT2 1.8B Q4_K_M 模型](https://huggingface.co/tencent/Hy-MT2-1.8B-GGUF)。CPU 和 GPU 共用一份 GGUF 权重。使用 GPU 时，显卡和驱动需要支持所选运行程序的后端。程序和模型可以放在任意磁盘，下面以 D 盘为例。在仓库目录运行以下命令，并保持本机服务运行。

```powershell
$env:YTDS_LLAMA_SERVER = 'D:\path\to\llama-server.exe'
$env:YTDS_TRANSLATION_MODEL = 'D:\path\to\Hy-MT2-1.8B-Q4_K_M.gguf'
bun server/server.mjs
```

重新加载扩展并刷新 YouTube 页面，然后在弹窗选择设备。本机服务按需启动推理程序，CPU 模式使用四个线程。CPU 和 GPU 共用同一模型的译文缓存，命中时弹窗显示「本地缓存」。选好设备后点击「重新翻译当前视频」可重新推理，无需清空其他视频的缓存。

本机模型会参考前后字幕，只翻译当前段，沿用原有的字幕时间轴。常见音效标记（如 `[music]`、`[laughter]`）由扩展单独转换，浏览器内置翻译和 Google 翻译也使用相同的音效处理。

加入上下文翻译前，在 Windows 上用 RTX 3090（Vulkan）实测 [TED-Ed 的《Why do we hiccup?》](https://www.youtube.com/watch?v=-AdQLkUkui8)。将同一份英文字幕合并成 34 段后，CPU 和 GPU 各重新翻译一次。计时包含模型加载和全部本机翻译请求，字幕下载和浏览器渲染另计。[英文字幕镜像](https://eng.lish.video/watch/TED-Ed/en/-AdQLkUkui8)

| 设备 | 模型加载 | 整段翻译 | 总耗时 |
| --- | ---: | ---: | ---: |
| CPU（4 线程） | 1.45 秒 | 38.69 秒 | 40.14 秒 |
| RTX 3090（Vulkan） | 1.46 秒 | 4.28 秒 | 5.73 秒 |

## 测试

```sh
node --test tests/*.test.cjs
```

自动测试之外，还应分别在最新版 Chrome 和 Edge 中验证：字幕读取、本地翻译、在线翻译授权与撤销、缓存清除、全屏显示、切换视频和 Markdown 导出。
