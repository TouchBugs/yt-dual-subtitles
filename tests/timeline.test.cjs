const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const core = require("../content/timeline.js");

test("重叠、倒序和无效时间段会被规范化", () => {
  const input = [
    { text: "second sentence", start: 2, end: 6 },
    { text: "first sentence", start: 0, end: 4 },
    { text: "invalid", start: 7, end: 6 },
  ];
  const output = core.normalizeSegments(input, "en");
  const result = core.validateTimeline(output);
  assert.equal(result.ok, true, result.errors.join(","));
  assert.equal(output[0].start, 0);
  assert.ok(output.every(cue => cue.end > cue.start));
});

test("滚动自动字幕的重复前缀会被移除", () => {
  const output = core.normalizeSegments([
    { text: "we are building a reliable subtitle", start: 0, end: 4 },
    { text: "a reliable subtitle system for everyone", start: 2, end: 6 },
  ], "en");
  assert.equal(core.validateTimeline(output).ok, true);
  assert.ok(output.some(cue => cue.text.includes("system for everyone")));
  assert.equal(output.filter(cue => cue.text.includes("a reliable subtitle")).length, 1);
});

test("译文合并被时间戳切开的短语，原文时间轴保持独立", () => {
  const source = [
    { text: "You need to pay", start: 0, end: 1.6 },
    { text: "attention to this.", start: 1.8, end: 3.6 },
  ];
  const original = structuredClone(source);
  const translations = core.buildTranslationSegments(source, "en");
  assert.deepEqual(translations, [{ text: "You need to pay attention to this.", start: 0, end: 3.6 }]);
  assert.deepEqual(source, original);
  assert.equal(core.cueIndexAt(source, 1.7), -1);
  assert.equal(core.cueIndexAt(translations, 1.7), 0);
  assert.notEqual(core.fingerprintSegments(translations), core.fingerprintSegments(source));
});

test("整句拼接在句末、较长停顿和长度上限处保留边界", () => {
  const source = [
    { text: 'He said "hello."', start: 0, end: 1 },
    { text: "The next fragment", start: 1, end: 2 },
    { text: "After a pause", start: 2.8, end: 3.9 },
  ];
  assert.deepEqual(core.buildTranslationSegments(source, "en"), source);
  assert.equal(core.fingerprintSegments(core.buildTranslationSegments(source, "en")), core.fingerprintSegments(source));

  const tooLong = [{ text: "word ".repeat(35).trim(), start: 0, end: 2 },
    { text: "another piece ".repeat(4).trim(), start: 2, end: 3 }];
  assert.deepEqual(core.buildTranslationSegments(tooLong, "en"), tooLong);
});

test("连续的长句保持完整，跨字幕段的短语不会因总时长被拆开", () => {
  const source = [
    { text: "After the alarms went quiet and everybody left the building,", start: 27, end: 30.7 },
    { text: "the dispatcher told the arriving crew to look", start: 30.9, end: 34.5 },
    { text: "out for falling glass near the front entrance.", start: 34.7, end: 37.2 },
  ];
  assert.deepEqual(core.buildTranslationSegments(source, "en"), [{
    text: source.map(cue => cue.text).join(" "),
    start: 27,
    end: 37.2,
  }]);
});

test("中文拼接保留英文词之间的空格和中文标点", () => {
  const source = [
    { text: "我们用了 OpenAI", start: 0, end: 1 },
    { text: "API 来实现这个功能", start: 1, end: 2 },
    { text: "。", start: 2, end: 2.3 },
  ];
  assert.deepEqual(core.buildTranslationSegments(source, "zh"), [
    { text: "我们用了 OpenAI API 来实现这个功能。", start: 0, end: 2.3 },
  ]);
});

test("翻译使用相邻对白，音效标记保留在原字幕段", () => {
  const segments = [
    { start: 0, end: 1, text: "[music] The vote starts now." },
    { start: 1, end: 2, text: "[laughter]" },
    { start: 2, end: 3, text: "Raise your hand. [applause]" },
    { start: 3, end: 4, text: "We need six votes. [ __ ]" },
  ];
  const snapshot = structuredClone(segments);
  const items = core.prepareTranslationSegments(segments, "zh");
  assert.deepEqual(segments, snapshot);
  assert.deepEqual(items[2].context, {
    previous: ["The vote starts now."],
    next: ["We need six votes. [ __ ]"],
  });
  assert.equal(items[2].text, "Raise your hand.");
  assert.equal(core.formatTranslatedSegment(items[0], "投票开始。"), "[音乐] 投票开始。");
  assert.equal(core.formatTranslatedSegment(items[1], ""), "[笑声]");
  assert.equal(core.formatTranslatedSegment(items[2], "请举手。"), "请举手。 [掌声]");
});

