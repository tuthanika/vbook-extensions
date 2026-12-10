load('baidu.js');
load('prompts.js');
load('endpoints.js');
load('safety.js');
load('debug-log.js');

var TRANSLATION_MEMORY_TABLE = "translation_memory";
var TRANSLATION_MEMORY_SCOPE = "";
var MAX_MEMORY_ROWS = 2000;
var MAX_MEMORY_MATCHES = 80;
var MAX_LEARNED_ITEMS = 20;
var MAX_CHINESE_REPAIR_FRAGMENTS = 40;
var CHINESE_FRAGMENT_CONTEXT_LENGTH = 160;
var SERVER_ERROR_RETRIES = 2;
var translationDebugRunId = "";

function execute(text, from, to, source, model, style) {
    text = text || "";
    from = from || "auto";
    to = to || "";
    source = source || "";
    style = style || "natural";

    if (!text) {
        return Response.success("");
    }
    if (!to) {
        return Response.error("Chưa chọn ngôn ngữ đích");
    }

    var provider = getActiveProvider();
    model = normalizeModelForProvider(model, provider);

    var apiKeys = resolveProviderApiKeys(provider.id);
    if (apiKeys.length === 0) {
        dbgLog("ERROR Không có API key khả dụng");
        return Response.error("Vui lòng thêm API key trong cài đặt extension");
    }

    translationDebugRunId = "T" + Date.now().toString(36);
    dbgLog("========== BẮT ĐẦU LƯỢT DỊCH " + translationDebugRunId + " ==========");
    dbgLog("INPUT source=" + source + " from=" + from + " to=" + to + " chars=" + text.length +
        " lines=" + (String(text).match(/\n/g) || []).length + " apiKeys=" + apiKeys.length +
        " modelRequested=" + model + " provider=" + provider.id);

    if (!shouldUseAiForSource(source)) {
        var fallback = translateWithFallback(text, from, to, source);
        if (fallback.text) return Response.success(fallback.text);
    }

    var bookId = getCurrentBookId();
    var resolvedStyle = translationResolveStyle(style);
    var temperature = resolveTranslationTemperature(bookId, resolvedStyle);
    var maxOutputTokens = Math.round(readNumber("max_output_tokens", 16384, 256, 65536));

    var customInstruction = buildBookCustomInstruction(bookId);
    var addressPresetId = resolveEffectiveBookSetting(bookId, "address", resolvedStyle);
    var addressPrompt = readLibraryPrompt(ADDRESS_PROMPT_SCOPE, ADDRESS_PROMPT_TABLE, addressPresetId, translationDefaultAddressPrompts());

    var tonePresetId = resolveEffectiveBookSetting(bookId, "tone", resolvedStyle);
    var tonePrompt = readLibraryPrompt(TONE_PROMPT_SCOPE, TONE_PROMPT_TABLE, tonePresetId, translationDefaultToneDefinitions());
    var toneStatus = tonePrompt.length > 0 ? "applied" : "empty";

    var writingPresetId = resolveEffectiveBookSetting(bookId, "writing", resolvedStyle);
    var writingPrompt = readLibraryPrompt(WRITING_PROMPT_SCOPE, WRITING_PROMPT_TABLE, writingPresetId, translationDefaultWritingDefinitions());

    var nameFilterPrompt = buildBookNameFilterPrompt(text, from, to, source);
    var bypassPrompt = resolveEffectiveBypassPrompt(bookId);

    dbgLog("src=" + source + " from=" + from + " to=" + to + " style=" + resolvedStyle +
        " temp=" + temperature + " model=" + model + " bypass=" + bypassPrompt.length + " textLen=" + text.length);

    var memoryContext = loadTranslationMemory(bookId, text, from, to, source);
    var learnMemory = memoryContext.enabled && readBoolean("auto_translation_memory", true);

    var systemInstruction = buildInstruction(
        text,
        from,
        to,
        source,
        resolvedStyle,
        writingPrompt,
        customInstruction,
        memoryContext.prompt,
        addressPrompt,
        tonePrompt,
        nameFilterPrompt
    );

    dbgLog("CONFIG bookId=" + memoryContext.bookId + " memoryEnabled=" + memoryContext.enabled +
        " autoLearn=" + learnMemory + " addressRuleId=" + (addressPresetId || "none") +
        " addressRuleChars=" + addressPrompt.length + " toneRuleId=" + tonePresetId +
        " toneChars=" + tonePrompt.length + " status=" + toneStatus +
        " customChars=" + customInstruction.length + " bypassChars=" + bypassPrompt.length +
        " systemPromptChars=" + systemInstruction.length + " memoryPromptChars=" + memoryContext.prompt.length);

    var requestText = text;
    var requestInstruction = systemInstruction;
    var result = callProviderList(provider, model, apiKeys, requestInstruction, requestText, temperature, maxOutputTokens, bypassPrompt);
    if (result.error) {
        dbgLog("ERROR PRIMARY REQUEST " + result.error);
        return Response.error(result.error);
    }

    var apiKey = apiKeys[result.keyIndex];
    var finalText = result.text;
    dbgLog("PRIMARY RESPONSE keyIndex=" + result.keyIndex + " chars=" + finalText.length + " han=" + countChinese(finalText));

    if (shouldRepairChinese(finalText, requestText, from, to)) {
        dbgLog("CHINESE REPAIR kích hoạt; hanCount=" + countChinese(finalText));
        finalText = repairRemainingChinese(
            provider, model, apiKeys, apiKey, finalText, to, systemInstruction, maxOutputTokens
        );
    }

    if (translationIsUntranslated(finalText, text, from, to)) {
        dbgLog("UNTRANSLATED CHECK=TRUE; bắt đầu retry với cùng instruction bundle");
        var retryInstruction = requestInstruction +
            "\n\nNHIỆM VỤ THỬ LẠI: Bản trước chưa được dịch đầy đủ. Hãy dịch toàn bộ văn bản người dùng gửi sang " +
            translationLanguageName(to) + ". Giữ nguyên mọi quy tắc, tên riêng, thuật ngữ và xưng hô đã nêu ở trên. " +
            "Không chép lại nguyên văn và không giữ câu nào bằng ngôn ngữ gốc.";
        var retry = callProviderList(provider, model, apiKeys, retryInstruction, requestText, temperature, maxOutputTokens, bypassPrompt);
        if (retry.error) {
            dbgLog("ERROR RETRY REQUEST " + retry.error);
            return Response.error(retry.error);
        }
        apiKey = apiKeys[retry.keyIndex];
        finalText = retry.text;
        dbgLog("RETRY RESPONSE keyIndex=" + retry.keyIndex + " chars=" + finalText.length + " han=" + countChinese(finalText));
        if (shouldRepairChinese(finalText, requestText, from, to)) {
            finalText = repairRemainingChinese(
                provider, model, apiKeys, apiKey, finalText, to, systemInstruction, maxOutputTokens
            );
        }
        if (translationIsUntranslated(finalText, text, from, to)) {
            return Response.error("Model trả về bản dịch vẫn giống nguyên văn. Hãy thử lại hoặc đổi model.");
        }
        learnMemory = false;
    }

    if (learnMemory) {
        var memoryModel = resolveAnalysisModelForProvider(provider, model);
        dbgLog("AUTO-LEARN START model=" + memoryModel + " provider=" + provider.id +
            " sourceChars=" + text.length + " translationChars=" + finalText.length);
        var learnedItems = extractTranslationMemory(
            provider, memoryModel, apiKeys, apiKey, text, finalText, from, to,
            memoryContext.prompt, loadTranslationStylePrompt(resolvedStyle), addressPrompt
        );
        dbgLog("AUTO-LEARN RETURN count=" + learnedItems.length);
        persistTranslationMemory(memoryContext, text, learnedItems);
        dbgLog("AUTO-LEARN PERSIST finished; records=" + learnedItems.length);
    } else {
        dbgLog("AUTO-LEARN SKIP enabled=" + memoryContext.enabled + " autoSetting=" + readBoolean("auto_translation_memory", true));
    }

    dbgLog("FINAL OUTPUT chars=" + finalText.length + " han=" + countChinese(finalText));
    dbgLog("========== KẾT THÚC LƯỢT DỊCH " + translationDebugRunId + " ==========");
    return Response.success(finalText);
}

