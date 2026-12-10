load('baidu.js');
load('prompts.js');
load('endpoints.js');
load('safety.js');
load('debug-log.js');

var TRANSLATION_MEMORY_SCOPE = "";
var MAX_MEMORY_ROWS = 2000;
var MAX_MEMORY_MATCHES = 80;
var MAX_LEARNED_ITEMS = 20;
var translationDebugRunId = "";

function execute(text, from, to, source, model, style) {
    text = text || "";
    from = from || "auto";
    to = to || "";
    source = source || "";

    if (!text) return Response.success("");
    if (!to) return Response.error("Chưa chọn ngôn ngữ đích");

    var provider = getActiveProvider();
    var apiKeys = resolveProviderApiKeys(provider.id);
    if (apiKeys.length === 0) {
        return Response.error("Vui lòng thêm API key cho [" + provider.name + "] trong cài đặt extension");
    }

    model = normalizeModelForProvider(model, provider);
    translationDebugRunId = "T" + Date.now().toString(36);

    if (!shouldUseAiForSource(source)) {
        var fallback = translateWithFallback(text, from, to, source);
        if (fallback.text) return Response.success(fallback.text);
    }

    var bookId = getCurrentBookId();
    var resolvedStyle = translationResolveStyle(style);
    var temperature = resolveTranslationTemperature(bookId, resolvedStyle);
    var maxOutputTokens = Math.round(readNumber("max_output_tokens", 16384, 256, 65536));

    // Giải quyết các module cấu hình theo truyện (tự lấy mặc định theo thể loại nếu truyện chưa chỉnh tay)
    var addressId = resolveEffectiveBookSetting(bookId, "address", resolvedStyle);
    var writingId = resolveEffectiveBookSetting(bookId, "writing", resolvedStyle);
    var toneId = resolveEffectiveBookSetting(bookId, "tone", resolvedStyle);

    var genrePrompt = readLibraryPrompt(TRANSLATION_PROMPT_SCOPE, TRANSLATION_PROMPT_TABLE, resolvedStyle, translationDefaultStyleDefinitions());
    var writingPrompt = readLibraryPrompt(WRITING_PROMPT_SCOPE, WRITING_PROMPT_TABLE, writingId, translationDefaultWritingDefinitions());
    var tonePrompt = readLibraryPrompt(TONE_PROMPT_SCOPE, TONE_PROMPT_TABLE, toneId, translationDefaultToneDefinitions());
    var addressPrompt = readLibraryPrompt(ADDRESS_PROMPT_SCOPE, ADDRESS_PROMPT_TABLE, addressId, translationDefaultAddressPrompts());
    var customInstruction = bookId ? String(readConfig(translationBookPromptConfigKey(bookId), "") || "").trim() : "";

    // 1. Từ điển Name lọc trước (localBook.getNames) - công tắc trong menu Lọc Name, mặc định bật
    var nameFilterPrompt = buildBookNameFilterPrompt(text, from, to, source);

    // 2. Bộ nhớ dịch tự học (localDatabase) - tách biệt hoàn toàn với lọc Name
    var memoryContext = loadTranslationMemory(bookId, text, from, to, source);
    var learnMemory = memoryContext.enabled && readBoolean("auto_translation_memory", true);

    // 3. Bypass từ nhạy cảm tiếng Anh - đặt ở USER cùng raw
    var bypassPrompt = resolveEffectiveBypassPrompt(bookId);

    var systemInstruction = buildSystemInstruction({
        from: from,
        to: to,
        source: source,
        genrePrompt: genrePrompt,
        writingPrompt: writingPrompt,
        tonePrompt: tonePrompt,
        addressPrompt: addressPrompt,
        customInstruction: customInstruction,
        nameFilterPrompt: nameFilterPrompt,
        memoryPrompt: memoryContext.prompt
    });

    var result = callProviderApi(provider, model, apiKeys, systemInstruction, text, temperature, maxOutputTokens, bypassPrompt, false);
    if (result.error) {
        dbgLog("ERROR " + result.error);
        return Response.error(result.error);
    }

    var finalText = result.text;

    if (translationIsUntranslated(finalText, text, from, to)) {
        var retrySys = systemInstruction + "\n\nNHIỆM VỤ THỬ LẠI: Bản trước chưa dịch đầy đủ. Hãy dịch toàn bộ sang " + translationLanguageName(to) + ".";
        var retry = callProviderApi(provider, model, apiKeys, retrySys, text, temperature, maxOutputTokens, bypassPrompt, false);
        if (!retry.error && retry.text) finalText = retry.text;
        learnMemory = false;
    }

    // Tự động học bộ nhớ dịch (nếu bật)
    if (learnMemory && source === "chapterContent") {
        var analysisModel = resolveAnalysisModelForProvider(provider, model);
        var learnedItems = extractTranslationMemory(
            provider, analysisModel, apiKeys, apiKeys[result.keyIndex],
            text, finalText, from, to, memoryContext.prompt
        );
        persistTranslationMemory(memoryContext, text, learnedItems);
    }

    return Response.success(finalText);
}

