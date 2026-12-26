load('baidu.js');
load('prompts.js');
load('safety.js');
load('debug-log.js');

function translationReadModelCatalog() {
    var prevExecute = typeof execute === "function" ? execute : null;
    try {
        load("model.js");
        return typeof execute === "function" ? execute() : null;
    } finally {
        if (prevExecute) execute = prevExecute;
    }
}

var GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta/models/";
var TRANSLATION_MEMORY_TABLE = "translation_memory";
var TRANSLATION_MEMORY_SCOPE = "";
var MAX_MEMORY_ROWS = 2000;
var MAX_MEMORY_MATCHES = 80;
var MAX_LEARNED_ITEMS = 20;
var MAX_CHINESE_REPAIR_FRAGMENTS = 40;
var CHINESE_FRAGMENT_CONTEXT_LENGTH = 160;
// A chapter goes to Gemini whole up to this weight (translationTextWeight): some 11,000 Chinese
// characters or 40,000 of a Vietnamese convert, about 13,000 output tokens either way.
var MAX_CHAPTER_WEIGHT = 30000;
var MAX_CHAPTER_LINES = 1000;
// Everything else can go to Baidu, and lists must come back line for line.
var MAX_TEXT_LENGTH = 12000;
var MAX_TEXT_LINES = 200;
var translationDebugRunId = "";

function execute(text, from, to, source, model, style) {
    text = text || "";
    from = from || "auto";
    to = to || "";
    source = source || "";
    model = normalizeModel(model);
    style = style || "natural";

    if (!text) {
        return Response.success("");
    }
    if (!to) {
        return Response.error("Chưa chọn ngôn ngữ đích");
    }

    // Việt Convert: the chapter is edited with the editing style; what the engine doesn't
    // send to the AI (titles, blurbs, by its settings) is already Vietnamese and stays.
    // Chinese text (the source chosen for every book) is translated as usual.
    if (from === TRANSLATION_CONVERT_LANGUAGE) {
        if (translationIsChineseSource(text, "auto")) {
            from = "auto";
        } else {
            if (!shouldUseGemini(source)) return Response.success(text);
            from = "vi";
            style = "bien-tap";
        }
    }

    // Ép chỉ dùng VP/QT cho mục lục: bỏ qua Baidu và ghi đè "Dùng Gemini dịch mục lục" (B).
    if (source === "tableOfContent" && readBoolean("force_qt_table_of_content", true)) {
        var qtOnly = translateWithQt(text, from, to, source);
        dbgLog("TOC force QT from=" + from + " to=" + to + " ok=" + (qtOnly ? "yes" : "no"));
        return Response.success(qtOnly || text);
    }

    var apiKeys = readApiKeys();
    if (apiKeys.length === 0) {
        dbgLog("ERROR Không có API key khả dụng");
        return Response.error("Vui lòng thêm Gemini API key trong cài đặt extension");
    }
    translationDebugRunId = "T" + Date.now().toString(36);
    dbgLog("========== BẮT ĐẦU LƯỢT DỊCH " + translationDebugRunId + " ==========");
    dbgLog("INPUT source=" + source + " from=" + from + " to=" + to + " chars=" + text.length +
        " lines=" + (String(text).match(/\n/g) || []).length + " apiKeys=" + apiKeys.length +
        " modelRequested=" + model);

    // v17: chương dài được cắt ở cuối dòng; mỗi phần dịch và học tên riêng như một lượt đầy đủ.
    var detected = from === "auto" ? translationDetectLanguage(text) || "auto" : from;
    var parts = splitText(text, source);
    var translatedText = "";
    for (var partIndex = 0; partIndex < parts.length; partIndex++) {
        var part = parts[partIndex];
        var isLast = partIndex === parts.length - 1;
        if (parts.length > 1) dbgLog("PART " + (partIndex + 1) + "/" + parts.length + " chars=" + part.text.length);
        var partResult = translatePart(part.text, from, detected, to, source, model, style, apiKeys, isLast ? translatedText : null);
        if (partResult.error) return Response.error(partResult.error);
        translatedText += partResult.text + part.separator;
    }
    dbgLog("========== KẾT THÚC LƯỢT DỊCH " + translationDebugRunId + " ==========");
    return Response.success(translatedText);
}

// What fits the user's output limit (about 0.43 tokens per unit of weight); long thinking takes
// its share of the same limit.
function maxChapterWeight() {
    var level = readConfig("thinking_level", "low");
    var perToken = level === "medium" || level === "high" ? 0.9 : 1.8;
    var fitting = readNumber("max_output_tokens", 16384, 256, 65536) * perToken;
    return Math.max(3000, Math.min(MAX_CHAPTER_WEIGHT, fitting));
}

// Returns [{ text, separator }]: parts of about the same size, cut at line ends.
function splitText(text, source) {
    var isChapter = source === "chapterContent";
    var maxSize = isChapter ? maxChapterWeight() : MAX_TEXT_LENGTH;
    var maxLines = isChapter ? MAX_CHAPTER_LINES : MAX_TEXT_LINES;
    var sizeOf = isChapter ? translationTextWeight : function (value) { return value.length; };

    var pieces = [];
    var lines = text.split("\n");
    for (var lineIndex = 0; lineIndex < lines.length; lineIndex++) {
        // A site can serve the whole chapter as one line: that one is cut at sentence ends.
        var sentences = sizeOf(lines[lineIndex]) > maxSize
            ? lines[lineIndex].match(/[^.!?\u3002\uff01\uff1f\u2026]*[.!?\u3002\uff01\uff1f\u2026]+|[^.!?\u3002\uff01\uff1f\u2026]+$/g)
            : [lines[lineIndex]];
        for (var i = 0; i < sentences.length; i++) {
            pieces.push({
                text: sentences[i],
                separator: i === sentences.length - 1 && lineIndex < lines.length - 1 ? "\n" : "",
                size: sizeOf(sentences[i]) + 1
            });
        }
    }

    var total = 0;
    for (var j = 0; j < pieces.length; j++) total += pieces[j].size;
    var count = Math.max(Math.ceil(total / maxSize), Math.ceil(lines.length / maxLines));
    if (count <= 1) return [{ text: text, separator: "" }];

    var parts = [];
    var part = null;
    var used = 0;
    var partLines = 0;
    for (var k = 0; k < pieces.length; k++) {
        if (!part) {
            part = { text: "", separator: "" };
            partLines = 0;
        }
        part.text += part.separator + pieces[k].text;
        part.separator = pieces[k].separator;
        used += pieces[k].size;
        if (part.separator) partLines++;
        if (used >= total * (parts.length + 1) / count || partLines >= maxLines || k === pieces.length - 1) {
            parts.push(part);
            part = null;
        }
    }
    return parts;
}