function getCurrentBookId() {
    try {
        var info = localBook.getInfo();
        return info && info.id ? String(info.id) : "";
    } catch (e) {
        return "";
    }
}

function normalizeModelForProvider(model, provider) {
    var selected = String(model || "").trim();
    var allowed = getProviderModels(provider.id);
    for (var i = 0; i < allowed.length; i++) {
        if (allowed[i].id === selected) return selected;
    }
    return provider.defaultModel;
}

function resolveAnalysisModelForProvider(provider, currentTranslationModel) {
    if (readBoolean(AUTO_MEMORY_USE_TRANSLATION_MODEL_KEY, false) && currentTranslationModel) {
        return normalizeModelForProvider(currentTranslationModel, provider);
    }
    var saved = readConfig(MEMORY_ANALYSIS_MODEL_KEY, provider.defaultModel);
    return normalizeModelForProvider(saved, provider);
}

function resolveTranslationTemperature(bookId, styleId) {
    var baseTemp = readNumber("temperature", 0.25, 0, 2);
    if (bookId && readBoolean(translationBookAutoTempConfigKey(bookId), false)) {
        var genreTemp = translationEffectiveGenreTemperature(styleId, baseTemp);
        if (genreTemp.source !== "base") return genreTemp.value;
    }
    return baseTemp;
}