// ============================================================================
// GỌI API THỐNG NHẤT CHO GEMINI & OPENAI-COMPATIBLE
// ============================================================================
function callProviderApi(provider, model, apiKeys, systemInstruction, rawText, temperature, maxOutputTokens, bypassPrompt, jsonMode) {
    var baseUrl = getProviderBaseUrl(provider.id);
    var userContent = bypassPrompt ? (bypassPrompt + "\n\n---\n\n" + rawText) : rawText;
    var lastError = "";

    for (var keyIndex = 0; keyIndex < apiKeys.length; keyIndex++) {
        var apiKey = apiKeys[keyIndex];
        var response = null;

        if (provider.protocol === "gemini") {
            var endpoint = baseUrl + "/" + encodeURIComponent(model) + ":generateContent";
            var reqBody = {
                systemInstruction: { parts: [{ text: systemInstruction }] },
                contents: [{ role: "user", parts: [{ text: userContent }] }],
                generationConfig: {
                    temperature: temperature,
                    maxOutputTokens: maxOutputTokens
                }
            };
            if (jsonMode) reqBody.generationConfig.responseMimeType = "application/json";
            applyGeminiSafetySettings(reqBody);
            applyGeminiThinking(reqBody, endpoint);

            response = fetchWithRetry(endpoint, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "x-goog-api-key": apiKey
                },
                body: JSON.stringify(reqBody),
                timeout: 120000
            });
        } else {
            // Giao thức OpenAI-compatible (OpenAI, OpenRouter, Cloudflare Workers AI, DeepSeek...)
            var chatUrl = baseUrl + "/chat/completions";
            var oaiBody = {
                model: model,
                messages: [
                    { role: "system", content: systemInstruction },
                    { role: "user", content: userContent }
                ],
                temperature: temperature,
                max_tokens: maxOutputTokens
            };
            if (jsonMode) oaiBody.response_format = { type: "json_object" };

            response = fetchWithRetry(chatUrl, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "Authorization": "Bearer " + apiKey
                },
                body: JSON.stringify(oaiBody),
                timeout: 120000
            });
        }

        if (!response || !response.ok) {
            var status = response ? response.status : 0;
            lastError = "[" + provider.name + " HTTP " + status + "] " + (response ? response.text().substring(0, 200) : "Lỗi kết nối");
            if (status === 429) translationReportApiKeyStatus(apiKey, "quota", lastError);
            else if (status === 401) translationReportApiKeyStatus(apiKey, "invalid", lastError);
            if (status === 401 || status === 403 || status === 429 || status === 503) continue;
            return { text: "", keyIndex: keyIndex, error: lastError };
        }

        translationReportApiKeyStatus(apiKey, "ok");
        try {
            var data = JSON.parse(response.text());
            var outText = provider.protocol === "gemini"
                ? extractGeminiText(data)
                : extractOpenAiText(data);
            outText = stripCodeFence(outText).trim();
            if (!outText) {
                lastError = "Model không trả về nội dung dịch";
                continue;
            }
            return { text: outText, keyIndex: keyIndex, error: "" };
        } catch (parseErr) {
            lastError = "Lỗi phân tích phản hồi JSON từ API: " + String(parseErr);
        }
    }

    return { text: "", keyIndex: -1, error: lastError || "Không có API key khả dụng" };
}

