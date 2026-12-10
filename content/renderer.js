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
      this.translationLayout = null;
      this.overlayWidth = 0;
      this.pendingStatus = "";
      this.resizeObserver = new ResizeObserver(([entry]) => {
        if (entry.target !== this.root || entry.contentRect.width === this.overlayWidth) return;
        this.overlayWidth = entry.contentRect.width;
        this.translationLayout = null;
        this.lastKey = "";
      });
      this.observer = new MutationObserver(() => {
        if (this.root && !this.root.isConnected) this.invalidate();
      });
    }

    findHost() {
      return document.querySelector(".html5-video-player") || document.querySelector("video")?.parentElement || null;
    }

    invalidate() {
      this.resizeObserver.disconnect();
      this.root = null;
      this.sourceEl = null;
      this.translationEl = null;
      this.statusEl = null;
      this.host = null;
      this.lastKey = "";
      this.translationLayout = null;
      this.overlayWidth = 0;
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
      this.overlayWidth = rootEl.clientWidth;
      this.resizeObserver.observe(rootEl);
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
      this.translationLayout = null;
      this.lastKey = "";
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
      element.textContent = this.core.breakLines(text.replace(/\s*>>\s*/g, " "), language).join("\n");
      element.hidden = !element.textContent;
    }

    translatedPage(snapshot, translationIndex, segments, time) {
      const cues = snapshot.translationSegments;
      const translations = snapshot.translations;
      const nearby = translations.slice(Math.max(0, translationIndex - 1), translationIndex + 2);
      const key = JSON.stringify([translationIndex, nearby]);
      let layout = this.translationLayout;
      if (!layout || layout.key !== key || layout.cues !== cues || layout.segments !== segments) {
        const style = getComputedStyle(this.translationEl);
        this.measurement ??= document.createElement("canvas").getContext("2d");
        this.measurement.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
        const available = this.overlayWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - 2;
        const width = Math.max(1, Math.min(available, parseFloat(style.fontSize) * 24));
        const fitsLine = line => this.measurement.measureText(line).width <= width;
        const group = this.core.translationDisplayGroup(cues, translations, translationIndex, fitsLine);
        const pages = this.core.paginateTranslation(group.text, group.cue, segments, fitsLine);
        layout = this.translationLayout = { key, cues, segments, pages, end: group.cue.end };
      }
      if (time > layout.end) return "";
      let index = layout.pages.length - 1;
      while (index > 0 && time < layout.pages[index].start) index--;
      return layout.pages[index]?.text || "";
    }

    render(currentTime, snapshot) {
      if (!snapshot?.enabled || !this.ensure()) return;
      const segments = snapshot.segments || [];
      const time = currentTime + 0.08;
      const sourceIndex = this.core.cueIndexAt(segments, time);
      const translationSegments = snapshot.translationSegments || [];
      const translationIndex = this.core.cueIndexAt(translationSegments, time, 0.25);
      const source = segments[sourceIndex]?.text || "";
      const translation = snapshot.translations?.[translationIndex] || "";
      const page = translation ? this.translatedPage(snapshot, translationIndex, segments, time) : "";
      const key = JSON.stringify([snapshot.videoId, snapshot.mode, sourceIndex, translationIndex, page]);
      if (key === this.lastKey) return;
      this.lastKey = key;

      const sourceLanguage = snapshot.sourceLang || this.core.detectTextLanguage(source);
      const dual = snapshot.mode === "dual";
      // 仅译文模式在译文就绪前继续显示原文。
      this.renderLine(this.sourceEl, dual ? source : "", sourceLanguage);
      this.translationEl.dataset.paged = String(Boolean(translation));
      if (translation) {
        this.translationEl.textContent = page;
        this.translationEl.hidden = !page;
      } else {
        this.renderLine(this.translationEl, dual ? "" : source, sourceLanguage);
      }
      this.translationEl.dataset.pending = String(Boolean(!translation && !dual && source));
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