function buildBookCustomInstruction(bookId) {
    if (!bookId) return "";
    try {
        return String(readConfig(translationBookPromptConfigKey(bookId), "") || "").trim();
    } catch (e) {
        return "";
    }
}

function buildBookNameFilterPrompt(text, from, to, source) {
    if (source !== "chapterContent") return "";
    if (!readBoolean(NAME_FILTER_INCLUDE_KEY, true)) return "";
    if (to !== "vi" || !translationIsChineseSource(text, from)) return "";

    var names = null;
    try { names = localBook.getNames(); } catch (e) {}
    if (!names || typeof names !== "object") return "";

    var matched = [];
    for (var key in names) {
        if (!names.hasOwnProperty(key)) continue;
        var src = String(key || "").trim();
        var dst = String(names[key] || "").trim();
        if (!src || !dst || src === dst) continue;
        if (text.indexOf(src) >= 0) matched.push({ src: src, dst: dst });
    }
    if (matched.length === 0) return "";

    matched.sort(function (a, b) { return b.src.length - a.src.length; });
    var lines = [];
    for (var i = 0; i < matched.length && i < 120; i++) {
        lines.push("- " + matched[i].src + " => " + matched[i].dst);
    }
    return "TỪ ĐIỂN NAME LỌC TRƯỚC CỦA TRUYỆN (Bắt buộc dùng đúng tên đã định):\n" + lines.join("\n");
}

function buildSinglePayload(provider, model, systemInstruction, userText, temperature, maxOutputTokens, jsonMode) {
    var baseUrl = getProviderBaseUrl(provider.id);
    if (provider.protocol === "gemini") {
        var endpoint = baseUrl + "/" + encodeURIComponent(model) + ":generateContent";
        var request = {
            systemInstruction: {
                parts: [{ text: systemInstruction }]
            },
            contents: [{
                role: "user",
                parts: [{ text: userText }]
            }],
            generationConfig: {
                temperature: temperature,
                maxOutputTokens: maxOutputTokens
            }
        };
        if (jsonMode) {
            request.generationConfig.responseMimeType = "application/json";
        }
        applyGeminiSafetySettings(request);
        applyGeminiThinking(request, endpoint);
        return {
            url: endpoint,
            method: "POST",
            headers: function (apiKey) {
                return {
                    "Content-Type": "application/json",
                    "x-goog-api-key": apiKey
                };
            },
            body: JSON.stringify(request),
            requestObj: request
        };
    }

    var oaiBody = {
        model: model,
        messages: [
            { role: "system", content: systemInstruction },
            { role: "user", content: userText }
        ],
        temperature: temperature,
        max_tokens: maxOutputTokens
    };
    if (jsonMode) {
        oaiBody.response_format = { type: "json_object" };
    }
    return {
        url: baseUrl + "/chat/completions",
        method: "POST",
        headers: function (apiKey) {
            return {
                "Content-Type": "application/json",
                "Authorization": "Bearer " + apiKey
            };
        },
        body: JSON.stringify(oaiBody),
        requestObj: oaiBody
    };
}

function fetchWithServerRetry(url, options) {
    var response = fetch(url, options);
    for (var attempt = 0; attempt < SERVER_ERROR_RETRIES && response && (response.status === 500 || response.status === 503); attempt++) {
        response = fetch(url, options);
    }
    return response;
}