function fetchWithRetry(url, options) {
    var res = fetch(url, options);
    // Exponential backoff nhẹ (1s -> 2s) khi gặp 503/500
    var delays = [1000, 2000];
    for (var i = 0; i < delays.length && res && (res.status === 500 || res.status === 503); i++) {
        sleep(delays[i]);
        res = fetch(url, options);
    }
    return res;
}

function extractGeminiText(data) {
    if (!data || !data.candidates || !data.candidates.length) return "";
    var parts = (data.candidates[0].content && data.candidates[0].content.parts) || [];
    var out = "";
    var fallback = "";
    for (var i = 0; i < parts.length; i++) {
        if (!parts[i] || !parts[i].text) continue;
        fallback += String(parts[i].text);
        if (!parts[i].thought) out += String(parts[i].text);
    }
    return out || fallback;
}

function extractOpenAiText(data) {
    if (!data || !data.choices || !data.choices.length) return "";
    var msg = data.choices[0].message;
    return msg && msg.content ? String(msg.content) : "";
}

// ============================================================================
// GHÉP SYSTEM PROMPT & TỪ ĐIỂN LỌC NAME
// ============================================================================
function buildSystemInstruction(opts) {
    var sourcePrompt = "";
    if (opts.source === "chapterContent") sourcePrompt = "YÊU CẦU LOẠI NỘI DUNG: Dịch trọn vẹn chương truyện thành văn xuôi mạch lạc.";
    else if (opts.source === "tableOfContent") sourcePrompt = "YÊU CẦU LOẠI NỘI DUNG: Giữ nguyên số chương, dịch tiêu đề ngắn gọn.";
    else if (opts.source === "detail") sourcePrompt = "YÊU CẦU LOẠI NỘI DUNG: Giữ nguyên cấu trúc HTML và các nhãn thông tin.";
    else if (opts.source === "discovery") sourcePrompt = "YÊU CẦU LOẠI NỘI DUNG: Dịch súc tích tiêu đề, thẻ và mô tả.";

    var template = readConfig("system_prompt", translationDefaultSystemPrompt());
    var map = {
        source_language: translationLanguageName(opts.from),
        target_language: translationLanguageName(opts.to),
        genre_prompt: opts.genrePrompt ? "\n\n" + opts.genrePrompt : "",
        writing_prompt: opts.writingPrompt ? "\n\n" + opts.writingPrompt : "",
        tone_prompt: opts.tonePrompt ? "\n\n" + opts.tonePrompt : "",
        address_prompt: opts.addressPrompt ? "\n\n" + opts.addressPrompt : "",
        source_prompt: sourcePrompt ? "\n\n" + sourcePrompt : "",
        custom_instruction: opts.customInstruction ? "\n\nYÊU CẦU RIÊNG CỦA TRUYỆN:\n" + opts.customInstruction : "",
        name_filter_prompt: opts.nameFilterPrompt ? "\n\n" + opts.nameFilterPrompt : "",
        memory_prompt: opts.memoryPrompt ? "\n\n" + opts.memoryPrompt : ""
    };

    for (var k in map) {
        if (map.hasOwnProperty(k)) {
            template = template.split("{" + k + "}").join(map[k]);
        }
    }
    return String(template).replace(/\n{3,}/g, "\n\n").trim();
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
        if (text.indexOf(src) >= 0) {
            matched.push({ src: src, dst: dst });
        }
    }
    if (matched.length === 0) return "";

    matched.sort(function (a, b) { return b.src.length - a.src.length; });
    var lines = [];
    for (var i = 0; i < matched.length && i < 120; i++) {
        lines.push("- " + matched[i].src + " => " + matched[i].dst);
    }
    return "TỪ ĐIỂN NAME LỌC TRƯỚC CỦA TRUYỆN (Bắt buộc dùng đúng tên đã định):\n" + lines.join("\n");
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