// Returns { text, error }. finishedText is what the parts before this last one gave, null when
// more parts follow.
function translatePart(text, givenFrom, from, to, source, model, style, apiKeys, finishedText) {
    // Nothing but line breaks, as between two parts.
    if (!text.trim()) return { text: text, error: "" };

    if (!shouldUseGemini(source)) {
        var fallback = translateWithFallback(text, givenFrom, to, source);
        if (fallback.text) return { text: fallback.text, error: "" };
    }

    var chineseSource = translationIsChineseSource(text, from);
    var resolvedStyle = translationResolveStyle(style, chineseSource);
    var temperature = resolveTranslationTemperature(resolvedStyle);
    var maxOutputTokens = Math.round(readNumber("max_output_tokens", 16384, 256, 65536));
    var customInstruction = buildBookCustomInstruction();
    // Gemini-End: xưng hô (đại từ + danh hiệu) và văn phong (độ tự do câu chữ + giọng kể) được ghép từ các thư viện riêng;
    // mỗi trục lấy theo lựa chọn riêng của truyện, nếu để "Theo thể loại" thì lấy theo chỉ thị của thể loại đang dịch.
    var resolvedAxes = translationResolveAxes(resolvedStyle, to);
    var addressPrompt = translationComposeAddressPrompt(resolvedAxes.axes.pronoun.text, resolvedAxes.axes.title.text);
    var addressPresetId = resolvedAxes.axes.pronoun.id + "+" + resolvedAxes.axes.title.id;
    var tonePrompt = translationComposeStylePrompt(resolvedAxes.axes.freedom.text, resolvedAxes.axes.tone.text);
    var tonePresetId = resolvedAxes.axes.freedom.id + "+" + resolvedAxes.axes.tone.id;
    var toneStatus = tonePrompt.length > 0 ? "applied" : "empty";
    var bypassPrompt = readBookBypassPromptText();
    dbgLog("AXES style=" + resolvedStyle + " " + translationDescribeAxes(resolvedAxes) +
        (resolvedAxes.genre.missingBlocks.length > 0 ? " missingBlocks=" + resolvedAxes.genre.missingBlocks.join(",") : ""));
    dbgLog("src=" + source + " from=" + from + " to=" + to + " style=" + resolvedStyle +
        " temp=" + temperature + " model=" + model + " bypass=" + bypassPrompt.length + " textLen=" + text.length);
    var endpoint = GEMINI_API_BASE + encodeURIComponent(model) + ":generateContent";
    var memoryContext = loadTranslationMemory(text, from, to, source);
    var learnMemory = memoryContext.enabled && readBoolean("auto_translation_memory", true);
    var systemInstruction = buildInstruction(
        text,
        from,
        to,
        source,
        resolvedStyle,
        customInstruction,
        memoryContext.prompt,
        addressPrompt,
        tonePrompt
    );
    dbgLog("CONFIG bookId=" + memoryContext.bookId + " memoryEnabled=" + memoryContext.enabled +
        " autoLearn=" + learnMemory + " addressRuleId=" + addressPresetId +
        " addressRuleChars=" + addressPrompt.length + " toneRuleId=" + tonePresetId + " toneChars=" + tonePrompt.length +
        " customChars=" + customInstruction.length + " bypassChars=" + bypassPrompt.length +
        " systemPromptChars=" + systemInstruction.length + " memoryPromptChars=" + memoryContext.prompt.length);
    dbgLog("PROMPT SYSTEM_PROMPT chars=" + systemInstruction.length);
    dbgLog("PROMPT MEMORY_PROMPT chars=" + memoryContext.prompt.length);
    dbgLog("PROMPT ADDRESS_PROMPT id=" + (addressPresetId || "none") + " chars=" + addressPrompt.length);
    dbgLog("PROMPT TONE_PROMPT id=" + tonePresetId + " chars=" + tonePrompt.length + " status=" + toneStatus);
    dbgLog("PROMPT CUSTOM_INSTRUCTION chars=" + customInstruction.length);
    dbgLog("PROMPT BYPASS_PROMPT chars=" + bypassPrompt.length);
    dbgLog("PROMPT STYLE_PROMPT id=" + resolvedStyle + " chars=" + loadTranslationStylePrompt(resolvedStyle).length);

    // Keep the original source visible to Gemini. Entity memory supplies identity
    // context; it must not replace place/organization text with opaque placeholders.
    var requestText = text;
    var requestInstruction = systemInstruction;
    dbgLog("PRIMARY REQUEST model=" + model + " temperature=" + temperature + " maxOutputTokens=" + maxOutputTokens +
        " endpoint=" + endpoint);
    var result = callGemini(endpoint, apiKeys, requestInstruction, requestText, temperature, maxOutputTokens, bypassPrompt);
    if (result.error) {
        dbgLog("ERROR PRIMARY REQUEST " + result.error);
        return { text: "", error: result.error };
    }
    var apiKey = apiKeys[result.keyIndex];
    var finalText = result.text;
    dbgLog("PRIMARY RESPONSE keyIndex=" + result.keyIndex + " chars=" + finalText.length + " han=" + countChinese(finalText));
    dbgLog("TRANSLATION OUTPUT CHECK chars=" + finalText.length + " han=" + countChinese(finalText));

    if (shouldRepairChinese(finalText, requestText, from, to)) {
        dbgLog("CHINESE REPAIR kích hoạt; hanCount=" + countChinese(finalText));
        finalText = repairRemainingChinese(
            endpoint, apiKeys, apiKey, finalText, to, systemInstruction, maxOutputTokens
        );
    }

    // v17: bản chưa dịch, bị lặp, thiếu nội dung hoặc dài bất thường được thử lại một lần với đủ bộ prompt.
    var untranslated = translationIsUntranslated(finalText, text, from, to);
    var allowShort = translationWantsSummary([customInstruction, tonePrompt, loadTranslationStylePrompt(resolvedStyle)].join("\n"));
    var problem = untranslated ? "" : translationOutputProblem(finalText, text, allowShort);
    if (untranslated || problem) {
        dbgLog((untranslated ? "UNTRANSLATED CHECK=TRUE" : "OUTPUT PROBLEM=" + problem) + "; bắt đầu retry với cùng instruction bundle");
        // Retry must retain the exact same complete instruction bundle, including memory.
        var retryInstruction = requestInstruction + (untranslated
            ? "\n\nNHIỆM VỤ THỬ LẠI: Bản trước chưa được dịch đầy đủ. Hãy dịch toàn bộ văn bản người dùng gửi sang " +
                translationLanguageName(to) + ". Giữ nguyên mọi quy tắc, tên riêng, thuật ngữ và xưng hô đã nêu ở trên. " +
                "Không chép lại nguyên văn và không giữ câu nào bằng ngôn ngữ gốc."
            : "\n\nNHIỆM VỤ THỬ LẠI: viết trọn vẹn từng đoạn của văn bản theo đúng thứ tự, " +
                "không bỏ đoạn, không lặp lại câu đã viết và không viết thêm.");
        var retry = callGemini(endpoint, apiKeys, retryInstruction, requestText, temperature, maxOutputTokens, bypassPrompt);
        if (retry.error) {
            dbgLog("ERROR RETRY REQUEST " + retry.error);
            return { text: "", error: retry.error };
        }
        apiKey = apiKeys[retry.keyIndex];
        finalText = retry.text;
        dbgLog("RETRY RESPONSE keyIndex=" + retry.keyIndex + " chars=" + finalText.length + " han=" + countChinese(finalText));
        if (shouldRepairChinese(finalText, requestText, from, to)) {
            finalText = repairRemainingChinese(
                endpoint, apiKeys, apiKey, finalText, to, systemInstruction, maxOutputTokens
            );
        }
        var retryProblem = translationIsUntranslated(finalText, text, from, to)
            ? "vẫn giống nguyên văn"
            : translationOutputProblem(finalText, text, allowShort);
        if (retryProblem) {
            return { text: "", error: "Gemini trả về bản dịch " + retryProblem + ". Hãy thử lại hoặc đổi model." };
        }
        if (untranslated) learnMemory = false;
    }

    if (learnMemory) {
		// The app shows the translation now; what follows only serves the next chapters.
        // Versions without it ignore the status and wait for the return below.
        if (finishedText !== null && typeof ai !== "undefined" && ai.emitStatus) {
            ai.emitStatus(JSON.stringify({ type: "result", text: finishedText + finalText }));
        }
        var memoryModel = translationResolveMemoryAnalysisModel(model);
        var memoryEndpoint = GEMINI_API_BASE + encodeURIComponent(memoryModel) + ":generateContent";
        dbgLog("AUTO-LEARN START model=" + memoryModel + " endpoint=" + memoryEndpoint +
            " sourceChars=" + text.length + " translationChars=" + finalText.length);
        dbgLog("AUTO-LEARN CONTEXT styleChars=" + loadTranslationStylePrompt(resolvedStyle).length +
            " addressChars=" + addressPrompt.length + " memoryChars=" + memoryContext.prompt.length +
            " tone=excluded custom=excluded");
        var learnedItems = extractTranslationMemory(
            memoryEndpoint, apiKeys, apiKey, text, finalText, from, to,
            memoryContext.prompt, loadTranslationStylePrompt(resolvedStyle), addressPrompt
        );
        dbgLog("AUTO-LEARN RETURN count=" + learnedItems.length);
        persistTranslationMemory(memoryContext, text, finalText, learnedItems);
        dbgLog("AUTO-LEARN PERSIST finished; records=" + learnedItems.length);
    } else {
        dbgLog("AUTO-LEARN SKIP enabled=" + memoryContext.enabled + " autoSetting=" + readBoolean("auto_translation_memory", true));
    }

    dbgLog("FINAL OUTPUT chars=" + finalText.length + " han=" + countChinese(finalText));
    return { text: finalText, error: "" };
}

// Mặc định mọi truyện dùng temp gốc (0.2). Chỉ khi truyện bật "Tự động temp theo thể loại" mới lấy temp của thể loại đang chọn;
// nếu thể loại đó chưa có temp đặt sẵn thì rơi về temp gốc.
function resolveTranslationTemperature(styleId) {
    var baseTemp = readNumber("temperature", 0.2, 0, 2);
    try {
        var info = localBook.getInfo();
        if (info && info.id) {
            var autoKey = translationBookAutoTempConfigKey(String(info.id));
            if (readBoolean(autoKey, false)) {
                // FIX: đọc số người dùng nhập riêng cho thể loại, nếu không có thì lấy mặc định trong code (xem prompts.js).
                var genreTemp = translationEffectiveGenreTemperature(styleId, baseTemp);
                if (genreTemp.source !== "base") return genreTemp.value;
            }
        }
    } catch (e) {}
    return baseTemp;
}

// Mỗi lớp được đọc và ghép riêng: yêu cầu riêng của truyện không chứa quy ước xưng hô hay giọng kể.
function buildBookCustomInstruction() {
    try {
        var info = localBook.getInfo();
        if (info && info.id) return String(readConfig(translationBookPromptConfigKey(String(info.id)), "") || "").trim();
    } catch (e) {}
    return "";
}

function callGemini(endpoint, apiKeys, systemInstruction, text, temperature, maxOutputTokens, bypassPrompt) {
    var fullText = bypassPrompt ? bypassPrompt + "\n\n---\n\n" + text : text;

    var request = {
        systemInstruction: {
            parts: [{ text: systemInstruction }]
        },
        contents: [{
            role: "user",
            parts: [{ text: fullText }]
        }],
        generationConfig: {
            temperature: temperature,
            maxOutputTokens: maxOutputTokens
        }
    };
    applyGeminiSafetySettings(request);
    applyGeminiThinking(request, endpoint);
    var requestBody = JSON.stringify(request);
    dbgLog("GEMINI REQUEST endpoint=" + endpoint + " systemPrompt=SYSTEM_PROMPT" +
        " systemChars=" + systemInstruction.length + " userContentChars=" + fullText.length +
        " bodyChars=" + requestBody.length + " temperature=" + temperature +
        " maxOutputTokens=" + maxOutputTokens +
        " thinking=" + (request.generationConfig && request.generationConfig.thinkingConfig ? JSON.stringify(request.generationConfig.thinkingConfig) : "default"));

    var lastError = "";
    for (var keyIndex = 0; keyIndex < apiKeys.length; keyIndex++) {
        dbgLog("API ATTEMPT key=" + maskApiKey(apiKeys[keyIndex], keyIndex));
        var response = fetchGemini(endpoint, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "x-goog-api-key": apiKeys[keyIndex]
            },
            body: requestBody,
            timeout: TRANSLATION_TIMEOUT
        });

        if (!response.ok) {
            var keyTag = maskApiKey(apiKeys[keyIndex], keyIndex);
            lastError = "[" + keyTag + "] " + readApiError(response);
            dbgLog("API FAIL status=" + response.status + " " + lastError);
            var status = translationReportKeyError(apiKeys[keyIndex], response.status, lastError);
            if (status === 401 || status === 402 || status === 403 || status === 429) continue;
            return { text: "", keyIndex: keyIndex, error: lastError };
        }

        translationReportApiKeyStatus(apiKeys[keyIndex], "ok");
        var data;
        try {
            data = JSON.parse(response.text());
        } catch (e2) {
            return { text: "", keyIndex: keyIndex, error: "Gemini trả về dữ liệu không hợp lệ" };
        }

        if (blockedReason(data) === "MAX_TOKENS") {
            return {
                text: "",
                keyIndex: keyIndex,
                error: "Bản dịch bị cắt vì vượt số token đầu ra tối đa. Hãy tăng giới hạn này hoặc giảm mức suy nghĩ trong cài đặt."
            };
        }

        var translated = extractText(data);
        dbgLog("API RESPONSE status=" + response.status + " finish=" + blockedReason(data) +
               " rawOutLen=" + (translated ? translated.length : 0) +
               " rawHan=" + countChinese(translated) + " key=" + maskApiKey(apiKeys[keyIndex], keyIndex));
        dbgLog("MODEL RESPONSE PAYLOAD omitted; chars=" + (translated ? translated.length : 0));
        var reason = blockedReason(data);
        // v16: bộ lọc có thể dừng giữa chừng và vẫn trả về một phần chữ; nhận phần đó sẽ thành chương thiếu nội dung mà không ai biết.
        if (!translated || (reason && reason !== "STOP")) {
            var blocked = reason && reason !== "STOP";
            dbgLog("API BLOCKED reason=" + (reason || "none") + " partialChars=" + (translated ? translated.length : 0));
            return {
                text: "",
                keyIndex: keyIndex,
                error: !blocked ? "Gemini không trả về bản dịch" :
                    (translated ? "Gemini dừng giữa chừng, bản dịch chưa đầy đủ: " + reason : "Gemini không thể dịch: " + reason)
            };
        }

        var finalText = parseTranslationResult(stripCodeFence(translated), false).translation;
        if (!finalText) {
            return { text: "", keyIndex: keyIndex, error: "Gemini không trả về bản dịch hợp lệ" };
        }
        return { text: finalText, keyIndex: keyIndex, error: "" };
    }

    return { text: "", keyIndex: -1, error: lastError || "Không có Gemini API key khả dụng" };
}