function callProviderList(provider, model, apiKeys, systemInstruction, text, temperature, maxOutputTokens, bypassPrompt) {
    var fullText = bypassPrompt ? bypassPrompt + "\n\n---\n\n" + text : text;
    var payload = buildSinglePayload(provider, model, systemInstruction, fullText, temperature, maxOutputTokens, false);

    dbgLog("PROVIDER REQUEST provider=" + provider.id + " model=" + model +
        " systemChars=" + systemInstruction.length + " userContentChars=" + fullText.length +
        " bodyChars=" + payload.body.length + " temperature=" + temperature +
        " maxOutputTokens=" + maxOutputTokens);

    var lastError = "";
    for (var keyIndex = 0; keyIndex < apiKeys.length; keyIndex++) {
        var currentKey = apiKeys[keyIndex];
        dbgLog("API ATTEMPT key=" + maskApiKey(currentKey, keyIndex));

        var response = fetchWithServerRetry(payload.url, {
            method: payload.method,
            headers: payload.headers(currentKey),
            body: payload.body,
            timeout: 120000
        });

        if (!response || !response.ok) {
            var status = response ? response.status : 0;
            var keyTag = maskApiKey(currentKey, keyIndex);
            lastError = "[" + keyTag + "] " + readApiError(response);
            dbgLog("API FAIL status=" + status + " " + lastError);

            if (status === 429) {
                translationReportApiKeyStatus(currentKey, "quota", lastError);
            } else if (status === 401) {
                translationReportApiKeyStatus(currentKey, "invalid", lastError);
            }

            if (status === 401 || status === 403 || status === 429) continue;
            return { text: "", keyIndex: keyIndex, error: lastError };
        }

        translationReportApiKeyStatus(currentKey, "ok");
        var data;
        try {
            data = JSON.parse(response.text());
        } catch (e2) {
            return { text: "", keyIndex: keyIndex, error: "Nhà cung cấp trả về dữ liệu không hợp lệ" };
        }

        if (provider.protocol === "gemini" && blockedReason(data) === "MAX_TOKENS") {
            return {
                text: "",
                keyIndex: keyIndex,
                error: "Bản dịch bị cắt vì vượt số token đầu ra tối đa. Hãy tăng giới hạn này hoặc giảm mức suy nghĩ trong cài đặt."
            };
        }

        var translated = provider.protocol === "gemini" ? extractText(data) : extractOpenAiText(data);
        dbgLog("API RESPONSE status=" + response.status +
               " rawOutLen=" + (translated ? translated.length : 0) +
               " rawHan=" + countChinese(translated) + " key=" + maskApiKey(currentKey, keyIndex));

        if (!translated) {
            var reason = provider.protocol === "gemini" ? blockedReason(data) : "";
            return {
                text: "",
                keyIndex: keyIndex,
                error: reason ? "Model không thể dịch: " + reason : "Model không trả về bản dịch"
            };
        }

        var finalText = parseTranslationResult(stripCodeFence(translated), false).translation;
        if (!finalText) {
            return { text: "", keyIndex: keyIndex, error: "Model không trả về bản dịch hợp lệ" };
        }
        return { text: finalText, keyIndex: keyIndex, error: "" };
    }

    return { text: "", keyIndex: -1, error: lastError || "Không có API key khả dụng" };
}

function extractOpenAiText(data) {
    if (!data || !Array.isArray(data.choices) || data.choices.length === 0) return "";
    var msg = data.choices[0].message;
    return msg && msg.content ? String(msg.content) : "";
}

