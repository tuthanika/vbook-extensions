load('baidu.js');
load('prompts.js');
load('safety.js');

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

    var apiKeys = readApiKeys();
    if (apiKeys.length === 0) {
        return Response.error("Vui lòng thêm Gemini API key trong cài đặt extension");
    }

    if (!shouldUseGemini(source)) {
        var fallback = translateWithFallback(text, from, to, source);
        if (fallback.text) return Response.success(fallback.text);
    }

    if (from === "auto") from = translationDetectLanguage(text) || "auto";

    var chineseSource = translationIsChineseSource(text, from);
    var resolvedStyle = translationResolveStyle(style, chineseSource);
    var temperature = resolveTranslationTemperature(resolvedStyle);
    var maxOutputTokens = Math.round(readNumber("max_output_tokens", 16384, 256, 65536));
    var customInstruction = buildBookCustomInstruction();
    var bypassPrompt = readBookBypassPromptText();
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
        memoryContext.prompt
    );

    var result = callGemini(endpoint, apiKeys, systemInstruction, text, temperature, maxOutputTokens, bypassPrompt);
    if (result.error) return Response.error(result.error);
    var apiKey = apiKeys[result.keyIndex];
    var finalText = result.text;

    if (shouldRepairChinese(finalText, text, from, to)) {
        finalText = repairRemainingChinese(endpoint, apiKey, finalText, to, memoryContext.prompt, maxOutputTokens);
    }

    if (translationIsUntranslated(finalText, text, from, to)) {
        var retryInstruction = buildInstruction(text, from, to, source, resolvedStyle, customInstruction, "") +
            "\n\nBẮT BUỘC: dịch toàn bộ văn bản sang " + translationLanguageName(to) +
            ". Không được chép lại nguyên văn và không giữ lại câu nào bằng ngôn ngữ gốc.";
        var retry = callGemini(endpoint, [apiKey], retryInstruction, text, temperature, maxOutputTokens, bypassPrompt);
        if (retry.error) return Response.error(retry.error);
        finalText = retry.text;
        if (shouldRepairChinese(finalText, text, from, to)) {
            finalText = repairRemainingChinese(endpoint, apiKey, finalText, to, "", maxOutputTokens);
        }
        if (translationIsUntranslated(finalText, text, from, to)) {
            return Response.error("Gemini trả về bản dịch vẫn giống nguyên văn. Hãy thử lại hoặc đổi model.");
        }
        learnMemory = false;
    }

    if (learnMemory) {
        var memoryModel = translationResolveMemoryAnalysisModel(model);
        var memoryEndpoint = GEMINI_API_BASE + encodeURIComponent(memoryModel) + ":generateContent";
        var learnedItems = extractTranslationMemory(memoryEndpoint, apiKey, text, finalText, from, to, memoryContext.prompt);
        persistTranslationMemory(memoryContext, text, learnedItems);
    }

    return Response.success(finalText);
}

// Mặc định mọi truyện dùng temp gốc (0.2). Chỉ khi truyện bật "Tự động temp theo thể loại" mới lấy temp của thể loại đang chọn;
// nếu thể loại đó chưa có temp đặt sẵn thì rơi về temp gốc.
function resolveTranslationTemperature(styleId) {
    // FIX: áp dụng số vừa nhập ở ô "Mức temp" ngay khi dịch, không phải chờ mở lại trang cài đặt.
    translationSyncSelectedGenreTemp();
    var baseTemp = readNumber("temperature", 0.2, 0, 2);
    try {
        var info = localBook.getInfo();
        if (info && info.id) {
            var autoKey = translationBookAutoTempConfigKey(String(info.id));
            if (readBoolean(autoKey, false)) {
                var customMapRaw = readConfig(GENRE_TEMP_MAP_KEY, "");
                var customTemp = translationCustomGenreTemperature(styleId, customMapRaw);
                if (customTemp !== null && customTemp !== undefined) return customTemp;
                var defaultGenreTemp = translationDefaultGenreTemperature(styleId);
                if (defaultGenreTemp !== null && defaultGenreTemp !== undefined) return defaultGenreTemp;
            }
        }
    } catch (e) {}
    return baseTemp;
}