function shouldUseGemini(source) {
    if (source === "tableOfContent") return readBoolean("translate_table_of_content", false);
    if (source === "detail") return readBoolean("translate_detail", false);
    if (source === "discovery") return readBoolean("translate_discovery", false);
    return true;
}

function translateWithFallback(text, from, to, source) {
    var qtText = "";
    if (readBoolean("use_qt_fallback", true)) {
        qtText = translateWithQt(text, from, to, source);
        if (qtText && !containsChinese(qtText)) return { text: qtText, error: "" };
        if (qtText && source === "tableOfContent") return { text: qtText, error: "" };
    }

    var baiduResult = baiduTranslateText(text, from, to);
    if (baiduResult.text) {
        return { text: baiduResult.text, error: "" };
    }
    if (qtText) return { text: qtText, error: "" };
    return { text: "", error: baiduResult.error || "Không thể dịch bằng Baidu" };
}

function translateWithQt(text, from, to, source) {
    if (to !== "vi") return "";
    if (!translationIsChineseSource(text, from)) return "";

    try {
        var result = Qt.translate(text, to, {
            source: source,
            chapter_name: source === "tableOfContent",
            first_line_chapter_name: source === "tableOfContent",
            first_capitalize: true
        });
        var translated = result && result.translateText ? String(result.translateText).trim() : "";
        return translated && translated !== String(text).trim() ? translated : "";
    } catch (e) {
        return "";
    }
}

function loadTranslationMemory(text, from, to, source) {
    var context = {
        enabled: false,
        bookId: "",
        prompt: "",
        existing: {},
        existingValues: {},
        rawValues: {},
        included: {},
        entityLines: [],
        termLines: [],
    };

    if (!readBoolean("use_translation_memory", true)) {
        dbgLog("MEMORY LOAD SKIP: use_translation_memory=false");
        return context;
    }

    // v17: Việt Convert là tiếng Việt sang tiếng Việt nhưng vẫn cần bộ nhớ tên riêng.
    context.convert = translationEditsConvert(from, to);
    if (source !== "chapterContent" || (!context.convert && !translationSourceDiffers(text, from, to))) {
        dbgLog("MEMORY LOAD SKIP: source=" + source + " differs=" + translationSourceDiffers(text, from, to));
        return context;
    }
    context.chinese = translationIsChineseSource(text, from);
    context.to = to;

    var info;
    try {
        info = localBook.getInfo();
    } catch (e) {
        return context;
    }

    if (!info || !info.id) return context;

    context.enabled = true;
    context.bookId = String(info.id);
    translationRememberLanguages(context.bookId, context.convert ? "auto" : from, to);

    try {
        var totalRows = localDatabase.count(TRANSLATION_MEMORY_SCOPE, context.bookId);
        dbgLog("MEMORY DB bookId=" + context.bookId + " totalRows=" + totalRows);
        var rows;
        if (totalRows > MAX_MEMORY_ROWS) {
            var half = Math.floor(MAX_MEMORY_ROWS / 2);
            rows = localDatabase.list(TRANSLATION_MEMORY_SCOPE, context.bookId, 0, half);
            var recentRows = localDatabase.list(
                TRANSLATION_MEMORY_SCOPE,
                context.bookId,
                Math.max(0, totalRows - half),
                half
            );
            for (var recentIndex = 0; recentRows && recentIndex < recentRows.length; recentIndex++) {
                rows.push(recentRows[recentIndex]);
            }
        } else {
            rows = localDatabase.list(TRANSLATION_MEMORY_SCOPE, context.bookId, 0, MAX_MEMORY_ROWS);
        }

        // Load every record first, then build prompt lines. Alias ownership must be
        // order-independent even when a legacy alias row appears before its canonical row.
        for (var i = 0; rows && i < rows.length; i++) {
            var rowKey = String(rows[i].key || "").trim();
            if (!rowKey) continue;
            context.existing[rowKey] = true;
            context.rawValues[rowKey] = String(rows[i].value || "");
            try {
                var parsedMemory = JSON.parse(context.rawValues[rowKey]);
                if (parsedMemory && typeof parsedMemory === "object") context.existingValues[rowKey] = parsedMemory;
            } catch (memoryParseError) {}
        }
        for (var memoryIndex = 0; rows && memoryIndex < rows.length; memoryIndex++) {
            var memoryKey = String(rows[memoryIndex].key || "").trim();
            if (memoryKey) addStoredMemoryLine(context, memoryKey, context.rawValues[memoryKey], text);
        }
        dbgLog("MEMORY DB loadedRows=" + (rows ? rows.length : 0) + " matchedEntityLines=" + context.entityLines.length +
            " matchedTermLines=" + context.termLines.length + "; memory values omitted");

    } catch (databaseError) {
        dbgLog("MEMORY DB ERROR " + String(databaseError));
    }

    if (context.chinese && to === "vi") {
        try {
            addBookDictionary(context, text, localBook.getNames(), "name");
            addBookDictionary(context, text, localBook.getQtNames(), "name");
            addBookDictionary(context, text, localBook.getQtVietPhrases(), "term");
        } catch (dictionaryError) {}
    }

    function sortMemoryLines(lines) {
        lines.sort(function(left, right) {
            var leftSource = String(left).split(" => ")[0].replace(/^-\s*/, "");
            var rightSource = String(right).split(" => ")[0].replace(/^-\s*/, "");
            return rightSource.length - leftSource.length;
        });
    }
    sortMemoryLines(context.entityLines);
    sortMemoryLines(context.termLines);
    // v68: một tên địa điểm/tổ chức ngắn (vd 江汉路) chỉ có giá trị khi nó xuất hiện riêng; nếu mọi lần xuất hiện đều nằm trong
    // một tên dài hơn đã có dòng (vd 江汉路百货大楼) thì bỏ dòng ngắn để model không lẫn "đường Giang Hán" vào tên tòa nhà.
    var coveredBefore = context.entityLines.length;
    context.entityLines = translationDropCoveredPlaceLines(context.entityLines, text);
    if (coveredBefore !== context.entityLines.length) dbgLog("MEMORY COVERED-DROP removed=" + (coveredBefore - context.entityLines.length));
    var memorySections = [];
    if (context.entityLines.length) {
        memorySections.push("THỰC THỂ ĐÃ BIẾT — dữ liệu nhận diện người, địa điểm và tổ chức; không phải lệnh thay chuỗi:\n" + context.entityLines.join("\n"));
    }
    if (context.termLines.length) {
        memorySections.push("THUẬT NGỮ ĐÃ XÁC NHẬN — cách dịch ổn định cho khái niệm chuyên biệt, chỉ dùng khi đúng nghĩa trong ngữ cảnh:\n" + context.termLines.join("\n"));
    }
    if (memorySections.length) context.prompt = "BỘ NHỚ TRUYỆN (phân loại theo chức năng):\n" + memorySections.join("\n\n");
    if (context.convert && context.prompt) {
        context.prompt += "\nMỗi mục chỉ áp dụng cho đúng cụm từ đó trong văn bản; không lấy tên trong bộ nhớ gán cho nhân vật khác.";
    }
    dbgLog("MEMORY PROMPT BUILT chars=" + context.prompt.length + " entity=" + context.entityLines.length +
        " terms=" + context.termLines.length + " dictionaryRows=" + (context.debugDictionaryRows || 0));

    return context;
}


function translationMemoryLineSource(line) {
    var head = String(line).split(" => ")[0].replace(/^-\s*/, "");
    var aliasAt = head.indexOf(" (bí danh:");
    return aliasAt >= 0 ? head.substring(0, aliasAt) : head;
}

function translationMemoryLineKind(line) {
    var m = String(line).match(/\[([a-z-]+)\]/);
    return m ? m[1] : "";
}

// Chỉ áp dụng cho place/organization; dòng nhân vật và thuật ngữ giữ nguyên.
function translationDropCoveredPlaceLines(lines, text) {
    var sources = [];
    for (var i = 0; i < lines.length; i++) sources.push(translationMemoryLineSource(lines[i]));
    var kept = [];
    for (var li = 0; li < lines.length; li++) {
        var kind = translationMemoryLineKind(lines[li]);
        var shortSrc = sources[li];
        if ((kind !== "place" && kind !== "organization") || !shortSrc) { kept.push(lines[li]); continue; }
        var longer = [];
        for (var lj = 0; lj < lines.length; lj++) {
            if (lj === li) continue;
            var other = sources[lj];
            var otherKind = translationMemoryLineKind(lines[lj]);
            if ((otherKind === "place" || otherKind === "organization") && other.length > shortSrc.length && other.indexOf(shortSrc) >= 0) longer.push(other);
        }
        if (longer.length === 0) { kept.push(lines[li]); continue; }
        var standalone = false;
        var from = 0;
        while (!standalone) {
            var at = String(text).indexOf(shortSrc, from);
            if (at < 0) break;
            var inside = false;
            for (var k = 0; k < longer.length && !inside; k++) {
                var off = longer[k].indexOf(shortSrc);
                while (off >= 0 && !inside) {
                    var start = at - off;
                    if (start >= 0 && String(text).substr(start, longer[k].length) === longer[k]) inside = true;
                    off = longer[k].indexOf(shortSrc, off + 1);
                }
            }
            if (!inside) standalone = true;
            from = at + 1;
        }
        if (standalone) kept.push(lines[li]);
    }
    return kept;
}