// ============================================================================
// BỘ NHỚ DỊCH TỰ HỌC (Tách riêng với từ điển Name lọc trước)
// ============================================================================
function loadTranslationMemory(bookId, text, from, to, source) {
    var ctx = { enabled: false, bookId: bookId, prompt: "", existing: {}, existingValues: {}, chinese: translationIsChineseSource(text, from), to: to };
    if (!bookId || source !== "chapterContent" || !readBoolean("use_translation_memory", true)) return ctx;

    ctx.enabled = true;
    translationRememberLanguages(bookId, from, to);
    var lines = [];
    try {
        var total = localDatabase.count(TRANSLATION_MEMORY_SCOPE, bookId);
        var rows = localDatabase.list(TRANSLATION_MEMORY_SCOPE, bookId, 0, Math.min(total, MAX_MEMORY_ROWS));
        for (var i = 0; rows && i < rows.length; i++) {
            var k = String(rows[i].key || "").trim();
            if (!k) continue;
            ctx.existing[k] = true;
            var obj = null;
            try { obj = JSON.parse(String(rows[i].value || "")); } catch (e) {}
            if (!obj || !obj.target) obj = { target: String(rows[i].value || ""), kind: "term" };
            ctx.existingValues[k] = obj;

            var matched = text.indexOf(k) >= 0;
            var aliases = Array.isArray(obj.aliases) ? obj.aliases : [];
            for (var a = 0; !matched && a < aliases.length; a++) {
                if (aliases[a] && text.indexOf(String(aliases[a])) >= 0) matched = true;
            }
            if (!matched) continue;

            var line = "- " + k;
            if (aliases.length > 0) line += " (bí danh: " + aliases.join(", ") + ")";
            line += " => " + obj.target + " [" + (obj.kind || "term") + "]";
            if (obj.gender && obj.gender !== "unknown") line += " (" + obj.gender + ")";
            if (obj.role) line += " — " + obj.role;
            if (obj.note) line += "; " + obj.note;
            lines.push(line);
            if (lines.length >= MAX_MEMORY_MATCHES) break;
        }
    } catch (e2) {}

    if (lines.length > 0) {
        ctx.prompt = "BỘ NHỚ DỊCH ĐÃ HỌC CỦA TRUYỆN:\n" + lines.join("\n");
    }
    return ctx;
}

function extractTranslationMemory(provider, analysisModel, apiKeys, preferredKey, original, translated, from, to, currentMemoryPrompt) {
    var filterMode = readConfig(NAME_FILTER_ADDRESS_MODE_KEY, "strict");
    var template = readConfig(MEMORY_ANALYSIS_PROMPT_KEY, "");
    var sysPrompt = translationRenderAnalysisPrompt(
        template,
        translationLanguageName(from),
        translationLanguageName(to),
        MAX_LEARNED_ITEMS,
        filterMode
    );
    if (currentMemoryPrompt) {
        sysPrompt += "\n\n" + currentMemoryPrompt;
    }

    var keys = preferredKey ? [preferredKey].concat(apiKeys.filter(function (k) { return k !== preferredKey; })) : apiKeys;
    var userPayload = "NGUYÊN VĂN:\n" + original + "\n\nBẢN DỊCH:\n" + translated;
    var res = callProviderApi(provider, analysisModel, keys, sysPrompt, userPayload, 0, 2048, "", true);
    if (res.error || !res.text) return [];

    try {
        var parsed = JSON.parse(stripCodeFence(res.text));
        if (parsed && Array.isArray(parsed.entities)) return parsed.entities;
        if (parsed && Array.isArray(parsed.memory)) return parsed.memory;
    } catch (e) {}
    return [];
}

function persistTranslationMemory(ctx, originalText, items) {
    if (!ctx.bookId || !Array.isArray(items) || items.length === 0) return;
    var records = [];
    for (var i = 0; i < items.length && records.length < MAX_LEARNED_ITEMS; i++) {
        var it = items[i];
        if (!it || !it.source || !it.target) continue;
        var src = String(it.source).trim();
        var tgt = String(it.target).trim();
        if (!src || !tgt || !translationIsMemoryTerm(src, tgt, originalText, ctx.chinese)) continue;

        var old = ctx.existingValues[src] || {};
        var mergedAliases = Array.isArray(old.aliases) ? old.aliases.slice(0) : [];
        if (Array.isArray(it.aliases)) {
            for (var a = 0; a < it.aliases.length; a++) {
                var al = String(it.aliases[a] || "").trim();
                if (al && al !== src && mergedAliases.indexOf(al) < 0) mergedAliases.push(al);
            }
        }

        var merged = {
            target: old.target || tgt,
            kind: old.kind || it.kind || "term",
            gender: (old.gender && old.gender !== "unknown") ? old.gender : (it.gender || "unknown"),
            role: old.role || String(it.role || "").trim(),
            aliases: mergedAliases.slice(0, 20),
            aliasTargets: old.aliasTargets || it.aliasTargets || {},
            note: old.note || String(it.note || "").trim(),
            updatedAt: Date.now()
        };

        // Bỏ qua nếu không có gì mới so với bản ghi đã tồn tại
        if (ctx.existing[src] && JSON.stringify({
            target: old.target, kind: old.kind, gender: old.gender, role: old.role, aliases: old.aliases, note: old.note
        }) === JSON.stringify({
            target: merged.target, kind: merged.kind, gender: merged.gender, role: merged.role, aliases: merged.aliases, note: merged.note
        })) {
            continue;
        }

        records.push({ key: src, value: JSON.stringify(merged) });
        ctx.existing[src] = true;
        ctx.existingValues[src] = merged;
    }

    if (records.length > 0) {
        try { localDatabase.upsertAll(TRANSLATION_MEMORY_SCOPE, ctx.bookId, records); } catch (e) {}
    }
}