// Nối preset xưng hô (nếu truyện chọn) vào trước hoặc sau custom prompt riêng của truyện.
function buildBookCustomInstruction() {
    var bookCustom = "";
    var addressPrompt = "";
    try {
        var info = localBook.getInfo();
        if (info && info.id) {
            var bookId = String(info.id);
            bookCustom = readConfig(translationBookPromptConfigKey(bookId), "").trim();
            addressPrompt = readBookAddressPrompt(bookId).trim();
        }
    } catch (e) {}

    if (!addressPrompt) return bookCustom;
    if (!bookCustom) return addressPrompt;
    return bookCustom + "\n" + addressPrompt;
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

    var lastError = "";
    for (var keyIndex = 0; keyIndex < apiKeys.length; keyIndex++) {
        var response = fetchGemini(endpoint, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "x-goog-api-key": apiKeys[keyIndex]
            },
            body: requestBody,
            timeout: 120000
        });

        if (!response.ok) {
            var keyTag = maskApiKey(apiKeys[keyIndex], keyIndex);
            lastError = "[" + keyTag + "] " + readApiError(response);
            dbgLog("keyFail=" + lastError);
            if (response.status === 401 || response.status === 403 || response.status === 429 || response.status === 500 || response.status === 503) continue;
            return { text: "", keyIndex: keyIndex, error: lastError };
        }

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
        dbgLog("finish=" + blockedReason(data) +
               " outLen=" + (translated ? translated.length : 0) +
               " han=" + countChinese(translated) +
               " bypass=" + (bypassPrompt ? bypassPrompt.length : 0));
        if (!translated) {
            var reason = blockedReason(data);
            return {
                text: "",
                keyIndex: keyIndex,
                error: reason ? "Gemini không thể dịch: " + reason : "Gemini không trả về bản dịch"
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
        if (qtText && !containsChinese(qtText)) {
            return { text: qtText, error: "" };
        }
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
        included: {},
        lines: []
    };

    if (!readBoolean("use_translation_memory", true)) return context;

    if (source !== "chapterContent" || !translationSourceDiffers(text, from, to)) return context;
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
    translationRememberLanguages(context.bookId, from, to);

    try {
        var totalRows = localDatabase.count(TRANSLATION_MEMORY_SCOPE, context.bookId);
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

        for (var i = 0; rows && i < rows.length; i++) {
            var rowKey = String(rows[i].key || "").trim();
            if (!rowKey) continue;
            context.existing[rowKey] = true;
            addStoredMemoryLine(context, rowKey, String(rows[i].value || ""), text);
        }

    } catch (databaseError) {}

    if (context.chinese && to === "vi") {
        try {
            addBookDictionary(context, text, localBook.getNames(), "name");
            addBookDictionary(context, text, localBook.getQtNames(), "name");
            addBookDictionary(context, text, localBook.getQtVietPhrases(), "term");
        } catch (dictionaryError) {}
    }

    if (context.lines.length > 0) {
        context.prompt = "Dùng chính xác bộ nhớ dịch riêng của truyện dưới đây; không đổi tên hoặc diễn giải lại các mục đã có:\n" +
            context.lines.join("\n");
    }

    return context;
}

function addStoredMemoryLine(context, source, rawValue, text) {
    var target = rawValue;
    var kind = "term";
    var note = "";
    var aliases = [];
    var details = [];

    try {
        var data = JSON.parse(rawValue);
        if (data && data.target) target = String(data.target);
        if (data && data.kind) kind = String(data.kind);
        if (data && data.note) note = String(data.note);
        if (data && Array.isArray(data.aliases)) aliases = data.aliases;
        if (data && data.gender && data.gender !== "unknown") details.push("giới tính: " + oneLine(data.gender));
        if (data && data.role) details.push("vai trò: " + oneLine(data.role));
        if (data && Array.isArray(data.relationships)) {
            for (var relationshipIndex = 0; relationshipIndex < data.relationships.length; relationshipIndex++) {
                var relationship = data.relationships[relationshipIndex];
                if (!relationship || !relationship.with || !relationship.type) continue;
                var relationshipText = oneLine(relationship.with) + ": " + oneLine(relationship.type);
                if (relationship.addressTo) relationshipText += ", gọi họ: " + oneLine(relationship.addressTo);
                if (relationship.addressFrom) relationshipText += ", họ gọi lại: " + oneLine(relationship.addressFrom);
                details.push("quan hệ " + relationshipText);
            }
        }
        if (data && data.autoNote) {
            var autoNoteLine = oneLine(data.autoNote);
            if (autoNoteLine && autoNoteLine !== oneLine(note)) {
                details.push(autoNoteLine);
            }
        }
    } catch (e) {}

    var matched = translationTermInText(text, source);
    var validAliases = [];
    for (var aliasIndex = 0; aliasIndex < aliases.length; aliasIndex++) {
        var alias = oneLine(aliases[aliasIndex]);
        if (!alias || alias === source) continue;
        validAliases.push(alias);
        if (translationTermInText(text, alias)) matched = true;
    }
    if (!matched) return;

    if (note) details.unshift(note);
    var displaySource = source;
    if (validAliases.length > 0) displaySource += " (còn gọi: " + validAliases.join(", ") + ")";
    addMemoryLine(context, displaySource, target, kind, details.join("; "));
}