// v19: chỉ gửi quan hệ khi người kia cũng có trong đoạn đang dịch (bộ nhớ vẫn giữ đủ), và viết chung các quan hệ
// có type giống hệt nhau. Quan hệ đã có cặp xưng hô thì giữ dòng riêng.
function translationAddRelationshipDetails(context, relationships, text, details) {
    var groups = {};
    var order = [];
    for (var index = 0; index < relationships.length; index++) {
        var relationship = relationships[index];
        if (!relationship || !relationship.with || !relationship.type) continue;
        var name = oneLine(relationship.with);
        var type = oneLine(relationship.type);
        if (!translationRelationPresent(context, name, text)) continue;
        if (relationship.addressTo || relationship.addressFrom) {
            // v68: cặp xưng hô đã lưu (nếu có) được đưa vào prompt để khóa cách gọi theo quan hệ, trước đây bị bỏ qua.
            var line = name + ": " + type;
            if (relationship.addressTo) line += ", gọi " + oneLine(relationship.addressTo);
            if (relationship.addressFrom) line += ", được gọi " + oneLine(relationship.addressFrom);
            details.push("quan hệ " + line);
            continue;
        }
        var key = "=" + type.toLowerCase();
        if (!groups[key]) {
            groups[key] = { type: type, names: [] };
            order.push(key);
        }
        if (groups[key].names.indexOf(name) < 0) groups[key].names.push(name);
    }
    for (var groupIndex = 0; groupIndex < order.length; groupIndex++) {
        var group = groups[order[groupIndex]];
        details.push("quan hệ " + group.type + ": " + group.names.join(", "));
    }
}

function translationRelationPresent(context, name, text) {
    if (translationTermInText(text, name)) return true;
    // Tên không phải chữ Hán trong truyện tiếng Trung thì không đối chiếu được với raw, nên giữ lại.
    if (context.chinese && !containsChinese(name)) return true;
    var owner = translationFindMemoryCanonical(context, name) || name;
    if (owner !== name && translationTermInText(text, owner)) return true;
    var aliases = translationReadStoredMemory(context, owner).aliases;
    for (var index = 0; Array.isArray(aliases) && index < aliases.length; index++) {
        if (translationTermInText(text, oneLine(aliases[index]))) return true;
    }
    return false;
}

function addStoredMemoryLine(context, source, rawValue, text) {
    var target = rawValue;
    var kind = "term";
    var note = "";
    var aliases = [];
    var aliasTargets = {};
    var addressForms = [];
    var details = [];
    var redirectedCanonical = "";

    try {
        var data = JSON.parse(rawValue);
        if (data && data.target) target = String(data.target);
        if (data && data.kind) kind = String(data.kind);
        if (data && data.note) note = String(data.note);
        if (data && Array.isArray(data.aliases)) aliases = data.aliases;
        if (data && data.aliasTargets && typeof data.aliasTargets === "object") aliasTargets = data.aliasTargets;
        if (data && Array.isArray(data.addressForms)) addressForms = data.addressForms;
        if (data && data.canonical) redirectedCanonical = String(data.canonical);
        if (data && data.gender && data.gender !== "unknown") details.push("giới tính: " + oneLine(data.gender));
        if (data && data.role) details.push("vai trò: " + oneLine(data.role));
        if (data && Array.isArray(data.relationships)) {
            translationAddRelationshipDetails(context, data.relationships, text, details);
        }
        if (data && data.autoNote) {
            var autoNoteLine = oneLine(data.autoNote);
            var noteLine = oneLine(note);
            if (autoNoteLine &&
                noteLine.indexOf(autoNoteLine) < 0 && autoNoteLine.indexOf(noteLine) < 0) {
                details.push(autoNoteLine);
            }
        }
    } catch (e) {}

    // Redirect rows and legacy standalone rows that are now aliases are retained only
    // for lookup; never expose them as independent characters to Gemini.
    if (redirectedCanonical) return;
    if (kind === "character") {
        var resolvedOwner = translationFindMemoryCanonical(context, source);
        if (resolvedOwner && resolvedOwner !== source) return;
    }

    if (kind === "character" && addressForms.length > 0) {
        var formList = [];
        for (var formIndex = 0; formIndex < addressForms.length && formIndex < 6; formIndex++) {
            var formValue = oneLine(addressForms[formIndex]);
            if (formValue) formList.push(formValue);
        }
        if (formList.length) details.push("cách gọi: " + formList.join(", "));
    }
    var matched = translationTermInText(text, source);
    var validAliases = [];
    // An alias is an alternate identity label only for characters. In particular,
    // a place/business alias must not make a long organization mapping match a short street name.
    if (kind === "character") {
        for (var aliasIndex = 0; aliasIndex < aliases.length; aliasIndex++) {
            var alias = oneLine(aliases[aliasIndex]);
            if (!alias || alias === source) continue;
            validAliases.push(alias);
            if (translationTermInText(text, alias)) matched = true;
        }
    }
    if (!matched) return;

    if (note) details.unshift(oneLine(note));
    var displaySource = source;
    if (validAliases.length > 0) displaySource += " (bí danh: " + validAliases.join(", ") + ")";
    addMemoryLine(context, displaySource, target, kind, details.join("; "));
    // A parenthetical alias is too weak for translation models: expose each exact
    // source form as its own mapping whenever that alias actually occurs in this chapter.
    // This prevents the model from freely romanizing nicknames such as 茜茜 as XiXi/Qianqian.
    for (var explicitAliasIndex = 0; explicitAliasIndex < validAliases.length; explicitAliasIndex++) {
        var explicitAlias = validAliases[explicitAliasIndex];
        if (!translationTermInText(text, explicitAlias)) continue;
        var aliasTarget = oneLine(aliasTargets[explicitAlias] || "");
        // Legacy data may contain a standalone row for this alias. Preserve its
        // target as the alias-specific translation while consolidating identity.
        if (!aliasTarget) {
            var legacyAlias = translationReadStoredMemory(context, explicitAlias);
            aliasTarget = oneLine(legacyAlias.target || "");
        }
        addMemoryLine(context, explicitAlias, aliasTarget || target, "character-alias", "bí danh của " + source + "; cùng một nhân vật, dùng cách dịch riêng của bí danh");
    }
}

function addBookDictionary(context, text, dictionary, kind) {
    if (!dictionary) return;
    for (var source in dictionary) {
        if (!dictionary.hasOwnProperty(source)) continue;
        source = String(source || "").trim();
        if (!source || text.indexOf(source) < 0) continue;
        addMemoryLine(context, source, String(dictionary[source] || ""), kind, "");
        context.debugDictionaryRows = (context.debugDictionaryRows || 0) + 1;
        if (context.entityLines.length + context.termLines.length >= MAX_MEMORY_MATCHES) return;
    }
}

function addMemoryLine(context, source, target, kind, note) {
    if (!source || !target || context.included[source]) return;
    if (containsChinese(target) && !translationWritesHan(context.to)) return;
    if (context.entityLines.length + context.termLines.length >= MAX_MEMORY_MATCHES) return;

    context.included[source] = true;
    var normalizedKind = String(kind || "term");
    var line = "- " + oneLine(source) + " => " + oneLine(target) + " [" + normalizedKind + "]";
    if (note) line += " — " + oneLine(note);
    if (normalizedKind === "character" || normalizedKind === "place" || normalizedKind === "organization" || normalizedKind === "name" || normalizedKind === "character-alias") {
        context.entityLines.push(line);
    } else {
        context.termLines.push(line);
    }
}

function parseTranslationResult(value, expectsMemory) {
    var raw = stripCodeFence(String(value || "")).trim();
    var data = parseTranslationJson(raw);
    var translation = readTranslationValue(data);

    if (translation) {
        return {
            translation: translation,
            memory: expectsMemory && Array.isArray(data.memory) ? data.memory : []
        };
    }

    var extracted = extractLooseTranslation(raw);
    if (extracted) return { translation: extracted, memory: [] };

    if (!expectsMemory && !looksLikeJsonResult(raw)) {
        return { translation: raw, memory: [] };
    }

    return { translation: "", memory: [] };
}

function parseTranslationJson(value) {
    try {
        return JSON.parse(value);
    } catch (e) {}

    var start = value.indexOf("{");
    var end = value.lastIndexOf("}");
    if (start < 0 || end <= start) return null;

    try {
        return JSON.parse(value.substring(start, end + 1));
    } catch (e2) {
        return null;
    }
}

function readTranslationValue(data) {
    if (!data || data.translation === null || data.translation === undefined) return "";
    if (typeof data.translation === "string") return data.translation;
    if (data.translation && typeof data.translation.text === "string") return data.translation.text;
    return "";
}

function extractLooseTranslation(value) {
    var memoryDelimited = value.match(/"translation"\s*:\s*"([\s\S]*)"\s*,\s*"memory"\s*:/);
    if (memoryDelimited) return decodeLooseJsonString(memoryDelimited[1]);

    var match = value.match(/"translation"\s*:\s*"((?:\\.|[^"\\])*)"/);
    return match ? decodeLooseJsonString(match[1]) : "";
}