// ============================================================================
// TIỆN ÍCH CẤU HÌNH & MODEL
// ============================================================================
function getCurrentBookId() {
    try {
        var info = localBook.getInfo();
        return info && info.id ? String(info.id) : "";
    } catch (e) { return ""; }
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
        return currentTranslationModel;
    }
    var saved = readConfig(MEMORY_ANALYSIS_MODEL_KEY, provider.defaultModel);
    return normalizeModelForProvider(saved, provider);
}

function resolveTranslationTemperature(bookId, styleId) {
    var baseTemp = readNumber("temperature", 0.25, 0, 2);
    if (bookId && readBoolean(translationBookAutoTempConfigKey(bookId), false)) {
        var eff = translationEffectiveGenreTemperature(styleId, baseTemp);
        if (eff.source !== "base") return eff.value;
    }
    return baseTemp;
}

function shouldUseAiForSource(source) {
    if (source === "tableOfContent") return readBoolean("translate_table_of_content", false);
    if (source === "detail") return readBoolean("translate_detail", false);
    if (source === "discovery") return readBoolean("translate_discovery", false);
    return true;
}

function translateWithFallback(text, from, to, source) {
    if (readBoolean("use_qt_fallback", true) && to === "vi" && translationIsChineseSource(text, from)) {
        try {
            var qt = Qt.translate(text, "vi", { chapter_name: source === "tableOfContent", first_capitalize: true });
            if (qt && qt.translateText) return { text: String(qt.translateText).trim() };
        } catch (e) {}
    }
    var bd = baiduTranslateText(text, from, to);
    return { text: bd && bd.text ? bd.text : "" };
}

function applyGeminiThinking(request, endpoint) {
    var level = readConfig("thinking_level", "low");
    var valid = { minimal: true, low: true, medium: true, high: true };
    if (!valid[level]) return;
    if (/\/models\/gemma-/.test(String(endpoint || ""))) {
        level = level === "high" ? "high" : "minimal";
    } else if (!/\/models\/gemini-[3-9]/.test(String(endpoint || ""))) {
        return;
    }
    request.generationConfig = request.generationConfig || {};
    request.generationConfig.thinkingConfig = { thinkingLevel: level };
}

function stripCodeFence(text) {
    var value = String(text || "").trim();
    var match = value.match(/^```[^\n]*\n([\s\S]*?)\n```$/);
    return match ? match[1] : value;
}

function readConfig(key, fallback) {
    try {
        var v = localConfig.getItem(translationConfigKey(key));
        return (v === null || v === undefined || v === "") ? fallback : String(v);
    } catch (e) { return fallback; }
}

function readBoolean(key, fallback) {
    return readConfig(key, fallback ? "true" : "false") === "true";
}

function readNumber(key, fallback, min, max) {
    var v = parseFloat(readConfig(key, String(fallback)));
    if (isNaN(v)) v = fallback;
    return Math.min(max, Math.max(min, v));
}

function dbgLog(msg) {
    try {
        if (readConfig("enable_debug_log", "false") !== "true") return;
        debugLogAppend(new Date().toISOString() + " [" + translationDebugRunId + "] " + String(msg || ""));
    } catch (e) {}
}