function addBookDictionary(context, text, dictionary, kind) {
    if (!dictionary) return;
    for (var source in dictionary) {
        if (!dictionary.hasOwnProperty(source)) continue;
        source = String(source || "").trim();
        if (!source || text.indexOf(source) < 0) continue;
        addMemoryLine(context, source, String(dictionary[source] || ""), kind, "");
        if (context.lines.length >= MAX_MEMORY_MATCHES) return;
    }
}

function addMemoryLine(context, source, target, kind, note) {
    if (!source || !target || context.included[source]) return;
    if (containsChinese(target) && !translationWritesHan(context.to)) return;
    if (context.lines.length >= MAX_MEMORY_MATCHES) return;

    context.included[source] = true;
    var line = "- " + oneLine(source) + " => " + oneLine(target) + " [" + oneLine(kind || "term") + "]";
    if (note) line += " — " + oneLine(note);
    context.lines.push(line);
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

function looksLikeJsonResult(value) {
    var trimmed = String(value || "").trim();
    return trimmed.charAt(0) === "{" || trimmed.charAt(0) === "[" || /"translation"\s*:/.test(trimmed);
}

function persistTranslationMemory(context, input, items) {
    if (!context.bookId || !Array.isArray(items) || items.length === 0) return;

    var records = [];
    for (var i = 0; i < items.length && records.length < MAX_LEARNED_ITEMS; i++) {
        var item = items[i];
        if (!item) continue;

        var source = String(item.source || "").trim();
        var target = String(item.target || "").trim();
        if (!source || !target || context.existing[source]) continue;
        if (source.length > 80 || target.length > 160) continue;
        if (!translationIsMemoryTerm(source, target, input, context.chinese)) continue;
        if (containsChinese(target) && !translationWritesHan(context.to)) continue;

        var kind = normalizeMemoryKind(item.kind);
        var gender = kind === "character" ? normalizeMemoryGender(item.gender) : "unknown";
        var note = oneLine(String(item.note || item.memo || item.description || item.role || ""));
        if (note.length > 300) note = note.substring(0, 300);

        var recordValue = { target: target, kind: kind, note: note };
        if (gender !== "unknown") recordValue.gender = gender;

        records.push({
            key: source,
            value: JSON.stringify(recordValue)
        });
        context.existing[source] = true;
    }

    if (records.length === 0) return;

    try {
        localDatabase.upsertAll(TRANSLATION_MEMORY_SCOPE, context.bookId, records);
    } catch (e) {}
}

function extractTranslationMemory(endpoint, apiKey, original, translated, from, to, memoryPrompt) {
    var sourceName = translationIsChineseSource(original, from) ? translationLanguageName("zh") : translationLanguageName(from);
    var targetName = translationLanguageName(to);
    var instruction = "Xác định tối đa 20 tên riêng, địa danh, tổ chức, danh hiệu, điển cố/lối chơi chữ hoặc thuật ngữ lặp lại trong nguyên văn (" + sourceName + "). " +
        "Dùng đúng cách gọi tương ứng đã xuất hiện trong bản dịch (" + targetName + "). Không tự đặt tên hoặc diễn giải lại bộ nhớ hiện có. " +
        "Tên thuần Trung Quốc dùng Hán Việt chuẩn; tên phiên âm nước ngoài viết dạng Latin phổ biến (như Irene, Alice), không Hán Việt hóa. " +
        "Bỏ qua lời tác giả giao lưu với độc giả, tên tác phẩm khác hoặc bình luận ngoài lề không thuộc mạch truyện; vẫn giữ điển cố/tên ví von dùng trong văn bản. " +
        "Chỉ trả về một đối tượng JSON có mảng memory dạng: " +
        '{"memory":[{"source":"tên/thuật ngữ đúng như nguyên văn","target":"cách dịch trong bản dịch","kind":"character|place|organization|term","gender":"male|female|unknown","note":"cực ngắn (tối đa ~12 từ) vai vế, quan hệ, xưng hô hoặc sắc thái dịch; để trống nếu không cần"}]}. ' +
        "Với character, điền gender (male|female|unknown) và không lặp lại giới tính trong note; chỉ ghi note khi có vai vế, quan hệ hoặc xưng hô cần nhớ. " +
        "Với place, organization, term đã tự rõ nghĩa thì để note là chuỗi rỗng \"\"; chỉ ghi note khi dễ nhầm ngữ cảnh dịch. Bỏ qua tiểu sử hay tình tiết truyện. " +
        "Mỗi source phải là chuỗi con chính xác trong NGUYÊN VĂN, viết đúng như nguyên văn. Không lấy từ thông thường. Nếu không chắc chắn thì bỏ qua mục đó.";
    if (memoryPrompt) instruction += "\n\n" + memoryPrompt;
    var request = {
        systemInstruction: { parts: [{ text: instruction }] },
        contents: [{ role: "user", parts: [{ text: "NGUYÊN VĂN:\n" + original + "\n\nBẢN DỊCH:\n" + translated }] }],
        generationConfig: {
            temperature: 0,
            maxOutputTokens: 2048,
            responseMimeType: "application/json"
        }
    };
    applyGeminiSafetySettings(request);
    applyGeminiThinking(request, endpoint);

    try {
        var response = fetchGemini(endpoint, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "x-goog-api-key": apiKey
            },
            body: JSON.stringify(request),
            timeout: 30000
        });
        if (!response.ok) return [];
        var data = JSON.parse(response.text());
        var result = parseTranslationJson(stripCodeFence(extractText(data)));
        return result && Array.isArray(result.memory) ? result.memory : [];
    } catch (e) {
        return [];
    }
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