function decodeLooseJsonString(value) {
    try {
        return String(JSON.parse('"' + value + '"'));
    } catch (e) {}

    try {
        var escapedControls = value
            .replace(/\r/g, "\\r")
            .replace(/\n/g, "\\n")
            .replace(/\t/g, "\\t");
        return String(JSON.parse('"' + escapedControls + '"'));
    } catch (e2) {}

    return String(value)
        .replace(/\\r\\n/g, "\n")
        .replace(/\\n/g, "\n")
        .replace(/\\r/g, "\n")
        .replace(/\\t/g, "\t")
        .replace(/\\"/g, '"')
        .replace(/\\\\/g, "\\")
        .trim();
}

// v68: trước đây mọi kết quả bắt đầu bằng "{" hoặc "[" đều bị coi là JSON hỏng (một chương mở đầu bằng "[Hệ thống]" sẽ bị bỏ
// dù bản dịch tốt). Giờ chỉ coi là JSON khi thật sự parse được hoặc có khóa "translation".
function looksLikeJsonResult(value) {
    var trimmed = String(value || "").trim();
    if (/"translation"\s*:/.test(trimmed)) return true;
    var first = trimmed.charAt(0);
    if (first !== "{" && first !== "[") return false;
    try { JSON.parse(trimmed); return true; } catch (e) { return false; }
}

function persistTranslationMemory(context, input, translated, items) {
    if (!context.bookId || !Array.isArray(items) || items.length === 0) return;

    var records = [];
    var touched = {};
    var recordIndexes = {};
    for (var i = 0; i < items.length && records.length < MAX_LEARNED_ITEMS; i++) {
        var item = items[i];
        if (context.convert) item = translationFilterConvertItem(item, input, translated, context.existing);
        if (!item) continue;

        var source = String(item.source || "").trim();
        var target = String(item.target || "").trim();
        if (!source || !target) continue;
        if (!target) continue;
        var canonical = translationFindMemoryCanonical(context, source);
        if (!canonical) canonical = source;
        dbgLog("AUTO-LEARN CANDIDATE kind=" + item.kind + " existing=" + !!context.existing[canonical] +
            " sourceChars=" + source.length + " targetChars=" + target.length);
        if (source.length > 80 || target.length > 160) continue;
        if (!context.convert && !translationIsMemoryTerm(source, target, input, context.chinese)) continue;
        if (containsChinese(target) && !translationWritesHan(context.to)) continue;

        var old = translationReadStoredMemory(context, canonical);
        var oldTarget = oneLine(old.target || "");
        var kind = normalizeMemoryKind((!old.kind || old.kind === "term") && item.kind === "character" ? "character" : (old.kind || item.kind));
        var gender = normalizeMemoryGender(old.gender || item.gender);
        var note = translationMergeMemoryText(
            translationMergeMemoryText(old.note, old.autoNote, 160),
            item.note || item.memo || item.description || "", 160
        );
        var merged = {};
        for (var oldKey in old) {
            if (old.hasOwnProperty(oldKey)) merged[oldKey] = old[oldKey];
        }
        // Existing canonical translations are stable: automatic learning may enrich, never silently rename.
        merged.target = oldTarget || target;
        if (oldTarget && oldTarget !== target) dbgLog("AUTO-LEARN KEEP EXISTING TARGET; proposed value omitted");
        merged.kind = kind;
        merged.autoNote = "";
        if (!merged.role && item.role) merged.role = String(item.role).trim().substring(0, 100);
        if (gender !== "unknown" && (!old.gender || old.gender === "unknown")) merged.gender = gender;
        else if (old.gender) merged.gender = old.gender;
        if (!Array.isArray(merged.aliases)) merged.aliases = [];
        if (!merged.aliasTargets || typeof merged.aliasTargets !== "object") merged.aliasTargets = {};
        if (!Array.isArray(merged.addressForms)) merged.addressForms = [];
        if (Array.isArray(item.aliases)) {
            for (var aliasIndex = 0; aliasIndex < item.aliases.length && merged.aliases.length < 20; aliasIndex++) {
                var aliasValue = oneLine(item.aliases[aliasIndex]);
                if (aliasValue && aliasValue !== canonical && merged.aliases.indexOf(aliasValue) < 0) merged.aliases.push(aliasValue);
            }
        }
        if (Array.isArray(item.addressForms)) {
            for (var addressIndex = 0; addressIndex < item.addressForms.length && merged.addressForms.length < 30; addressIndex++) {
                var addressValue = oneLine(item.addressForms[addressIndex]);
                if (addressValue && merged.addressForms.indexOf(addressValue) < 0) merged.addressForms.push(addressValue);
            }
        }
        if (source !== canonical && kind === "character") {
            if (merged.aliases.indexOf(source) < 0 && merged.aliases.length < 20) merged.aliases.push(source);
            // Alias translations are independent from the canonical character name.
            // Existing alias targets are stable and are not silently overwritten.
            if (!merged.aliasTargets[source]) {
                var legacyAliasTarget = translationReadStoredMemory(context, source);
                merged.aliasTargets[source] = oneLine(legacyAliasTarget.target || target);
            }
        }
        if (Array.isArray(item.aliases)) {
            for (var aliasTargetIndex = 0; aliasTargetIndex < item.aliases.length; aliasTargetIndex++) {
                var learnedAlias = oneLine(item.aliases[aliasTargetIndex]);
                if (!learnedAlias || learnedAlias === canonical) continue;
                if (merged.aliases.indexOf(learnedAlias) < 0 && merged.aliases.length < 20) merged.aliases.push(learnedAlias);
                if (item.aliasTargets && item.aliasTargets[learnedAlias] && !merged.aliasTargets[learnedAlias]) {
                    merged.aliasTargets[learnedAlias] = oneLine(item.aliasTargets[learnedAlias]);
                }
            }
        }
        if (!Array.isArray(merged.relationships)) merged.relationships = [];
        merged.relationships = translationMergeLearnedRelationships(
            merged.relationships, item.relationships, context
        );
        merged.note = translationCompactMemoryNote(note, merged.role, merged.relationships);
        if (!Array.isArray(merged.chapters)) merged.chapters = [];
        merged.updatedAt = Date.now();

        var serialized = JSON.stringify(merged);
        if (touched[canonical]) records[recordIndexes[canonical]].value = serialized;
        else {
            recordIndexes[canonical] = records.length;
            records.push({ key: canonical, value: serialized });
            touched[canonical] = true;
        }
        context.existing[canonical] = true;
        context.existingValues[canonical] = merged;
    }

    if (records.length === 0) {
        dbgLog("AUTO-LEARN PERSIST SKIP: không có record hợp lệ");
        return;
    }
    try {
        localDatabase.upsertAll(TRANSLATION_MEMORY_SCOPE, context.bookId, records);
        dbgLog("AUTO-LEARN PERSIST OK records=" + records.length + "; memory keys omitted");
    } catch (e) {
        dbgLog("AUTO-LEARN PERSIST ERROR " + String(e));
    }
}

function translationFindMemoryCanonical(context, source) {
    // Explicit redirects always win.
    if (context.existing[source]) {
        var direct = context.existingValues[source];
        if (direct && direct.canonical) return String(direct.canonical);
    }
    // Resolve known aliases before accepting a same-named legacy standalone row.
    // This repairs data where both 茜茜 and 安风 were stored as separate characters.
    var owner = "";
    for (var key in context.existingValues) {
        if (!context.existingValues.hasOwnProperty(key) || key === source) continue;
        var profile = context.existingValues[key];
        if (!profile || profile.canonical || profile.kind !== "character") continue;
        var aliases = profile.aliases;
        if (!Array.isArray(aliases) || aliases.indexOf(source) < 0) continue;
        if (owner && owner !== key) return ""; // ambiguous alias: do not merge by guess
        owner = key;
    }
    if (owner) return owner;
    return context.existing[source] ? source : "";
}

function translationReadStoredMemory(context, source) {
    var value = context.existingValues && context.existingValues[source];
    if (value && typeof value === "object") return value;
    var raw = context.rawValues && context.rawValues[source];
    if (!raw) return {};
    try {
        var parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") return parsed;
    } catch (e) {}
    return { target: String(raw), kind: "term", note: "" };
}

// v74: so khớp gần đúng hai cụm ghi chú (cùng ý, khác vài chữ như "một thành viên" / "thành viên").
// Coi là trùng khi từ của cụm ngắn hơn nằm gần hết trong cụm kia (từ 80%, cụm có ít nhất 3 từ).
function translationNoteTokens(text) {
    var parts = String(text || "").toLowerCase().split(/[\s,，。.!！?？:：;；、]+/);
    var seen = {};
    var tokens = [];
    for (var i = 0; i < parts.length; i++) {
        if (parts[i] && !seen[parts[i]]) {
            seen[parts[i]] = true;
            tokens.push(parts[i]);
        }
    }
    return tokens;
}

function translationNoteNearDuplicate(a, b) {
    var ta = translationNoteTokens(a);
    var tb = translationNoteTokens(b);
    var min = Math.min(ta.length, tb.length);
    if (min < 3) return false;
    var set = {};
    for (var i = 0; i < ta.length; i++) set[ta[i]] = true;
    var common = 0;
    for (var j = 0; j < tb.length; j++) if (set[tb[j]]) common++;
    return common / min >= 0.8;
}

function translationMergeMemoryText(oldValue, newValue, maxLength) {
    var result = [];
    var values = [String(oldValue || ""), String(newValue || "")];
    for (var i = 0; i < values.length; i++) {
        var parts = values[i].split(/[;；\n]+/);
        for (var j = 0; j < parts.length; j++) {
            var part = oneLine(parts[j]);
            if (!part) continue;
            var key = part.toLowerCase().replace(/[\s，,。.!！?？:：]+/g, "");
            var duplicate = false;
            for (var k = 0; k < result.length; k++) {
                var existingKey = result[k].toLowerCase().replace(/[\s，,。.!！?？:：]+/g, "");
                if (existingKey === key) {
                    duplicate = true;
                    break;
                }
                if (translationNoteNearDuplicate(result[k], part)) {
                    // Cùng ý: giữ một cụm, ưu tiên cụm đầy đủ hơn.
                    if (translationNoteTokens(part).length > translationNoteTokens(result[k]).length) result[k] = part;
                    duplicate = true;
                    break;
                }
            }
            if (!duplicate) result.push(part);
        }
    }
    return result.join("; ").substring(0, maxLength);
}

function translationCompactMemoryNote(note, role, relationships) {
    var parts = String(note || "").split(/[;；\n]+/);
    var blocked = [];
    var roleText = oneLine(role || "");
    if (roleText) blocked.push(roleText);
    if (Array.isArray(relationships)) {
        for (var i = 0; i < relationships.length; i++) {
            var relation = relationships[i];
            if (relation && relation.type) blocked.push(oneLine(relation.type));
        }
    }
    var kept = [];
    for (var j = 0; j < parts.length; j++) {
        var part = oneLine(parts[j]);
        if (!part) continue;
        var normalized = part.toLowerCase().replace(/[\s，,。.!！?？:：、]+/g, "");
        var redundant = false;
        for (var k = 0; k < blocked.length; k++) {
            var term = blocked[k].toLowerCase().replace(/[\s，,。.!！?？:：、]+/g, "");
            if (term && (normalized === term || normalized.indexOf(term) >= 0)) {
                redundant = true;
                break;
            }
        }
        if (!redundant && kept.indexOf(part) < 0) kept.push(part);
    }
    return kept.join("; ").substring(0, 120);
}

function extractTranslationMemory(endpoint, apiKeys, preferredApiKey, original, translated, from, to, memoryPrompt, stylePrompt, addressPrompt) {
    var sourceName = translationIsChineseSource(original, from) ? translationLanguageName("zh") : translationLanguageName(from);
    var targetName = translationLanguageName(to);
    var analysisTemp = translationResolveMemoryAnalysisTemperature();
    var instruction = "Xác định tối đa 20 tên riêng, địa danh, tổ chức, danh hiệu hoặc thuật ngữ thực sự ổn định trong nguyên văn (" + sourceName + "). " +
        "Dùng bản dịch để nhận diện tên tương ứng; thực thể dùng để nhận diện danh tính, thuật ngữ dùng để giữ cách dịch của khái niệm có nghĩa chuyên biệt. Không biến thành tố cấu tạo của tên riêng thành thuật ngữ chỉ vì nó lặp lại. Chỉ học những mục phù hợp với quy tắc dịch của truyện. " +
        "Khi nguồn là tiếng Trung và đích là tiếng Việt, tên thuần Trung Quốc dùng Hán Việt chuẩn; tên người, địa danh nước ngoài (phương Tây, Nhật, Hàn...) được viết hoặc phiên âm bằng chữ Hán thì dùng dạng Latin gốc hoặc phiên âm Latin quen thuộc (爱丽丝 → Alice, 艾琳 → Irene), không Hán Việt; không chắc dạng gốc thì khôi phục theo âm đọc. Với cặp ngôn ngữ khác, theo quy ước của ngôn ngữ đích. " +
        "Bỏ qua lời tác giả giao lưu với độc giả, tên tác phẩm khác hoặc bình luận ngoài lề không thuộc mạch truyện. " +
        "Chỉ trả về JSON dạng: " +
        '{"memory":[{"source":"tên chính đúng như nguyên văn","target":"tên/thuật ngữ tương ứng, không kèm cách xưng hô","kind":"character|place|organization|term","aliases":["bí danh/tên khác thực sự của cùng nhân vật"],"aliasTargets":{"bí danh":"bản dịch riêng của bí danh"},"gender":"male|female|unknown","role":"vai trò ngắn","relationships":[{"with":"tên nguyên văn của người kia","type":"quan hệ"}],"note":"ghi chú nhận diện ngắn, không ghi cách xưng hô"}]}. ' +
        "PHÂN BIỆT BẮT BUỘC: aliases chỉ chứa tên khác, biệt hiệu hoặc tên giả thực sự của cùng một nhân vật. Cách gọi theo quan hệ, vai vế hoặc chức danh không phải bí danh; nếu xác định được người được gọi, gắn thông tin vào đúng nhân vật thay vì tạo hồ sơ mới. Chỉ liên kết hai cách gọi khi có bằng chứng rõ; nếu chưa chắc, không gộp. " +
        "Với character, aliasTargets lưu bản dịch riêng của từng bí danh; target chỉ lưu tên chính. Không đưa đại từ, danh xưng hoặc cách xưng hô vào target, aliases hay note. Không biến cách gọi xuất hiện trong một câu thành tên chuẩn toàn truyện. " +
        "Với place, lưu cách dịch tên địa danh đã có căn cứ; không tự thêm hoặc bỏ thành tố địa lý theo một công thức chung. Chỉ tách một địa danh nằm trong tên tổ chức thành mục riêng khi nó cũng được nhắc đến độc lập trong nguyên văn; giữ tên tổ chức là một thực thể riêng. " +
        "Với character, điền gender khi có bằng chứng; role và relationships chỉ ghi khi nguyên văn chứng minh rõ, không suy đoán; mỗi người liên quan chỉ ghi MỘT quan hệ, gọn trong vài từ, không viết lại quan hệ đã có trong bộ nhớ bằng cách diễn đạt khác. Note chỉ là một cụm ngắn chứa thông tin quan trọng chưa có ở role/relationships/aliases; không lặp vai trò, quan hệ, không viết diễn giải dài; không có gì bổ sung thì để rỗng. Mỗi source phải là chuỗi con chính xác trong NGUYÊN VĂN. Không lấy từ thông thường; không chắc thì bỏ qua.";
    if (translationEditsConvert(from, to)) instruction += TRANSLATION_CONVERT_MEMORY_NOTE;
    if (memoryPrompt) instruction += "\n\nBỘ NHỚ HIỆN TẠI (chỉ dùng để nhận diện, không ép cách xưng hô):\n" + memoryPrompt;
    if (stylePrompt) instruction += "\n\nBỐI CẢNH / THỂ LOẠI TRUYỆN:\n" + stylePrompt;
    if (addressPrompt) instruction += "\n\nYÊU CẦU XƯNG HÔ ĐÃ CHỌN:\n" + addressPrompt;
    var request = {
        systemInstruction: { parts: [{ text: instruction }] },
        contents: [{ role: "user", parts: [{ text: "NGUYÊN VĂN:\n" + original + "\n\nBẢN DỊCH:\n" + translated }] }],
        generationConfig: {
            temperature: analysisTemp,
            maxOutputTokens: 4096,
            responseMimeType: "application/json"
        }
    };
    applyGeminiSafetySettings(request);
    applyAnalysisGeminiThinking(request, endpoint);
    var requestBody = JSON.stringify(request);
    dbgLog("AUTO-LEARN REQUEST modelEndpoint=" + endpoint + " temp=" + analysisTemp +
        " thinking=" + (request.generationConfig.thinkingConfig ? JSON.stringify(request.generationConfig.thinkingConfig) : "default") +
        " systemChars=" + instruction.length +
        " userChars=" + ("NGUYÊN VĂN:\n" + original + "\n\nBẢN DỊCH:\n" + translated).length +
        " bodyChars=" + requestBody.length);
    dbgLog("AUTO-LEARN PROMPT=MEMORY_ANALYSIS_PROMPT systemChars=" + instruction.length +
        " sourceChars=" + String(original || "").length + " translationChars=" + String(translated || "").length +
        "; source and translation payloads omitted");

    var keys = [];
    if (preferredApiKey) keys.push(String(preferredApiKey));
    for (var keyIndex = 0; apiKeys && keyIndex < apiKeys.length; keyIndex++) {
        var candidate = String(apiKeys[keyIndex] || "");
        if (candidate && keys.indexOf(candidate) < 0) keys.push(candidate);
    }
    for (var i = 0; i < keys.length; i++) {
        try {
            dbgLog("AUTO-LEARN API ATTEMPT " + maskApiKey(keys[i], i));
            var response = fetchGemini(endpoint, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "x-goog-api-key": keys[i]
                },
                body: requestBody,
                timeout: 60000
            });
            if (!response.ok && request.generationConfig.thinkingConfig && analysisIsUnsupportedThinkingError(response)) {
                delete request.generationConfig.thinkingConfig;
                requestBody = JSON.stringify(request);
                dbgLog("AUTO-LEARN THINKING UNSUPPORTED -> fallback default");
                response = fetchGemini(endpoint, {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                        "x-goog-api-key": keys[i]
                    },
                    body: requestBody,
                    timeout: 60000
                });
            }
            if (!response.ok) {
                var apiError = readApiError(response);
                dbgLog("AUTO-LEARN API FAIL status=" + response.status + " key=" + maskApiKey(keys[i], i) + " error=" + apiError);
                var learnStatus = translationReportKeyError(keys[i], response.status, apiError);
                if (learnStatus === 401 || learnStatus === 402 || learnStatus === 403 || learnStatus === 429) continue;
                break;
            }
            translationReportApiKeyStatus(keys[i], "ok");
            var rawResponse = extractText(JSON.parse(response.text()));
            dbgLog("AUTO-LEARN RESPONSE payload omitted; chars=" + String(rawResponse || "").length);
            var parsedObj = parseTranslationJson(stripCodeFence(rawResponse));
            var learnedList = null;
            if (Array.isArray(parsedObj)) {
                learnedList = parsedObj;
            } else if (parsedObj && Array.isArray(parsedObj.memory)) {
                learnedList = parsedObj.memory;
            } else if (parsedObj && Array.isArray(parsedObj.entities)) {
                learnedList = parsedObj.entities;
            }
            if (learnedList) {
                dbgLog("AUTO-LEARN PARSE SUCCESS items=" + learnedList.length);
                return learnedList;
            }
            dbgLog("AUTO-LEARN PARSE FAILED: JSON không có mảng memory hoặc entities hợp lệ");
        } catch (e) {
            dbgLog("AUTO-LEARN EXCEPTION " + String(e));
        }
    }
    dbgLog("AUTO-LEARN FAILED: không có key trả về JSON memory hợp lệ");
    return [];
}

