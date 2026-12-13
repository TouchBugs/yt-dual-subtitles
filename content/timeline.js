// YouTube 双语字幕 - 时间轴与断句核心（浏览器/Node 测试共用）
(function initTimeline(root, factory) {
  const api = factory();
  root.YTDSCore = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : window, () => {
  "use strict";

  const VERSION = 3;

  function normalizeLanguage(code) {
    const value = String(code || "").toLowerCase();
    if (value.startsWith("zh") || value === "cmn") return "zh";
    if (value.startsWith("en")) return "en";
    return value.split("-")[0] || "";
  }

  function detectTextLanguage(text, hint = "") {
    const normalizedHint = normalizeLanguage(hint);
    if (normalizedHint === "zh" || normalizedHint === "en") return normalizedHint;
    const sample = String(text || "").replace(/\s+/g, "");
    if (!sample) return "";
    const cjk = (sample.match(/[\u3400-\u9fff]/g) || []).length;
    const latin = (sample.match(/[A-Za-z]/g) || []).length;
    return cjk >= Math.max(2, latin * 0.18) ? "zh" : "en";
  }

  function targetLanguageFor(sourceLanguage, targetSetting = "auto") {
    const source = normalizeLanguage(sourceLanguage);
    if (targetSetting === "en") return "en";
    if (targetSetting === "zh-CN" || targetSetting === "zh") return "zh";
    return source === "zh" ? "en" : "zh";
  }

  function selectCaptionTrack(tracks, targetSetting = "auto") {
    const available = (Array.isArray(tracks) ? tracks : []).filter(track => track?.baseUrl && !/[?&]tlang=/.test(track.baseUrl));
    if (!available.length) return null;
    const languageOf = track => normalizeLanguage(track?.languageCode || "");
    const manual = track => track.kind !== "asr";
    const desiredSource = targetSetting === "en" ? "zh" : targetSetting === "zh-CN" ? "en" : "";
    if (desiredSource) {
      return available.find(track => languageOf(track) === desiredSource && manual(track))
        || available.find(track => languageOf(track) === desiredSource)
        || available.find(track => track.kind === "asr" && ["en", "zh"].includes(languageOf(track)))
        || available.find(track => ["en", "zh"].includes(languageOf(track)) && manual(track))
        || available[0];
    }
    return available.find(track => track.kind === "asr" && ["en", "zh"].includes(languageOf(track)))
      || available.find(track => ["en", "zh"].includes(languageOf(track)) && manual(track))
      || available[0];
  }

  function cleanText(value) {
    return String(value || "")
      .replace(/<[^>]*>/g, "")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&apos;|&#39;|&#x27;/g, "'")
      .replace(/&nbsp;/g, " ")
      .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
      .replace(/\s+/g, " ")
      .trim();
  }

  function sharedWordPrefix(previous, current) {
    const a = cleanText(previous).split(/\s+/);
    const b = cleanText(current).split(/\s+/);
    const max = Math.min(12, a.length, b.length);
    for (let count = max; count >= 2; count--) {
      const tail = a.slice(-count).join(" ").toLowerCase();
      const head = b.slice(0, count).join(" ").toLowerCase();
      if (tail === head && tail.length >= 7) return count;
    }
    return 0;
  }

  function removeRollingPrefix(previous, current) {
    const count = sharedWordPrefix(previous, current);
    if (!count) return current;
    return cleanText(current).split(/\s+/).slice(count).join(" ").trim();
  }

  function coalesceSameStart(cues) {
    const out = [];
    for (const cue of cues) {
      const last = out[out.length - 1];
      if (last && Math.abs(last.start - cue.start) < 0.06) {
        if (cue.text === last.text) {
          last.end = Math.max(last.end, cue.end);
        } else if (cue.text.includes(last.text)) {
          out[out.length - 1] = { ...cue, end: Math.max(last.end, cue.end) };
        } else if (!last.text.includes(cue.text)) {
          last.text = `${last.text} ${cue.text}`.trim();
          last.end = Math.max(last.end, cue.end);
        }
      } else {
        out.push({ ...cue });
      }
    }
    return out;
  }

  function splitByBudget(text, language, maxChars) {
    const value = cleanText(text);
    if (!value || value.length <= maxChars) return value ? [value] : [];
    const chunks = [];
    let remaining = value;
    const isZh = normalizeLanguage(language) === "zh";
    while (remaining.length > maxChars) {
      const window = remaining.slice(0, maxChars + Math.round(maxChars * 0.25));
      let cut = -1;
      const preferred = isZh
        ? [/[。！？；：]/g, /[，、]/g]
        : [/[.!?;:]\s+/g, /[,—-]\s+/g, /\s+(?=(?:and|but|because|so|which|that|when|while|however)\b)/gi];
      for (const re of preferred) {
        let match;
        while ((match = re.exec(window))) {
          const pos = match.index + match[0].length;
          if (pos >= Math.round(maxChars * 0.45) && pos <= Math.round(maxChars * 1.2)) cut = pos;
          if (!match[0].length) re.lastIndex++;
        }
        if (cut > 0) break;
      }
      if (cut < 0 && !isZh) {
        const space = window.lastIndexOf(" ", maxChars);
        if (space >= Math.round(maxChars * 0.45)) cut = space;
      }
      if (cut < 0) cut = Math.min(maxChars, remaining.length);
      chunks.push(remaining.slice(0, cut).trim());
      remaining = remaining.slice(cut).trim();
    }
    if (remaining) chunks.push(remaining);
    return chunks.filter(Boolean);
  }

  function splitCue(cue, language) {
    const lang = normalizeLanguage(language) || detectTextLanguage(cue.text);
    const maxChars = lang === "zh" ? 34 : 86;
    const duration = Math.max(0.35, cue.end - cue.start);
    let parts = cleanText(cue.text).split(/(?<=[。！？!?])\s*/).filter(Boolean);
    if (parts.length === 1) parts = splitByBudget(cue.text, lang, maxChars);
    else parts = parts.flatMap(part => splitByBudget(part, lang, maxChars));
    if (duration <= 5.5 && parts.length === 1) return [{ ...cue, text: parts[0] }];
    if (parts.length === 1 && duration > 5.5) parts = splitByBudget(cue.text, lang, Math.max(18, Math.round(maxChars * 0.72)));
    if (parts.length === 1) return [{ ...cue, text: parts[0] }];

    const weights = parts.map(part => Math.max(1, part.replace(/\s+/g, "").length));
    const total = weights.reduce((sum, value) => sum + value, 0);
    let cursor = cue.start;
    return parts.map((text, index) => {
      const end = index === parts.length - 1
        ? cue.end
        : cursor + duration * (weights[index] / total);
      const result = { text, start: cursor, end: Math.max(cursor + 0.2, end) };
      cursor = result.end;
      return result;
    });
  }

  function normalizeSegments(rawSegments, languageHint = "") {
    const sanitized = (Array.isArray(rawSegments) ? rawSegments : [])
      .map((item, index) => {
        const start = Number(item?.start);
        const end = Number(item?.end);
        const text = cleanText(item?.text);
        if (!Number.isFinite(start) || !text) return null;
        return {
          text,
          start: Math.max(0, start),
          end: Number.isFinite(end) ? end : start + 2.5,
          _order: index,
        };
      })
      .filter(Boolean)
      .sort((a, b) => a.start - b.start || a._order - b._order);

    const cues = coalesceSameStart(sanitized);
    const deduped = [];
    for (const cue of cues) {
      const previous = deduped[deduped.length - 1];
      if (previous && cue.text === previous.text && cue.start - previous.start < 1.2) {
        previous.end = Math.max(previous.end, cue.end);
        continue;
      }
      if (previous && cue.start < previous.end) {
        const trimmed = removeRollingPrefix(previous.text, cue.text);
        if (!trimmed) continue;
        cue.text = trimmed;
      }
      deduped.push(cue);
    }

    const timed = [];
    for (let index = 0; index < deduped.length; index++) {
      const cue = deduped[index];
      const nextStart = deduped[index + 1]?.start;
      let end = Number.isFinite(cue.end) ? cue.end : cue.start + 2.5;
      if (Number.isFinite(nextStart) && nextStart > cue.start) end = Math.min(end, nextStart);
      if (end <= cue.start + 0.08) {
        if (Number.isFinite(nextStart) && nextStart > cue.start + 0.08) end = nextStart;
        else continue;
      }
      timed.push({ text: cue.text, start: cue.start, end });
    }

    const sample = timed.slice(0, 12).map(cue => cue.text).join(" ");
    const language = detectTextLanguage(sample, languageHint) || "en";
    const split = timed.flatMap(cue => splitCue(cue, language));
    const out = [];
    for (const cue of split) {
      const previous = out[out.length - 1];
      const gap = previous ? cue.start - previous.end : 0;
      const budget = language === "zh" ? 32 : 78;
      const combinedLength = previous ? `${previous.text} ${cue.text}`.length : 0;
      if (
        previous &&
        previous.end - previous.start < 0.7 &&
        gap >= 0 && gap < 0.22 &&
        cue.end - previous.start <= 4.6 &&
        combinedLength <= budget
      ) {
        previous.text = `${previous.text} ${cue.text}`.replace(/\s+([，。！？,.!?])/g, "$1").trim();
        previous.end = cue.end;
      } else {
        out.push({ text: cue.text, start: cue.start, end: cue.end });
      }
    }

    for (let index = 0; index < out.length - 1; index++) {
      if (out[index].end > out[index + 1].start) out[index].end = out[index + 1].start;
    }
    return out.filter(cue => cue.text && cue.end > cue.start + 0.05);
  }

  function validateTimeline(segments) {
    const errors = [];
    let previousStart = -1;
    let previousEnd = -1;
    (Array.isArray(segments) ? segments : []).forEach((cue, index) => {
      if (!cue || !cleanText(cue.text)) errors.push(`empty:${index}`);
      if (!Number.isFinite(Number(cue?.start)) || !Number.isFinite(Number(cue?.end))) errors.push(`nan:${index}`);
      if (Number(cue?.end) <= Number(cue?.start)) errors.push(`duration:${index}`);
      if (Number(cue?.start) < previousStart) errors.push(`order:${index}`);
      if (Number(cue?.start) < previousEnd - 0.02) errors.push(`overlap:${index}`);
      previousStart = Number(cue?.start);
      previousEnd = Number(cue?.end);
    });
    return { ok: errors.length === 0 && segments.length > 0, errors };
  }

  function buildTranslationSegments(segments, sourceLanguage) {
    const chinese = normalizeLanguage(sourceLanguage) === "zh";
    const maxChars = chinese ? 88 : 200;
    const maxGap = 0.65;
    const sentenceEnd = /[.!?。！？…]["'’”」』）)\]]*$/;
    const leadingPunctuation = /^[,.;:!?，。！？、；：]/;
    const out = [];

    for (const cue of segments) {
      const previous = out.at(-1);
      if (!previous || sentenceEnd.test(previous.text) || cue.start - previous.end > maxGap) {
        out.push({ ...cue });
        continue;
      }

      const joinsLatinWords = /[A-Za-z0-9]$/.test(previous.text) && /^[A-Za-z0-9]/.test(cue.text);
      const separator = leadingPunctuation.test(cue.text) || (chinese && !joinsLatinWords) ? "" : " ";
      const text = previous.text + separator + cue.text;
      if (text.length > maxChars) {
        out.push({ ...cue });
        continue;
      }
      previous.text = text;
      previous.end = cue.end;
    }
    return out;
  }

  const SOUND_MARKERS = /\[\s*(music|laughter|laughing|applause|cheering|crying|singing|screaming|groaning|snorts|gasps|sighs|coughing|clapping)\s*\]/gi;
  const SOUND_NAMES = {
    music: "音乐", laughter: "笑声", laughing: "笑声", applause: "掌声", cheering: "欢呼声",
    crying: "哭声", singing: "歌声", screaming: "尖叫声", groaning: "呻吟声", snorts: "哼声",
    gasps: "倒吸气声", sighs: "叹气声", coughing: "咳嗽声", clapping: "掌声",
  };
  const CONTEXT_CUES = 12;
  const CONTEXT_CHARS = 480;

  function nearbyDialogue(items, index, direction) {
    const lines = [];
    let remaining = CONTEXT_CHARS;
    for (let step = 1; step <= CONTEXT_CUES && remaining > 0; step++) {
      const item = items[index + step * direction];
      if (!item) break;
      if (!item.text) continue;
      const size = Math.min(160, remaining);
      const text = direction < 0 ? item.text.slice(-size) : item.text.slice(0, size);
      lines.push(text);
      remaining -= text.length;
    }
    return direction < 0 ? lines.reverse() : lines;
  }

  function prepareTranslationSegments(segments, targetLanguage) {
    const items = segments.map(segment => {
      const before = [];
      const after = [];
      const text = segment.text.replace(SOUND_MARKERS, (marker, name, offset) => {
        const markers = cleanText(segment.text.slice(0, offset).replace(/\[[^\]]+\]|>>/g, "")) ? after : before;
        markers.push(targetLanguage === "zh" ? `[${SOUND_NAMES[name.toLowerCase()]}]` : marker);
        return " ";
      });
      const speech = cleanText(text).replace(/^(?:\s*>>\s*)+$/, "");
      return { text: speech, before, after };
    });
    return items.map((item, index) => ({
      ...item,
      context: {
        previous: nearbyDialogue(items, index, -1),
        next: nearbyDialogue(items, index, 1),
      },
    }));
  }

  function formatTranslatedSegment(item, translation) {
    return [...item.before, translation, ...item.after].filter(Boolean).join(" ");
  }

  function hasExtraSpeakerMarkers(source, translation) {
    const count = text => (String(text || "").match(/(?:^|[\s。！？.!?\]）)])>+(?=\s|[\p{L}\p{N}])/gu) || []).length;
    return count(translation) > Math.max(1, count(source));
  }

  function hasTranslationInstructions(source, translation) {
    const instructions = [
      /(?:previous subtitles\s*\(context\)|next subtitles\s*\(context\)|current\s*subtitle\s*[:：]|(?:目前)?没有(?:前序|前置|前文)(?:或|和|及)(?:后续|后文)\s*(?:subtitles?|字幕)|仅有一行当前\s*(?:subtitle|字幕))/i,
      /\[(?:background information|source text)\]|〖(?:背景信息|待翻译文本)〗/i,
      /(?:(?:这是|以下是|下面是)\s*(?:(?:简化后的|简化版的?|简体中文的?|中文的?|英文的?|英语的?)\s*)*(?:译文|翻译(?:结果)?)|(?:here(?:'s| is)|below is)\s+(?:the\s+)?(?:(?:simplified|chinese|english)\s+)*translation)\s*[:：]/i,
    ];
    return instructions.some(pattern => pattern.test(translation) && !pattern.test(source));
  }

  function repairCachedTranslations(segments, translations) {
    let repaired = translations;
    translations.forEach((text, index) => {
      if (!hasExtraSpeakerMarkers(segments[index].text, text) && !hasTranslationInstructions(segments[index].text, text)) return;
      if (repaired === translations) repaired = translations.slice();
      repaired[index] = "";
    });
    return repaired;
  }

  function fingerprintSegments(segments) {
    let hash = 2166136261;
    const input = (segments || [])
      .map(cue => `${Number(cue.start).toFixed(2)}|${Number(cue.end).toFixed(2)}|${cleanText(cue.text)}`)
      .join("\n");
    for (let index = 0; index < input.length; index++) {
      hash ^= input.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16).padStart(8, "0");
  }

  function breakLines(text, languageHint = "") {
    const value = cleanText(text);
    if (!value) return [];
    const language = detectTextLanguage(value, languageHint);
    const max = language === "zh" ? 20 : 54;
    if (value.length <= max) return [value];
    const chunks = splitByBudget(value, language, max);
    if (chunks.length <= 2) return chunks;
    return [chunks[0], chunks.slice(1).join(language === "zh" ? "" : " ")];
  }

  function subtitleReadingTime(text) {
    const han = text.match(/\p{Script=Han}/gu)?.length || 0;
    const words = text.replace(/\p{Script=Han}/gu, " ").match(/[\p{L}\p{N}]+/gu)?.length || 0;
    return Math.max(0.9, 0.25 + han / 12 + words / 3.8);
  }

  function wrapTranslation(text, fitsLine) {
    let remaining = cleanText(text);
    if (!remaining) return [];
    if (fitsLine(remaining)) return [remaining];
    const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
    const words = new Intl.Segmenter(undefined, { granularity: "word" });
    const lines = [];
    while (remaining) {
      if (fitsLine(remaining)) {
        lines.push(remaining);
        break;
      }
      let limit = 0;
      for (const { segment, index } of graphemes.segment(remaining)) {
        const end = index + segment.length;
        if (limit && !fitsLine(remaining.slice(0, end).trimEnd())) break;
        limit = end;
      }
      const prefix = remaining.slice(0, limit);
      let cut = 0;
      for (const punctuation of [/[。！？.!?；;]/g, /[，、,:：—]/g]) {
        for (const match of prefix.matchAll(punctuation)) {
          const end = match.index + match[0].length;
          if (end >= limit * 0.5 && !/^[。！？.!?，、,:：；;」』”’）)\]]/.test(remaining.slice(end))) cut = end;
        }
        if (cut) break;
      }
      if (!cut) {
        for (const { segment, index } of words.segment(remaining)) {
          const end = index + segment.length;
          if (end > limit) break;
          if (end >= limit * 0.5 && !/^[。！？.!?，、,:：；;」』”’）)\]]/.test(remaining.slice(end))) cut = end;
        }
      }
      cut ||= limit;
      lines.push(remaining.slice(0, cut).trim());
      remaining = remaining.slice(cut).trimStart();
    }

    return lines;
  }

  function paginateTranslation(text, cue, sourceSegments, fitsLine) {
    const turns = text.split(/\s*>>\s*/).map(cleanText).filter(Boolean);
    const turnLines = turns.map(turn => wrapTranslation(turn, fitsLine));
    const makePages = lines => {
      const result = [];
      for (let index = 0; index < lines.length; index += 2) {
        result.push({ text: lines.slice(index, index + 2).join("\n") });
      }
      return result;
    };
    const duration = cue.end - cue.start;
    let pages = makePages(turnLines.flat());
    if (pages.length > 1 && pages.reduce((sum, page) => sum + subtitleReadingTime(page.text), 0) > duration) {
      const compact = [];
      for (let index = 0; index < turnLines.length; index++) {
        const current = turnLines[index];
        const next = turnLines[index + 1];
        const combined = current.length === 1 && next?.length === 1 ? `${current[0]} — ${next[0]}` : "";
        if (combined && fitsLine(combined)) {
          compact.push(combined);
          index++;
        } else {
          compact.push(...current);
        }
      }
      if (Math.ceil(compact.length / 2) < pages.length) pages = makePages(compact);
    }
    if (!pages.length) return pages;
    pages[0].start = cue.start;
    if (pages.length === 1) return pages;

    let first = 0;
    let last = sourceSegments.length;
    while (first < last) {
      const middle = (first + last) >> 1;
      if (sourceSegments[middle].start <= cue.start) first = middle + 1;
      else last = middle;
    }
    const boundaries = [];
    for (let i = first; i < sourceSegments.length && sourceSegments[i].start < cue.end; i++) {
      boundaries.push(sourceSegments[i].start);
    }

    const weights = pages.map(page => subtitleReadingTime(page.text));
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    // 有足够时长才吸附到原字幕切换点。对白密集时按阅读量分配可用时间。
    const scale = Math.min(1, duration / total);
    const tolerance = Math.min(0.9, duration / (2 * pages.length));
    let completed = 0;
    for (let index = 1; index < pages.length; index++) {
      completed += weights[index - 1];
      const earliest = pages[index - 1].start + weights[index - 1] * scale;
      const latest = cue.end - (total - completed) * scale;
      const ideal = Math.min(latest, Math.max(earliest, cue.start + duration * completed / total));
      let start = ideal;
      let distance = tolerance;
      for (const boundary of boundaries) {
        const offset = Math.abs(boundary - ideal);
        if (boundary >= earliest && boundary <= latest && offset <= distance) {
          start = boundary;
          distance = offset;
        }
      }
      pages[index].start = start;
    }
    return pages;
  }

  function translationDisplayGroup(segments, translations, index, fitsLine) {
    const shortPair = left => {
      const first = segments[left];
      const second = segments[left + 1];
      return first && second
        && first.end - first.start <= 1.35 && second.end - second.start <= 1.35
        && second.start - first.end <= 0.25;
    };
    const singleLine = position => {
      const text = cleanText(translations[position]).replace(/^\s*>>\s*/, "");
      return text && !text.includes(">>") && fitsLine(text) ? text : "";
    };
    let start = index;
    while (shortPair(start - 1)) start--;
    const position = index - (index - start) % 2;
    const first = singleLine(position);
    const second = shortPair(position) ? singleLine(position + 1) : "";
    if (first && second) {
      return { cue: { start: segments[position].start, end: segments[position + 1].end }, text: `${first} >> ${second}` };
    }
    return { cue: segments[index], text: translations[index] };
  }

  function cueIndexAt(segments, currentTime, maxGap = 0) {
    let low = 0;
    let high = segments.length - 1;
    while (low <= high) {
      const middle = (low + high) >> 1;
      const cue = segments[middle];
      if (currentTime < cue.start) high = middle - 1;
      else if (currentTime > cue.end) low = middle + 1;
      else return middle;
    }
    if (maxGap > 0 && high >= 0 && low < segments.length
      && segments[low].start - segments[high].end <= maxGap) return high;
    return -1;
  }

  function classifySubtitleOutcome(segments, translations) {
    const total = Array.isArray(segments) ? segments.length : 0;
    const completed = Array.isArray(translations)
      ? translations.slice(0, total).filter(value => cleanText(value)).length
      : 0;
    const coverage = total > 0 ? completed / total : 0;
    if (!total) return { kind: "load-error", total, completed, coverage };
    if (coverage >= 0.9) return { kind: "ready", total, completed, coverage };
    if (completed > 0) return { kind: "partial", total, completed, coverage };
    return { kind: "source-only", total, completed, coverage };
  }

  return {
    VERSION,
    breakLines,
    paginateTranslation,
    translationDisplayGroup,
    buildTranslationSegments,
    prepareTranslationSegments,
    formatTranslatedSegment,
    hasExtraSpeakerMarkers,
    hasTranslationInstructions,
    repairCachedTranslations,
    cleanText,
    classifySubtitleOutcome,
    cueIndexAt,
    detectTextLanguage,
    fingerprintSegments,
    normalizeLanguage,
    normalizeSegments,
    selectCaptionTrack,
    targetLanguageFor,
    validateTimeline,
  };
});