function shouldUseAiForSource(source) {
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

function loadTranslationMemory(bookId, text, from, to, source) {
    var context = {
        enabled: false,
        bookId: "",
        prompt: "",
        existing: {},
        existingValues: {},
        rawValues: {},
        included: {},
        entityLines: [],
        termLines: []
    };

    if (!readBoolean("use_translation_memory", true)) {
        dbgLog("MEMORY LOAD SKIP: use_translation_memory=false");
        return context;
    }

    if (source !== "chapterContent" || !translationSourceDiffers(text, from, to)) {
        dbgLog("MEMORY LOAD SKIP: source=" + source + " differs=" + translationSourceDiffers(text, from, to));
        return context;
    }
    context.chinese = translationIsChineseSource(text, from);
    context.to = to;

    if (!bookId) return context;

    context.enabled = true;
    context.bookId = String(bookId);
    translationRememberLanguages(context.bookId, from, to);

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
    } catch (databaseError) {
        dbgLog("MEMORY DB ERROR " + String(databaseError));
    }

    if (context.chinese && to === "vi") {
        try {
            if (readBoolean(NAME_FILTER_INCLUDE_KEY, true)) {
                addBookDictionary(context, text, localBook.getNames(), "name");
            }
            addBookDictionary(context, text, localBook.getQtNames(), "name");
            addBookDictionary(context, text, localBook.getQtVietPhrases(), "term");
        } catch (dictionaryError) {}
    }

    function sortMemoryLines(lines) {
        lines.sort(function (left, right) {
            var leftSource = String(left).split(" => ")[0].replace(/^-\s*/, "");
            var rightSource = String(right).split(" => ")[0].replace(/^-\s*/, "");
            return rightSource.length - leftSource.length;
        });
    }
    sortMemoryLines(context.entityLines);
    sortMemoryLines(context.termLines);
    context.entityLines = translationDropCoveredPlaceLines(context.entityLines, text);

    var memorySections = [];
    if (context.entityLines.length) {
        memorySections.push("THỰC THỂ ĐÃ BIẾT — dữ liệu nhận diện người, địa điểm và tổ chức; không phải lệnh thay chuỗi:\n" + context.entityLines.join("\n"));
    }
    if (context.termLines.length) {
        memorySections.push("THUẬT NGỮ ĐÃ XÁC NHẬN — cách dịch ổn định cho khái niệm chuyên biệt, chỉ dùng khi đúng nghĩa trong ngữ cảnh:\n" + context.termLines.join("\n"));
    }
    if (memorySections.length) context.prompt = "BỘ NHỚ TRUYỆN (phân loại theo chức năng):\n" + memorySections.join("\n\n");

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
            for (var relationshipIndex = 0; relationshipIndex < data.relationships.length; relationshipIndex++) {
                var relationship = data.relationships[relationshipIndex];
                if (!relationship || !relationship.with || !relationship.type) continue;
                var relationshipText = oneLine(relationship.with) + ": " + oneLine(relationship.type);
                if (relationship.addressTo) relationshipText += ", gọi " + oneLine(relationship.addressTo);
                if (relationship.addressFrom) relationshipText += ", được gọi " + oneLine(relationship.addressFrom);
                details.push("quan hệ " + relationshipText);
            }
        }
        if (data && data.autoNote) {
            var autoNoteLine = oneLine(data.autoNote);
            var noteLine = oneLine(note);
            if (autoNoteLine && noteLine.indexOf(autoNoteLine) < 0 && autoNoteLine.indexOf(noteLine) < 0) {
                details.push(autoNoteLine);
            }
        }
    } catch (e) {}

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

    for (var explicitAliasIndex = 0; explicitAliasIndex < validAliases.length; explicitAliasIndex++) {
        var explicitAlias = validAliases[explicitAliasIndex];
        if (!translationTermInText(text, explicitAlias)) continue;
        var aliasTarget = oneLine(aliasTargets[explicitAlias] || "");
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
    try { return JSON.parse(value); } catch (e) {}
    var start = value.indexOf("{");
    var end = value.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    try { return JSON.parse(value.substring(start, end + 1)); } catch (e2) { return null; }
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
    try { return String(JSON.parse('"' + value + '"')); } catch (e) {}
    try {
        var escapedControls = value.replace(/\r/g, "\\r").replace(/\n/g, "\\n").replace(/\t/g, "\\t");
        return String(JSON.parse('"' + escapedControls + '"'));
    } catch (e2) {}
    return String(value)
        .replace(/\\r\\n/g, "\n").replace(/\\n/g, "\n").replace(/\\r/g, "\n")
        .replace(/\\t/g, "\t").replace(/\\"/g, '"').replace(/\\\\/g, "\\").trim();
}

function looksLikeJsonResult(value) {
    var trimmed = String(value || "").trim();
    if (/"translation"\s*:/.test(trimmed)) return true;
    var first = trimmed.charAt(0);
    if (first !== "{" && first !== "[") return false;
    try { JSON.parse(trimmed); return true; } catch (e) { return false; }
}

function persistTranslationMemory(context, input, items) {
    if (!context.bookId || !Array.isArray(items) || items.length === 0) return;

    var records = [];
    var touched = {};
    var recordIndexes = {};
    for (var i = 0; i < items.length && records.length < MAX_LEARNED_ITEMS; i++) {
        var item = items[i];
        if (!item) continue;

        var source = String(item.source || "").trim();
        var target = String(item.target || "").trim();
        if (!source || !target) continue;
        var canonical = translationFindMemoryCanonical(context, source);
        if (!canonical) canonical = source;
        if (source.length > 80 || target.length > 160) continue;
        if (!translationIsMemoryTerm(source, target, input, context.chinese)) continue;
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
        merged.target = oldTarget || target;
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
        merged.relationships = translationMergeLearnedRelationships(merged.relationships, item.relationships, context);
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

    if (records.length === 0) return;
    try { localDatabase.upsertAll(TRANSLATION_MEMORY_SCOPE, context.bookId, records); } catch (e) {}
}

function translationFindMemoryCanonical(context, source) {
    if (context.existing[source]) {
        var direct = context.existingValues[source];
        if (direct && direct.canonical) return String(direct.canonical);
    }
    var owner = "";
    for (var key in context.existingValues) {
        if (!context.existingValues.hasOwnProperty(key) || key === source) continue;
        var profile = context.existingValues[key];
        if (!profile || profile.canonical || profile.kind !== "character") continue;
        var aliases = profile.aliases;
        if (!Array.isArray(aliases) || aliases.indexOf(source) < 0) continue;
        if (owner && owner !== key) return "";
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
                if (existingKey === key) { duplicate = true; break; }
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
            if (term && (normalized === term || normalized.indexOf(term) >= 0)) { redundant = true; break; }
        }
        if (!redundant && kept.indexOf(part) < 0) kept.push(part);
    }
    return kept.join("; ").substring(0, 120);
}

function extractTranslationMemory(provider, memoryModel, apiKeys, preferredApiKey, original, translated, from, to, memoryPrompt, stylePrompt, addressPrompt) {
    var filterMode = readConfig(NAME_FILTER_ADDRESS_MODE_KEY, "strict");
    var customTpl = readConfig(MEMORY_ANALYSIS_PROMPT_KEY, "");
    var instruction = customTpl
        ? translationRenderAnalysisPrompt(customTpl, translationLanguageName(from), translationLanguageName(to), MAX_LEARNED_ITEMS, filterMode)
        : translationDefaultAnalysisPromptTemplate(filterMode)
            .split("{source_language}").join(translationLanguageName(from))
            .split("{target_language}").join(translationLanguageName(to))
            .split("{max_entities}").join(String(MAX_LEARNED_ITEMS));

    if (memoryPrompt) instruction += "\n\nBỘ NHỚ HIỆN TẠI (chỉ dùng để nhận diện, không ép cách xưng hô):\n" + memoryPrompt;
    if (stylePrompt) instruction += "\n\nBỐI CẢNH / THỂ LOẠI TRUYỆN:\n" + stylePrompt;
    if (addressPrompt) instruction += "\n\nYÊU CẦU XƯNG HÔ ĐÃ CHỌN:\n" + addressPrompt;

    var userMsg = "NGUYÊN VĂN:\n" + original + "\n\nBẢN DỊCH:\n" + translated;
    var keys = [];
    if (preferredApiKey) keys.push(String(preferredApiKey));
    for (var keyIndex = 0; apiKeys && keyIndex < apiKeys.length; keyIndex++) {
        var candidate = String(apiKeys[keyIndex] || "");
        if (candidate && keys.indexOf(candidate) < 0) keys.push(candidate);
    }

    var res = callProviderWithJsonMode(provider, memoryModel, keys, instruction, userMsg, 0, 2048);
    if (!res || res.error || !res.text) return [];
    var result = parseTranslationJson(stripCodeFence(res.text));
    if (result && Array.isArray(result.memory)) return result.memory;
    if (result && Array.isArray(result.entities)) return result.entities;
    return [];
}

function callProviderWithJsonMode(provider, model, apiKeys, systemInstruction, userText, temperature, maxOutputTokens) {
    var payload = buildSinglePayload(provider, model, systemInstruction, userText, temperature, maxOutputTokens, true);
    var lastError = "";

    for (var keyIndex = 0; keyIndex < apiKeys.length; keyIndex++) {
        var currentKey = apiKeys[keyIndex];
        try {
            var response = fetchWithServerRetry(payload.url, {
                method: payload.method,
                headers: payload.headers(currentKey),
                body: payload.body,
                timeout: 30000
            });
            if (!response || !response.ok) {
                var st = response ? response.status : 0;
                var apiError = readApiError(response);
                lastError = apiError;
                if (st === 429) translationReportApiKeyStatus(currentKey, "quota", apiError);
                else if (st === 401) translationReportApiKeyStatus(currentKey, "invalid", apiError);
                if (st === 401 || st === 403 || st === 429) continue;
                break;
            }
            translationReportApiKeyStatus(currentKey, "ok");
            var data = JSON.parse(response.text());
            var rawOut = provider.protocol === "gemini" ? extractText(data) : extractOpenAiText(data);
            if (!rawOut) continue;
            return { text: rawOut, keyIndex: keyIndex, error: "" };
        } catch (e) {
            lastError = String(e);
        }
    }
    return { text: "", keyIndex: -1, error: lastError };
}

function translationMergeLearnedRelationships(oldRelationships, newRelationships) {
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
        var clean = {
            with: withName,
            type: type,
            addressTo: String(rel.addressTo || "").trim().substring(0, 40),
            addressFrom: String(rel.addressFrom || "").trim().substring(0, 40)
        };
        var key = clean.with + "|" + clean.type;
        var found = false;
        for (var j = 0; j < result.length; j++) {
            if (result[j].with + "|" + result[j].type !== key) continue;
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
    if (kind === "character" || kind === "place" || kind === "organization" || kind === "term") return kind;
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
    return countChinese(translated) > 0;
}

function repairRemainingChinese(provider, model, apiKeys, preferredApiKey, draft, to, baseInstruction, maxOutputTokens) {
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
        provider, model, apiKeys, preferredApiKey, items, to, baseInstruction, maxOutputTokens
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

function translateChineseFragmentsOnce(provider, model, apiKeys, preferredApiKey, items, to, baseInstruction, maxOutputTokens) {
    var taskInstruction = "\n\nCHẾ ĐỘ TÁC VỤ PHỤ — SỬA CỤM CHỮ HÁN CÒN SÓT: " +
        "Các quy tắc dịch, phong cách, tên riêng, thuật ngữ, bộ nhớ và xưng hô trong chỉ dẫn nền vẫn có hiệu lực. " +
        "Chỉ dịch trường fragment trong từng item sang " + translationLanguageName(to) + "; dùng context để hiểu đúng chủ thể và vị trí. " +
        "Không viết lại phần context, không đổi các từ tiếng Việt đã có, không tự thay tên đã được bộ nhớ quy định. " +
        "Chỉ trả về JSON hợp lệ theo cấu trúc {\"items\":[{\"id\":\"0\",\"translation\":\"...\"}]}; mỗi id đúng một lần.";
    var instruction = String(baseInstruction || "") + taskInstruction;

    var keys = [];
    if (preferredApiKey) keys.push(String(preferredApiKey));
    for (var keyIndex = 0; apiKeys && keyIndex < apiKeys.length; keyIndex++) {
        var candidate = String(apiKeys[keyIndex] || "");
        if (candidate && keys.indexOf(candidate) < 0) keys.push(candidate);
    }

    var res = callProviderWithJsonMode(
        provider, model, keys, instruction, JSON.stringify({ items: items }), 0, Math.min(maxOutputTokens || 4096, 4096)
    );
    if (!res || res.error || !res.text) return null;
    try {
        var output = stripCodeFence(res.text).trim();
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

function buildInstruction(text, from, to, source, styleId, writingPrompt, customInstruction, memoryPrompt, addressPrompt, tonePrompt, nameFilterPrompt) {
    var chineseSource = translationIsChineseSource(text, from);
    var sourceLanguage = translationLanguageName(from);
    var targetLanguage = translationLanguageName(to);
    var stylePrompt = loadTranslationStylePrompt(styleId);

    var sourcePrompt = "";
    if (source === "chapterContent") sourcePrompt = "Viết văn xuôi trôi chảy, phù hợp với một chương truyện.";
    else if (source === "tableOfContent") sourcePrompt = "Giữ nguyên số thứ tự chương và dịch tiêu đề ngắn gọn.";
    else if (source === "detail") sourcePrompt = "Giữ nguyên các nhãn thông tin và mọi cấu trúc HTML.";
    else if (source === "discovery") sourcePrompt = "Dịch tiêu đề, thẻ và mô tả ngắn một cách súc tích.";

    var template = readConfig("system_prompt", translationDefaultSystemPrompt());
    var values = {
        source_language: sourceLanguage,
        target_language: targetLanguage,
        genre_prompt: stylePrompt ? "\n\n" + stylePrompt + "\n" : "",
        style_prompt: stylePrompt ? "\n\nBỐI CẢNH / QUY ƯỚC THỂ LOẠI:\n" + stylePrompt + "\n" : "",
        writing_prompt: writingPrompt ? "\n\n" + writingPrompt + "\n" : "",
        tone_prompt: tonePrompt ? "\n\n" + tonePrompt + "\n" : "",
        source_prompt: sourcePrompt ? "\n\nYÊU CẦU THEO LOẠI NỘI DUNG:\n" + sourcePrompt + "\n" : "",
        custom_instruction: customInstruction ? "\n\nYÊU CẦU RIÊNG CỦA TRUYỆN:\n" + customInstruction + "\n" : "",
        address_prompt: addressPrompt ? "\n\nYÊU CẦU XƯNG HÔ ĐÃ CHỌN:\n" + addressPrompt + "\n" : "",
        name_filter_prompt: nameFilterPrompt ? "\n\n" + nameFilterPrompt + "\n" : "",
        memory_prompt: memoryPrompt ? "\n\nBỘ NHỚ DỊCH:\n" + memoryPrompt + "\n" : ""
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
            template += "Không để sót bất kỳ chữ Hán nào; tên riêng và thuật ngữ xử lý theo ngữ cảnh, bộ nhớ và YÊU CẦU RIÊNG " +
                (to === "vi" ? "(dùng Hán Việt chuẩn cho tên riêng chưa có quy ước; còn lại theo quy ước đã chọn, nhất quán ở mọi nơi). " : "(phiên âm theo quy ước phổ biến của " + targetLanguage + "). ");
        } else {
            template += "Không để sót câu hoặc cụm từ nào bằng ngôn ngữ gốc. ";
        }
        template += "Không chèn nguyên văn hoặc chú thích trong ngoặc.";
    }
    return String(template).replace(/\n{3,}/g, "\n\n").trim();
}

function loadTranslationStylePrompt(style) {
    var selected = String(style || "do-thi");
    return readLibraryPrompt(TRANSLATION_PROMPT_SCOPE, TRANSLATION_PROMPT_TABLE, selected, translationDefaultStyleDefinitions());
}

function resolveEffectiveBypassPrompt(bookId) {
    if (!readBoolean("enable_bypass_prompt", true)) return "";
    if (bookId) {
        var bookChoice = String(readConfig(translationBypassPromptConfigKey(bookId), "default") || "default").trim();
        if (bookChoice === "none") return "";
        if (bookChoice !== "default") {
            return readLibraryPrompt(BYPASS_PROMPT_SCOPE, BYPASS_PROMPT_TABLE, bookChoice, translationDefaultBypassPrompts());
        }
    }
    return readLibraryPrompt(BYPASS_PROMPT_SCOPE, BYPASS_PROMPT_TABLE, "english-literary-bypass", translationDefaultBypassPrompts());
}

function applyGeminiThinking(request, endpoint) {
    var level = readConfig("thinking_level", "low");
    var valid = { minimal: true, low: true, medium: true, high: true };
    if (!valid[level]) return request;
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
    if (data && data.promptFeedback && data.promptFeedback.blockReason) return String(data.promptFeedback.blockReason);
    if (data && data.candidates && data.candidates.length > 0 && data.candidates[0].finishReason) return String(data.candidates[0].finishReason);
    return "";
}

function maskApiKey(apiKey, keyIndex) {
    var key = String(apiKey || "").trim();
    var idx = (typeof keyIndex === "number" && keyIndex >= 0) ? ("Key #" + (keyIndex + 1)) : "Key";
    if (!key) return idx;
    var tail = key.length > 8 ? key.slice(-4) : "";
    return tail ? idx + " (…" + tail + ")" : idx;
}

function readApiError(response) {
    var errorText = "";
    try { errorText = response ? response.text() : ""; } catch (eRead) {}
    var errorData = null;
    try { errorData = JSON.parse(errorText); } catch (e) {}
    var status = response ? response.status : 0;
    var statusLabel = "HTTP " + status;
    if (status === 503) statusLabel += " (Service Unavailable - quá tải)";
    else if (status === 500) statusLabel += " (Internal Error)";
    else if (status === 429) statusLabel += " (Hết quota / Rate limit)";
    else if (status === 403) statusLabel += " (Bị từ chối / Project bị khóa)";
    else if (status === 401) statusLabel += " (API key không hợp lệ)";
    var message = errorData && errorData.error && errorData.error.message ? oneLine(errorData.error.message) : "";
    return message ? (statusLabel + ": " + message) : statusLabel;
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

function readBoolean(key, fallback) {
    return readConfig(key, fallback ? "true" : "false") === "true";
}

function readNumber(key, fallback, min, max) {
    var value = parseFloat(readConfig(key, String(fallback)));
    if (isNaN(value)) value = fallback;
    if (value < min) value = min;
    if (value > max) value = max;
    return value;
}

function stripCodeFence(text) {
    var value = String(text || "").trim();
    var match = value.match(/^```[^\n]*\n([\s\S]*?)\n```$/);
    return match ? match[1] : value;
}

function dbgLog(msg) {
    try {
        if (readConfig("enable_debug_log", "false") !== "true") return;
        var line = new Date().toISOString() + " [" + (translationDebugRunId || "NO-RUN") + "] " + String(msg || "");
        debugLogAppend(line);
    } catch (e) {}
}