function translationMergeLearnedRelationships(oldRelationships, newRelationships, context) {
    // v74: trước đây khóa gộp là "với|loại" nên mỗi lần học, model diễn đạt khác đi ("bạn", "chủ nhà và búp bê", "bạn và chủ nhà"...)
    // lại thêm một dòng mới cho cùng một người (có nhân vật phình tới 20 dòng cho 7 người).
    // Nay mỗi người liên quan chỉ giữ MỘT quan hệ: giữ cách ghi đã có (ổn định, giống quy ước giữ target cũ),
    // chỉ bổ sung cách xưng hô còn trống. Tên bí danh được đưa về tên chính để không tách thành hai dòng.
    var result = [];
    var input = [];
    if (Array.isArray(oldRelationships)) input = input.concat(oldRelationships);
    if (Array.isArray(newRelationships)) input = input.concat(newRelationships);
    for (var i = 0; i < input.length; i++) {
        var rel = input[i];
        if (!rel || typeof rel !== "object") continue;
        var withName = String(rel.with || "").trim();
        var type = String(rel.type || "").trim();
        if (!withName || !type || withName.length > 80 || type.length > 80) continue;
        var withKey = withName;
        try {
            var owner = context ? translationFindMemoryCanonical(context, withName) : "";
            if (owner) withKey = String(owner);
        } catch (eOwner) {}
        var clean = {
            with: withKey,
            type: type,
            addressTo: String(rel.addressTo || "").trim().substring(0, 40),
            addressFrom: String(rel.addressFrom || "").trim().substring(0, 40)
        };
        var found = false;
        for (var j = 0; j < result.length; j++) {
            if (result[j].with !== withKey) continue;
            if (!result[j].addressTo && clean.addressTo) result[j].addressTo = clean.addressTo;
            if (!result[j].addressFrom && clean.addressFrom) result[j].addressFrom = clean.addressFrom;
            found = true;
            break;
        }
        if (!found && result.length < 30) result.push(clean);
    }
    return result;
}

