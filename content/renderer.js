// YouTube 双语字幕 - 可恢复的播放器字幕层
(function initRenderer(root) {
  "use strict";

  class SubtitleRenderer {
    constructor(core) {
      this.core = core;
      this.root = null;
      this.sourceEl = null;
      this.translationEl = null;
      this.statusEl = null;
      this.host = null;
      this.video = null;
      this.getSnapshot = null;
      this.rafId = 0;
      this.lastKey = "";
      this.pendingStatus = "";
      this.observer = new MutationObserver(() => {
        if (this.root && !this.root.isConnected) this.invalidate();
      });
    }

    findHost() {
      return document.querySelector(".html5-video-player") || document.querySelector("video")?.parentElement || null;
    }

    invalidate() {
      this.root = null;
      this.sourceEl = null;
      this.translationEl = null;
      this.statusEl = null;
      this.host = null;
      this.lastKey = "";
    }

    ensure() {
      const host = this.findHost();
      if (!host) return false;
      // 扩展开发期重新加载、页面进入 bfcache 或 YouTube 复用播放器时，
      // 旧 content script 可能留下一个不再受控的同名字幕层。
      // 当前渲染器接管前先移除所有非本实例节点，避免跨视频残影。
      document.querySelectorAll("#yt-ds-overlay").forEach(element => {
        if (element !== this.root) element.remove();
      });
      if (this.root?.isConnected && this.host === host) return true;
      if (this.root?.isConnected) this.root.remove();
      this.invalidate();

      const rootEl = document.createElement("div");
      rootEl.id = "yt-ds-overlay";
      rootEl.setAttribute("aria-live", "off");
      const sourceEl = document.createElement("div");
      sourceEl.className = "yt-ds-source";
      const translationEl = document.createElement("div");
      translationEl.className = "yt-ds-translation";
      const statusEl = document.createElement("div");
      statusEl.className = "yt-ds-status";
      statusEl.hidden = true;
      rootEl.append(sourceEl, translationEl, statusEl);
      host.appendChild(rootEl);

      this.root = rootEl;
      this.sourceEl = sourceEl;
      this.translationEl = translationEl;
      this.statusEl = statusEl;
      this.host = host;
      this.applySettings(this.getSnapshot?.()?.settings);
      if (this.pendingStatus) this.setStatus(this.pendingStatus);
      return true;
    }

    applySettings(settings = {}) {
      if (!this.ensure()) return;
      this.root.dataset.style = settings.style === "minimal" ? "minimal" : "cinema";
      this.root.dataset.bg = ["translucent", "solid"].includes(settings.background) ? settings.background : "none";
      for (const [property, fontSize] of [
        ["--source-font-scale", settings.sourceFontSize],
        ["--translation-font-scale", settings.translationFontSize],
      ]) {
        const size = Math.min(160, Math.max(80, Number(fontSize ?? settings.fontSize) || 100));
        this.root.style.setProperty(property, (size / 100).toFixed(2));
      }
      const firstCue = settings.lineOrder === "translation-first" ? this.translationEl : this.sourceEl;
      if (this.root.firstElementChild !== firstCue) this.root.prepend(firstCue);
      const bottomOffset = Number(settings.bottomOffset ?? 12);
      const position = Number.isFinite(bottomOffset) ? Math.min(30, Math.max(0, bottomOffset)) : 12;
      this.root.style.setProperty("--subtitle-bottom", `${position}%`);
    }

    setStatus(message) {
      this.pendingStatus = String(message || "");
      if (!this.ensure()) return;
      this.statusEl.textContent = this.pendingStatus;
      this.statusEl.hidden = !this.pendingStatus;
    }

    clear({ keepStatus = false } = {}) {
      this.lastKey = "";
      if (!this.ensure()) return;
      this.sourceEl.textContent = "";
      this.translationEl.textContent = "";
      this.sourceEl.hidden = true;
      this.translationEl.hidden = true;
      if (!keepStatus) this.setStatus("");
    }

    renderLine(element, text, language) {
      element.textContent = this.core.breakLines(text, language).join("\n");
      element.hidden = !text;
    }

    render(currentTime, snapshot) {
      if (!snapshot?.enabled || !this.ensure()) return;
      const segments = snapshot.segments || [];
      const time = currentTime + 0.08;
      const sourceIndex = this.core.cueIndexAt(segments, time);
      const translationIndex = this.core.cueIndexAt(snapshot.translationSegments || [], time);
      const source = segments[sourceIndex]?.text || "";
      const translation = snapshot.translations?.[translationIndex] || "";
      const key = `${snapshot.videoId || ""}:${snapshot.mode}:${sourceIndex}:${translationIndex}:${translation}`;
      if (key === this.lastKey) return;
      this.lastKey = key;

      const sourceLanguage = snapshot.sourceLang || this.core.detectTextLanguage(source);
      const targetLanguage = snapshot.actualTarget || (sourceLanguage === "zh" ? "en" : "zh");
      const dual = snapshot.mode === "dual";
      // 仅译文模式在译文就绪前继续显示原文。
      const translatedLine = translation || (dual ? "" : source);
      this.renderLine(this.sourceEl, dual ? source : "", sourceLanguage);
      this.renderLine(this.translationEl, translatedLine, translation ? targetLanguage : sourceLanguage);
      this.translationEl.dataset.pending = String(Boolean(translatedLine && !translation));
    }

    start(getSnapshot) {
      this.getSnapshot = getSnapshot;
      this.observer.disconnect();
      if (document.documentElement) this.observer.observe(document.documentElement, { childList: true, subtree: true });
      if (this.rafId) return;
      const frame = () => {
        const snapshot = this.getSnapshot?.();
        if (snapshot?.enabled) {
          if (!this.video?.isConnected) this.video = document.querySelector("video");
          if (this.video) this.render(this.video.currentTime, snapshot);
        }
        this.rafId = requestAnimationFrame(frame);
      };
      this.rafId = requestAnimationFrame(frame);
    }

    stop({ remove = false } = {}) {
      if (this.rafId) cancelAnimationFrame(this.rafId);
      this.rafId = 0;
      this.observer.disconnect();
      this.video = null;
      this.pendingStatus = "";
      if (remove && this.root?.isConnected) this.root.remove();
      this.invalidate();
    }
  }

  root.YTDSRenderer = { SubtitleRenderer };
})(typeof globalThis !== "undefined" ? globalThis : window);