test("本机缓存只重翻混入前文对白的译文段", () => {
  const segments = [
    { text: ">> A train is coming down the tracks." },
    { text: ">> Choose the green cuz he's like >> The one that [laughter]" },
    { text: ">> Wait. >> Stop." },
  ];
  const cache = [
    ">> 有一列火车开过来了。",
    ">好的。我们还是继续吧。>有一列火车正从轨道上下来。>在我们的新游戏中，选择谁活谁死。>哦。",
    ">> 等等。>> 停下。",
  ];
  const repaired = core.repairCachedTranslations(segments, cache);
  assert.deepEqual(repaired, [cache[0], "", cache[2]]);
  assert.match(cache[1], /火车/);
  assert.strictEqual(core.repairCachedTranslations(segments, repaired), repaired);
});

test("识别混入正文的翻译说明并仅修复命中的缓存段", () => {
  const segments = [
    { text: "Okay, that's disturbing." },
    { text: "We invited people to the presentation." },
    { text: "Here is the translation: welcome." },
  ];
  const cached = [
    "这太过分了。好的，这是简化后的中文翻译：这让人不安。",
    "我们邀请了一些人来听演示。",
    "以下是译文：欢迎。",
  ];
  assert.deepEqual(core.repairCachedTranslations(segments, cached), ["", cached[1], cached[2]]);
  assert.equal(core.hasTranslationInstructions("大家好。", "Here is the English translation: Hello."), true);
  assert.equal(core.hasTranslationInstructions("Hello.", "[Source Text] 你好。"), true);
  assert.equal(core.hasTranslationInstructions("We need a Chinese translation.", "我们需要中文翻译。"), false);
});

test("中英文断行最多返回两行", () => {
  const english = core.breakLines("This is a deliberately long English subtitle that should break near a natural word boundary instead of splitting a word.", "en");
  const chinese = core.breakLines("这是一条用于测试专业字幕断行效果的较长中文句子，应当优先在自然语义位置换行。", "zh");
  assert.ok(english.length <= 2);
  assert.ok(chinese.length <= 2);
  assert.equal(english.join(" ").includes("split ting"), false);
});

test("长译文分屏保持内容和时间轴，并优先使用附近的原字幕切换点", () => {
  const text = "Take a right. Cross the road. Wait at the light. We will meet there.";
  const cue = { start: 0, end: 6 };
  const source = [{ start: 0, end: 2.8 }, { start: 2.8, end: 6 }];
  const pages = core.paginateTranslation(text, cue, source, line => line.length <= 20);
  assert.deepEqual(pages.map(page => page.start), [0, 2.8]);
  assert.equal(pages.map(page => page.text).join(" ").replace(/\s+/g, " "), text);
  for (const page of pages) {
    const lines = page.text.split("\n");
    assert.ok(lines.length <= 2 && lines.every(line => line.length <= 20));
  }
  assert.deepEqual(cue, { start: 0, end: 6 });
  assert.equal(source[1].start, 2.8);
});

test("窄播放器上的译文可依时间分屏，并保留完整的组合字符", () => {
  const text = "请往前走。然后在路口等我。👩‍👩‍👦";
  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  const pages = core.paginateTranslation(text, { start: 1, end: 2 }, [], line => [...segmenter.segment(line)].length <= 4);
  assert.ok(pages.length > 1);
  assert.equal(pages.map(page => page.text).join("").replace(/\n/g, ""), text);
  assert.ok(pages.at(-1).text.includes("👩‍👩‍👦"));
  assert.equal(pages[0].start, 1);
  assert.ok(pages.every((page, index) => page.start < 2 && (!index || page.start > pages[index - 1].start)));
});