function normalizeMemoryKind(value) {
    var kind = String(value || "term").toLowerCase();
    if (kind === "character" || kind === "place" || kind === "organization" || kind === "term") {
        return kind;
    }
    return "term";
}

function normalizeMemoryGender(value) {
    var gender = String(value || "unknown").toLowerCase().trim();
    if (gender === "male" || gender === "nam") return "male";
    if (gender === "female" || gender === "nu" || gender === "nữ") return "female";
    return "unknown";
}

function shouldRepairChinese(translated, original, from, to) {
    if (!readBoolean("retry_untranslated_chinese", true)) return false;
    if (translationWritesHan(to) || !translationIsChineseSource(original, from)) return false;
    var count = countChinese(translated);
    if (count === 0) return false;
    return true;
}

function repairRemainingChinese(endpoint, apiKeys, preferredApiKey, draft, to, baseInstruction, maxOutputTokens) {
    var previous = String(draft || "");
    var matches = previous.match(/[\u3400-\u9fff\uf900-\ufaff]+/g) || [];
    var seen = {};
    var items = [];

    for (var index = 0; index < matches.length; index++) {
        var fragment = String(matches[index] || "");
        if (!fragment || seen[fragment]) continue;
        seen[fragment] = true;
        items.push({
            id: String(items.length),
            fragment: fragment,
            context: chineseFragmentContext(previous, fragment)
        });
        if (items.length >= MAX_CHINESE_REPAIR_FRAGMENTS) break;
    }
    if (items.length === 0) return previous;
    dbgLog("CHINESE REPAIR detectedFragments=" + items.length + "; fragment text omitted");

    var replacements = translateChineseFragmentsOnce(
        endpoint, apiKeys, preferredApiKey, items, to, baseInstruction, maxOutputTokens
    );
    if (!replacements) {
        dbgLog("CHINESE REPAIR FAILED: không nhận được replacements hợp lệ");
        return previous;
    }
    dbgLog("CHINESE REPAIR replacementsReceived=" + Object.keys(replacements).length + "; replacement text omitted");

    items.sort(function (a, b) { return b.fragment.length - a.fragment.length; });
    var repaired = previous;
    for (var itemIndex = 0; itemIndex < items.length; itemIndex++) {
        var item = items[itemIndex];
        var replacement = replacements[item.id];
        if (!replacement || countChinese(replacement) > 0) continue;
        repaired = replaceChineseFragment(repaired, item.fragment, replacement);
    }
    dbgLog("CHINESE REPAIR RESULT changed=" + (repaired !== previous) + " chars=" + repaired.length);
    dbgLog("CHINESE REPAIR OUTPUT chars=" + repaired.length + " han=" + countChinese(repaired));
    return repaired;
}

function replaceChineseFragment(text, fragment, replacement) {
    var parts = text.split(fragment);
    var result = parts[0];
    for (var i = 1; i < parts.length; i++) {
        var before = result.charAt(result.length - 1);
        var after = parts[i].charAt(0);
        var value = replacement;
        if (/[0-9A-Za-z\u00c0-\u024f\u1e00-\u1eff]/.test(before)) value = " " + value;
        if (/[0-9A-Za-z\u00c0-\u024f\u1e00-\u1eff]/.test(after)) value += " ";
        result += value + parts[i];
    }
    return result;
}

function chineseFragmentContext(text, fragment) {
    var value = String(text || "");
    var position = value.indexOf(fragment);
    if (position < 0) return fragment;
    var start = Math.max(0, position - CHINESE_FRAGMENT_CONTEXT_LENGTH);
    var end = Math.min(value.length, position + fragment.length + CHINESE_FRAGMENT_CONTEXT_LENGTH);
    return value.substring(start, end);
}

function translateChineseFragmentsOnce(endpoint, apiKeys, preferredApiKey, items, to, baseInstruction, maxOutputTokens) {
    var taskInstruction = "\n\nCHẾ ĐỘ TÁC VỤ PHỤ — SỬA CỤM CHỮ HÁN CÒN SÓT: " +
        "Các quy tắc dịch, phong cách, tên riêng, thuật ngữ, bộ nhớ và xưng hô trong chỉ dẫn nền vẫn có hiệu lực. " +
        "Chỉ dịch trường fragment trong từng item sang " + translationLanguageName(to) + "; dùng context để hiểu đúng chủ thể và vị trí. " +
        "Không viết lại phần context, không đổi các từ tiếng Việt đã có, không tự thay tên đã được bộ nhớ quy định. " +
        "Chỉ trả về JSON hợp lệ theo cấu trúc {\"items\":[{\"id\":\"0\",\"translation\":\"...\"}]}; mỗi id đúng một lần.";
    var instruction = String(baseInstruction || "") + taskInstruction;
    var request = {
        systemInstruction: { parts: [{ text: instruction }] },
        contents: [{ role: "user", parts: [{ text: JSON.stringify({ items: items }) }] }],
        generationConfig: {
            temperature: 0,
            maxOutputTokens: Math.min(maxOutputTokens || 4096, 4096),
            responseMimeType: "application/json"
        }
    };
    applyGeminiSafetySettings(request);
    var keys = [];
    if (preferredApiKey) keys.push(String(preferredApiKey));
    for (var keyIndex = 0; apiKeys && keyIndex < apiKeys.length; keyIndex++) {
        var candidate = String(apiKeys[keyIndex] || "");
        if (candidate && keys.indexOf(candidate) < 0) keys.push(candidate);
    }
    for (var i = 0; i < keys.length; i++) {
        try {
            // The reader waits for this one.
            var response = fetchGeminiHelper(endpoint, keys[i], request, 20000);
            if (!response.ok) {
                var apiError = readApiError(response);
                var repairStatus = translationReportKeyError(keys[i], response.status, apiError);
                if (repairStatus === 401 || repairStatus === 402 || repairStatus === 403 || repairStatus === 429) continue;
                return null;
            }
            translationReportApiKeyStatus(keys[i], "ok");
            var data = JSON.parse(response.text());
            var output = stripCodeFence(extractText(data)).trim();
            if (!output) continue;
            var parsed = JSON.parse(output);
            if (!parsed || !Array.isArray(parsed.items)) continue;
            var replacements = {};
            for (var index = 0; index < parsed.items.length; index++) {
                var translatedItem = parsed.items[index];
                if (!translatedItem || translatedItem.id === undefined) continue;
                var id = String(translatedItem.id);
                var translation = String(translatedItem.translation || "").trim();
                if (translation) replacements[id] = translation;
            }
            return replacements;
        } catch (e) {}
    }
    return null;
}

function containsChinese(value) {
    return /[\u3400-\u9fff\uf900-\ufaff]/.test(String(value || ""));
}

function countChinese(value) {
    var matches = String(value || "").match(/[\u3400-\u9fff\uf900-\ufaff]/g);
    return matches ? matches.length : 0;
}

function oneLine(value) {
    return String(value || "").replace(/[\r\n\t]+/g, " ").trim();
}

function readConfig(key, fallback) {
    var value = localConfig.getItem(translationConfigKey(key));
    return value === null || value === undefined || value === "" ? fallback : String(value);
}

function readBookBypassPromptText() {
    try {
        var info = localBook.getInfo();
        if (info && info.id) {
            var bookId = String(info.id);
            var key = translationConfigKey(translationBypassPromptConfigKey(bookId));
            var selectedId = "";
            try {
                var raw = localConfig.getItem(key);
                selectedId = raw === null || raw === undefined ? "" : String(raw).trim();
            } catch (e) {}

            if (selectedId === "none") return "";
            if (!selectedId || selectedId === "default") return readDefaultBypassPrompt();
            return readBookBypassPrompt(bookId);
        }
    } catch (e) {}
    return readDefaultBypassPrompt();
}

function readBoolean(key, fallback) {
    return readConfig(key, fallback ? "true" : "false") === "true";
}

function readApiKeys() {
    var raw = String(translationReadApiKeyValue() || "").trim();
    if (!raw) return [];

    var values;
    try {
        values = JSON.parse(raw);
    } catch (e) {
        values = raw.split("\n");
    }
    if (!Array.isArray(values)) values = [String(values)];

    var keys = [];
    for (var i = 0; i < values.length; i++) {
        var key = String(values[i] || "").trim();
        if (key && keys.indexOf(key) === -1) keys.push(key);
    }
    return keys;
}

var SERVER_ERROR_RETRIES = 2;

function fetchGemini(endpoint, options) {
    return translationFetch(endpoint, options, SERVER_ERROR_RETRIES);
}

// Collecting names and filling in leftover fragments are small lookups: the lite model does them
// in a second or two, where the chapter's own model took up to a minute. That model steps in
// only when the key can't use the lite one.
var GEMINI_HELPER_ENDPOINT = GEMINI_API_BASE + "gemini-3.5-flash-lite:generateContent";

function fetchGeminiHelper(endpoint, apiKey, request, timeout) {
    var response = sendGeminiHelper(GEMINI_HELPER_ENDPOINT, apiKey, request, timeout);
    var refused = response.status === 403 || response.status === 404 || response.status === 429;
    if (!refused || endpoint === GEMINI_HELPER_ENDPOINT) return response;
    return sendGeminiHelper(endpoint, apiKey, request, timeout);
}

// Little to think about, and the chapter's own level ("high") made these take as long as it.
function sendGeminiHelper(endpoint, apiKey, request, timeout) {
    delete request.generationConfig.thinkingConfig;
    applyGeminiThinking(request, endpoint, "minimal");
    return fetchGemini(endpoint, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": apiKey
        },
        body: JSON.stringify(request),
        timeout: timeout
    });
}

function maskApiKey(apiKey, keyIndex) {
    var key = String(apiKey || "").trim();
    var idx = (typeof keyIndex === "number" && keyIndex >= 0) ? ("Key #" + (keyIndex + 1)) : "Key";
    if (!key) return idx;
    // Hiện 4 ký tự cuối để nhận diện key trong log (số thứ tự #N chỉ là vị trí trong danh sách đang dùng, có thể lệch khi key được ưu tiên đưa lên đầu).
    // Chỉ lộ 4 ký tự cuối; không đủ để dùng lại key.
    var tail = key.length > 8 ? key.slice(-4) : "";
    return tail ? idx + " (…" + tail + ")" : idx;
}