function repairRemainingChinese(endpoint, apiKey, draft, to, memoryPrompt, maxOutputTokens) {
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

    var replacements = translateChineseFragmentsOnce(
        endpoint,
        apiKey,
        items,
        to,
        memoryPrompt,
        maxOutputTokens
    );
    if (!replacements) return previous;

    items.sort(function (a, b) { return b.fragment.length - a.fragment.length; });
    var repaired = previous;
    for (var itemIndex = 0; itemIndex < items.length; itemIndex++) {
        var item = items[itemIndex];
        var replacement = replacements[item.id];
        if (!replacement || countChinese(replacement) > 0) continue;
        repaired = replaceChineseFragment(repaired, item.fragment, replacement);
    }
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

function translateChineseFragmentsOnce(endpoint, apiKey, items, to, memoryPrompt, maxOutputTokens) {
    var instruction = "Dịch mọi cụm tiếng Trung được cung cấp sang " + translationLanguageName(to) + " tự nhiên để chèn vào bản dịch văn học hiện có. " +
        "Chỉ dùng ngữ cảnh của từng mục để xác định nghĩa, tên riêng và cách xưng hô; không dịch hoặc trả lại phần ngữ cảnh. " +
        "Chỉ trả về một đối tượng JSON hợp lệ, không dùng Markdown, theo đúng cấu trúc: " +
        '{"items":[{"id":"0","translation":"phần thay thế đã dịch"}]}. ' +
        "Trả về mỗi id đầu vào đúng một lần. Mỗi translation chỉ được chứa phần thay thế cho cụm tương ứng.";
    if (memoryPrompt) instruction += "\n\n" + memoryPrompt;

    var request = {
        systemInstruction: { parts: [{ text: instruction }] },
        contents: [{
            role: "user",
            parts: [{ text: JSON.stringify({ items: items }) }]
        }],
        generationConfig: {
            temperature: 0,
            maxOutputTokens: Math.min(maxOutputTokens || 4096, 4096)
        }
    };
    applyGeminiSafetySettings(request);
    applyGeminiThinking(request, endpoint);
    var body = JSON.stringify(request);

    try {
        var response = fetchGemini(endpoint, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "x-goog-api-key": apiKey
            },
            body: body,
            timeout: 30000
        });
        if (!response.ok) return "";

        var data = JSON.parse(response.text());
        var output = stripCodeFence(extractText(data)).trim();
        if (!output) return null;

        var parsed = JSON.parse(output);
        if (!parsed || !Array.isArray(parsed.items)) return null;

        var replacements = {};
        for (var index = 0; index < parsed.items.length; index++) {
            var translatedItem = parsed.items[index];
            if (!translatedItem || translatedItem.id === undefined) continue;
            var id = String(translatedItem.id);
            var translation = String(translatedItem.translation || "").trim();
            if (translation) replacements[id] = translation;
        }
        return replacements;
    } catch (e) {
        return null;
    }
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
    var raw = readConfig("api_key", "").trim();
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
    var response = fetch(endpoint, options);
    for (var attempt = 0; attempt < SERVER_ERROR_RETRIES && (response.status === 500 || response.status === 503); attempt++) {
        response = fetch(endpoint, options);
    }
    return response;
}