test("紧挨的短对白在播放层合屏，跳到第二句时保持同一屏", () => {
  const cues = [{ start: 0, end: 0.5 }, { start: 0.6, end: 1.4 }, { start: 1.45, end: 2.1 }];
  const translations = [">> 是吗？", ">> 没错。", ">> 继续。"];
  const fits = text => text.length <= 18;
  const first = core.translationDisplayGroup(cues, translations, 0, fits);
  assert.deepEqual(core.translationDisplayGroup(cues, translations, 1, fits), first);
  assert.equal(core.cueIndexAt(cues, 0.55, 0.25), 0);
  assert.equal(core.cueIndexAt(cues, 0.55), -1);
  assert.deepEqual(core.paginateTranslation(first.text, first.cue, cues, fits), [{ start: 0, text: "是吗？\n没错。" }]);
  assert.deepEqual(translations, [">> 是吗？", ">> 没错。", ">> 继续。"]);
});

test("快速接话合到两行内，较长的屏幕分到更多阅读时间", () => {
  const fast = core.paginateTranslation(">> 好。 >> 不。 >> 对。 >> 等等。", { start: 0, end: 1 }, [], text => text.length < 16);
  assert.equal(fast.length, 1);
  assert.equal(fast[0].text, "好。 — 不。\n对。 — 等等。");
  const pages = core.paginateTranslation(">> 好。 >> 对。 >> 这一句话要明显比前两句更长。", { start: 0, end: 3 }, [{ start: 2.5 }], text => text.length <= 20);
  assert.equal(pages.length, 2);
  assert.ok(pages[1].start >= 0.9);
  assert.ok(3 - pages[1].start > pages[1].start);
});

test("字幕已经可显示时，后续异常不会被归类为加载失败", () => {
  const segments = [
    { text: "first", start: 0, end: 1 },
    { text: "second", start: 1, end: 2 },
  ];
  assert.equal(core.classifySubtitleOutcome([], []).kind, "load-error");
  assert.equal(core.classifySubtitleOutcome(segments, []).kind, "source-only");
  assert.equal(core.classifySubtitleOutcome(segments, ["第一条", ""]).kind, "partial");
  assert.equal(core.classifySubtitleOutcome(segments, ["第一条", "第二条"]).kind, "ready");
});

test("自动和固定翻译方向会得到稳定目标语言", () => {
  assert.equal(core.targetLanguageFor("zh-Hant", "auto"), "en");
  assert.equal(core.targetLanguageFor("en-US", "auto"), "zh");
  assert.equal(core.targetLanguageFor("zh-Hant", "zh-CN"), "zh");
  assert.equal(core.targetLanguageFor("en-US", "en"), "en");
});

test("固定方向找不到预期源语言时仍保留现有字幕", () => {
  const traditionalChinese = { languageCode: "zh-Hant", baseUrl: "https://example.test/zh", kind: "manual" };
  const englishAutomatic = { languageCode: "en-US", baseUrl: "https://example.test/en", kind: "asr" };

  assert.equal(core.selectCaptionTrack([traditionalChinese], "en"), traditionalChinese);
  assert.equal(core.selectCaptionTrack([traditionalChinese], "zh-CN"), traditionalChinese);
  assert.equal(core.selectCaptionTrack([traditionalChinese, englishAutomatic], "zh-CN"), englishAutomatic);
});

test("夹具源字幕缓存规范化后均生成有效时间轴", () => {
  const cacheDir = path.join(__dirname, "fixtures", "legacy-cache");
  const files = fs.readdirSync(cacheDir).filter(file => file.endsWith(".json"));
  assert.ok(files.length >= 4);
  for (const file of files) {
    const data = JSON.parse(fs.readFileSync(path.join(cacheDir, file), "utf8"));
    const normalized = core.normalizeSegments(data.segments, data.lang);
    const result = core.validateTimeline(normalized);
    assert.equal(result.ok, true, `${file}: ${result.errors.slice(0, 5).join(",")}`);
    assert.ok(normalized.length >= 2, file);
  }
});

test("无 YouTube 字幕的视频可从 Whisper 夹具恢复", () => {
  const cacheFile = path.join(__dirname, "fixtures", "legacy-cache", "boW53RZdeNg.json");
  const data = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
  assert.equal(data.source, "whisper");
  assert.equal(data.videoId, "boW53RZdeNg");
  assert.ok(data.segments.length >= 4);
  const normalized = core.normalizeSegments(data.segments, data.lang);
  assert.equal(core.validateTimeline(normalized).ok, true);
  assert.ok(normalized.some(cue => cue.text.includes("local recognition")));
});