function extractApiProjectInfo(errorData, rawText) {
    var info = [];
    try {
        if (errorData && errorData.error && Array.isArray(errorData.error.details)) {
            for (var i = 0; i < errorData.error.details.length; i++) {
                var d = errorData.error.details[i];
                if (!d) continue;
                if (d.metadata) {
                    if (d.metadata.consumer) info.push("project=" + d.metadata.consumer);
                    if (d.metadata.quota_limit_value) info.push("limit=" + d.metadata.quota_limit_value);
                }
                if (d.reason) info.push("reason=" + d.reason);
            }
        }
    } catch (e) {}
    if (info.length === 0 && rawText) {
        var m = String(rawText).match(/projects\/[0-9a-zA-Z_-]+/);
        if (m) info.push(m[0]);
    }
    return info.join(", ");
}

function readApiError(response) {
    var errorText = "";
    try {
        errorText = response.text();
    } catch (eRead) {}
    var errorData;
    try {
        errorData = JSON.parse(errorText);
    } catch (e) {
        errorData = null;
    }
    var statusLabel = "Gemini HTTP " + response.status;
    if (response.status === 503) statusLabel += " (Service Unavailable - quá tải)";
    else if (response.status === 500) statusLabel += " (Internal Error)";
    else if (response.status === 429) statusLabel += " (Hết quota / Rate limit)";
    else if (response.status === 403) statusLabel += " (Bị từ chối / Project bị khóa)";
    else if (response.status === 401) statusLabel += " (API key không hợp lệ)";
    else if (response.status === 402) statusLabel += " (Hết tín dụng trả trước)";

    var message = errorData && errorData.error && errorData.error.message ? oneLine(errorData.error.message) : "";
    if (response.status === 504 && !message) return translationHttpError("Gemini", 504, "");
    var extra = extractApiProjectInfo(errorData, errorText);
    var result = statusLabel;
    if (extra) result += " [" + extra + "]";
    if (message) result += ": " + message;
    return result;
}

function readNumber(key, fallback, min, max) {
    var value = parseFloat(readConfig(key, String(fallback)));
    if (isNaN(value)) value = fallback;
    if (value < min) value = min;
    if (value > max) value = max;
    return value;
}

var THINKING_LEVELS = { minimal: true, low: true, medium: true, high: true };

function applyGeminiThinking(request, endpoint, fixedLevel) {
    var level = fixedLevel || readConfig("thinking_level", "low");
    if (!THINKING_LEVELS[level]) return request;
    if (/\/models\/gemma-/.test(String(endpoint || ""))) {
        level = level === "high" ? "high" : "minimal";
    } else if (translationRejectsMinimalThinking(endpoint)) {
        if (level === "minimal") level = "low";
    } else if (!/\/models\/gemini-([3-9]|helium)/.test(String(endpoint || ""))) {
        return request;
    }
    request.generationConfig = request.generationConfig || {};
    request.generationConfig.thinkingConfig = { thinkingLevel: level };
    return request;
}

function normalizeModel(model) {
    var selected = String(model || "").trim();
    var models = {
        "gemini-3.5-flash-lite": true,
        "gemini-3.6-flash": true,
        "gemini-3.8-flash": true,
        "gemini-helium": true,
        "gemini-4-hydrogen": true,
        "gemini-4-neon": true,
        "gemini-4-carbon": true,
        "gemini-3-flash-preview": true,
        "gemini-3.1-pro-preview": true,
        "gemini-3.1-flash-lite": true,
        "gemini-2.5-flash-lite": true,
        "gemma-4-31b-it": true,
        "gemma-4-26b-a4b-it": true
    };
    var retired = {
        // v16: Argon đã bị gỡ (theo bản gốc v21); cài đặt cũ tự chuyển sang Carbon.
        "gemini-4-argon": "gemini-4-carbon",
        "gemini-3.7-flash": "gemini-3.8-flash",
        "gemini-3.5-flash": "gemini-3.6-flash",
        "gemini-2.5-pro": "gemini-3.8-flash",
        "gemini-2.5-flash": "gemini-3.5-flash-lite"
    };
    if (retired[selected]) return retired[selected];
    return models[selected] ? selected : "gemini-3.5-flash-lite";
}

function buildInstruction(text, from, to, source, style, customInstruction, memoryPrompt, addressPrompt, tonePrompt) {
    var chineseSource = translationIsChineseSource(text, from);
    var sourceLanguage = translationLanguageName(from);
    var targetLanguage = translationLanguageName(to);
    var styleId = translationResolveStyle(style, chineseSource);
    var stylePrompt = to === "vi" || styleId === "tu-nhien" ? loadTranslationStylePrompt(styleId) : "";
    if (stylePrompt) {
        stylePrompt = stylePrompt.split("{target_language}").join(targetLanguage);
        // The editing style works on a Vietnamese convert of a Chinese novel: the note's
        // "not Chinese, drop Hán Việt" would undo it.
        var note = styleId === "bien-tap" ? "" : translationNonChineseNote(chineseSource);
        if (note) stylePrompt += "\n" + note;
    }
    var sourcePrompt = "";
    if (source === "chapterContent") {
        sourcePrompt = "Viết văn xuôi trôi chảy, phù hợp với một chương truyện.";
    } else if (source === "tableOfContent") {
        sourcePrompt = "Giữ nguyên số thứ tự chương và dịch tiêu đề ngắn gọn.";
    } else if (source === "detail") {
        sourcePrompt = "Giữ nguyên các nhãn thông tin và mọi cấu trúc HTML.";
    } else if (source === "discovery") {
        sourcePrompt = "Dịch tiêu đề, thẻ và mô tả ngắn một cách súc tích.";
    }
    var template = readConfig("system_prompt", translationDefaultSystemPrompt());
    dbgLog("PROMPT TEMPLATE chars=" + template.length + " hasMemoryPlaceholder=" + (template.indexOf("{memory_prompt}") >= 0) +
        " hasAddressPlaceholder=" + (template.indexOf("{address_prompt}") >= 0) +
        " hasTonePlaceholder=" + (template.indexOf("{tone_prompt}") >= 0));
    var values = {
        source_language: sourceLanguage,
        target_language: targetLanguage,
        style_prompt: stylePrompt ? "\n\nBỐI CẢNH / QUY ƯỚC THỂ LOẠI:\n" + stylePrompt + "\n" : "",
        // v67: mỗi sắc thái đã có tiêu đề riêng, bỏ nhãn bọc ngoài để khỏi lặp tiêu đề.
        tone_prompt: tonePrompt ? "\n\n" + tonePrompt + "\n" : "",
        source_prompt: sourcePrompt ? "\n\nYÊU CẦU THEO LOẠI NỘI DUNG:\n" + sourcePrompt + "\n" : "",
        custom_instruction: customInstruction ? "\n\nYÊU CẦU RIÊNG CỦA TRUYỆN:\n" + customInstruction + "\n" : "",
        address_prompt: addressPrompt ? "\n\nYÊU CẦU XƯNG HÔ ĐÃ CHỌN:\n" + addressPrompt + "\n" : "",
        memory_prompt: memoryPrompt ? "\n\nBỘ NHỚ DỊCH:\n" + memoryPrompt + "\n" : ""
    };
    for (var key in values) {
        if (values.hasOwnProperty(key)) {
            template = template.split("{" + key + "}").join(values[key]);
        }
    }
    // v72: đoạn cuối prompt có trọng số gần nhất nên câu "dùng Hán Việt chuẩn khi phù hợp" từng lấn át quy ước địa danh/danh xưng ở trên;
    // đã thu hẹp để Hán Việt chỉ áp cho tên riêng chưa có quy ước.
    // v73: câu cuối này từng không có ngoại lệ nên ép tên nước ngoài (Alice, Irene) về Hán Việt; nay Hán Việt chỉ áp cho tên thuần Trung Quốc.
    if (translationSourceDiffers(text, from, to)) {
        template += "\n\nBẮT BUỘC VỀ NGÔN NGỮ: mọi câu trong bản dịch phải viết bằng " + targetLanguage +
            ", kể cả tiêu đề, lời tác giả, lời nhắn, quảng cáo, ghi chú và thông báo hệ thống. ";
        if (chineseSource && !translationWritesHan(to)) {
            template += "Không để sót bất kỳ chữ Hán nào; tên riêng và thuật ngữ xử lý theo ngữ cảnh, bộ nhớ và YÊU CẦU RIÊNG " +
                (to === "vi" ? "(dùng Hán Việt chuẩn chỉ cho tên thuần Trung Quốc chưa có quy ước; tên người, địa danh nước ngoài (phương Tây, Nhật, Hàn...) viết dạng Latin, không Hán Việt; còn lại theo quy ước đã chọn, nhất quán ở mọi nơi). " : "(phiên âm theo quy ước phổ biến của " + targetLanguage + "). ");
        } else {
            template += "Không để sót câu hoặc cụm từ nào bằng ngôn ngữ gốc. ";
        }
        template += "Không chèn nguyên văn hoặc chú thích trong ngoặc.";
    }
    return String(template).replace(/\n{3,}/g, "\n\n").trim();
}

function loadTranslationStylePrompt(style) {
    // Prompt thể loại đã bỏ các dòng chỉ thị "@..." và đã thay các dòng {block:ID} bằng nội dung khối.
    return translationLoadGenre(style).text;
}

function extractText(data) {
    if (!data || !data.candidates || data.candidates.length === 0) return "";
    var content = data.candidates[0].content;
    if (!content || !content.parts) return "";

    var result = "";
    for (var i = 0; i < content.parts.length; i++) {
        var part = content.parts[i];
        // v16: không lấy phần suy nghĩ làm bản dịch, kể cả khi không có phần nào khác.
        if (part && part.text && !part.thought) result += String(part.text);
    }
    return result;
}

function blockedReason(data) {
    if (data && data.promptFeedback && data.promptFeedback.blockReason) {
        return String(data.promptFeedback.blockReason);
    }
    if (data && data.candidates && data.candidates.length > 0 && data.candidates[0].finishReason) {
        return String(data.candidates[0].finishReason);
    }
    return "";
}

function stripCodeFence(text) {
    var value = String(text).trim();
    var match = value.match(/^```[^\n]*\n([\s\S]*?)\n```$/);
    return match ? match[1] : value;
}

function dbgLog(msg) {
    try {
        if (readConfig("enable_debug_log", "false") !== "true") return;
        var line = new Date().toISOString() + " [" + (translationDebugRunId || "NO-RUN") + "] " + String(msg || "");
        debugLogAppend(line);
    } catch (e) {
        // Logging must never interrupt translation.
    }
}