function maskApiKey(apiKey, keyIndex) {
    var key = String(apiKey || "").trim();
    var idx = (typeof keyIndex === "number" && keyIndex >= 0) ? ("Key #" + (keyIndex + 1)) : "Key";
    if (!key) return idx;
    if (key.length <= 10) return idx + " (" + key + ")";
    return idx + " (" + key.substring(0, 6) + "..." + key.substring(key.length - 4) + ")";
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

    var message = errorData && errorData.error && errorData.error.message ? oneLine(errorData.error.message) : "";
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

function applyGeminiThinking(request, endpoint) {
    var level = readConfig("thinking_level", "low");
    if (!THINKING_LEVELS[level]) return request;
    if (/\/models\/gemma-/.test(String(endpoint || ""))) {
        level = level === "high" ? "high" : "minimal";
    } else if (/\/models\/gemini-4-/.test(String(endpoint || ""))) {
        if (level === "minimal") level = "low";
    } else if (!/\/models\/gemini-[3-9]/.test(String(endpoint || ""))) {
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
        "gemini-4-hydrogen": true,
        "gemini-4-argon": true,
        "gemini-4-carbon": true,
        "gemini-3-flash-preview": true,
        "gemini-3.1-pro-preview": true,
        "gemini-3.1-flash-lite": true,
        "gemini-2.5-flash": true,
        "gemini-2.5-flash-lite": true,
        "gemini-2.5-pro": true,
        "gemma-4-31b-it": true,
        "gemma-4-26b-a4b-it": true
    };
    var retired = {
        "gemini-3.7-flash": "gemini-3.8-flash",
        "gemini-3.5-flash": "gemini-3.6-flash"
    };
    if (retired[selected]) return retired[selected];
    return models[selected] ? selected : "gemini-3.5-flash-lite";
}

function buildInstruction(text, from, to, source, style, customInstruction, memoryPrompt) {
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
    var values = {
        source_language: sourceLanguage,
        target_language: targetLanguage,
        style_prompt: stylePrompt ? "PHONG CÁCH DỊCH TRUYỆN:\n" + stylePrompt : "",
        source_prompt: sourcePrompt,
        custom_instruction: customInstruction ? "YÊU CẦU RIÊNG:\n" + customInstruction : "",
        memory_prompt: memoryPrompt || ""
    };
    for (var key in values) {
        if (values.hasOwnProperty(key)) {
            template = template.split("{" + key + "}").join(values[key]);
        }
    }
    if (translationSourceDiffers(text, from, to)) {
        template += "\n\nBẮT BUỘC VỀ NGÔN NGỮ: mọi câu trong bản dịch phải viết bằng " + targetLanguage +
            ", kể cả tiêu đề, lời tác giả, lời nhắn, quảng cáo, ghi chú và thông báo hệ thống. ";
        if (chineseSource && !translationWritesHan(to)) {
            template += "Không để sót bất kỳ chữ Hán nào; tên riêng và thuật ngữ chưa có trong bộ nhớ thì " +
                (to === "vi" ? "phiên âm Hán Việt. " : "phiên âm theo quy ước phổ biến của " + targetLanguage + ". ");
        } else {
            template += "Không để sót câu hoặc cụm từ nào bằng ngôn ngữ gốc. ";
        }
        template += "Không chèn nguyên văn hoặc chú thích trong ngoặc.";
    }
    return String(template).replace(/\n{3,}/g, "\n\n").trim();
}

function loadTranslationStylePrompt(style) {
    var selected = String(style || "");
    try {
        var stored = localDatabase.get(TRANSLATION_PROMPT_SCOPE, TRANSLATION_PROMPT_TABLE, selected);
        if (stored !== null && stored !== undefined) {
            return String(stored).trim();
        }
    } catch (e) {}
    var prompts = translationDefaultPrompts();
    return prompts[selected] || prompts["tu-nhien"];
}

function extractText(data) {
    if (!data || !data.candidates || data.candidates.length === 0) return "";
    var content = data.candidates[0].content;
    if (!content || !content.parts) return "";

    var result = "";
    var fallback = "";
    for (var i = 0; i < content.parts.length; i++) {
        var part = content.parts[i];
        if (!part || !part.text) continue;
        fallback += String(part.text);
        if (!part.thought) result += String(part.text);
    }
    return result || fallback;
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
        var arr = JSON.parse(localStorage.getItem("dbg_log") || "[]");
        arr.push(String(Date.now()) + " " + msg);
        if (arr.length > 20) arr = arr.slice(arr.length - 20);
        localStorage.setItem("dbg_log", JSON.stringify(arr));
    } catch (e) {}
}