load('prompts.js');
load('endpoints.js');
load('safety.js');
load('debug-log.js');

var ANALYSIS_TABLE = "translation_memory";
var ANALYSIS_SCOPE = "";
var ANALYSIS_MAX_CHAPTERS = 30;
var ANALYSIS_BLOCK_LENGTH = 24000;
var ANALYSIS_MAX_MEMORY_ROWS = 2000;

function execute() {
    var info;
    try { info = localBook.getInfo(); } catch (e) { return Response.error("Không lấy được thông tin truyện: " + String(e)); }
    if (!info || !info.id) return Response.error("Action này chỉ dùng khi mở cài đặt từ một truyện.");

    var provider = getActiveProvider();
    var apiKeys = resolveProviderApiKeys(provider.id);
    if (apiKeys.length === 0) return Response.error("Vui lòng thêm API key cho [" + provider.name + "]");

    var chapterLimit = Math.min(ANALYSIS_MAX_CHAPTERS, Math.max(1, parseInt(readConfigVal("memory_analysis_chapters", "5"), 10) || 5));
    var chapters = collectChaptersFromCurrent(info, chapterLimit);
    if (chapters.length === 0) return Response.error("Không tìm thấy nội dung chương gốc đã lưu từ chương đang đọc trở đi.");

    var bookId = String(info.id);
    var memory = loadBookMemoryMap(bookId);
    var languages = translationRecalledLanguages(bookId);
    var filterMode = readConfigVal(NAME_FILTER_ADDRESS_MODE_KEY, "strict");
    var analysisModel = resolveSelectedAnalysisModel(provider);
    var rawTemp = parseFloat(readConfigVal(MEMORY_ANALYSIS_TEMP_KEY, String(ANALYSIS_DEFAULT_TEMPERATURE)));
    var temperature = isNaN(rawTemp) ? ANALYSIS_DEFAULT_TEMPERATURE : Math.min(2, Math.max(0, rawTemp));

    var changedRows = 0;
    var analyzedBlocks = 0;

    for (var c = 0; c < chapters.length; c++) {
        var chap = chapters[c];
        var blocks = splitTextBlocks(chap.text, ANALYSIS_BLOCK_LENGTH);
        for (var b = 0; b < blocks.length; b++) {
            var block = blocks[b];
            var existingContext = buildExistingMemorySummary(memory, block);
            var sysPrompt = translationRenderAnalysisPrompt(
                readConfigVal(MEMORY_ANALYSIS_PROMPT_KEY, ""),
                translationLanguageName(languages.from),
                translationLanguageName(languages.to),
                ANALYSIS_MAX_ENTITIES,
                filterMode
            );
            if (existingContext) {
                sysPrompt += "\n\nBỘ NHỚ HIỆN TẠI (KHÔNG lặp lại các mục đã đầy đủ ở đây):\n" + existingContext;
            }

            var userPrompt = "CHƯƠNG: " + chap.title + " (Phần " + (b + 1) + "/" + blocks.length + ")\n\nNỘI DUNG:\n" + block;
            var res = callAnalysisApi(provider, analysisModel, apiKeys, sysPrompt, userPrompt, temperature);
            if (res.error) {
                return Response.error("Dừng ở chương " + chap.position + ": " + res.error);
            }
            changedRows += mergeAnalyzedEntities(bookId, memory, res.entities, block, chap.position);
            analyzedBlocks++;
        }
    }

    return Response.success(
        "Đã phân tích " + chapters.length + " chương (" + analyzedBlocks + " phần) bằng [" +
        provider.name + " / " + analysisModel + "], chế độ xưng hô [" + filterMode + "], cập nhật " + changedRows + " mục."
    );
}

function callAnalysisApi(provider, model, apiKeys, sysPrompt, userPrompt, temperature) {
    var baseUrl = getProviderBaseUrl(provider.id);
    var lastError = "";

    for (var i = 0; i < apiKeys.length; i++) {
        var key = apiKeys[i];
        var response = null;

        if (provider.protocol === "gemini") {
            var endpoint = baseUrl + "/" + encodeURIComponent(model) + ":generateContent";
            var req = {
                systemInstruction: { parts: [{ text: sysPrompt }] },
                contents: [{ role: "user", parts: [{ text: userPrompt }] }],
                generationConfig: {
                    temperature: temperature,
                    maxOutputTokens: 8192,
                    responseMimeType: "application/json"
                }
            };
            applyGeminiSafetySettings(req);
            response = fetch(endpoint, {
                method: "POST",
                headers: { "Content-Type": "application/json", "x-goog-api-key": key },
                body: JSON.stringify(req),
                timeout: 120000
            });
        } else {
            response = fetch(baseUrl + "/chat/completions", {
                method: "POST",
                headers: { "Content-Type": "application/json", "Authorization": "Bearer " + key },
                body: JSON.stringify({
                    model: model,
                    messages: [
                        { role: "system", content: sysPrompt },
                        { role: "user", content: userPrompt }
                    ],
                    temperature: temperature,
                    max_tokens: 4096,
                    response_format: { type: "json_object" }
                }),
                timeout: 120000
            });
        }

        if (!response || !response.ok) {
            var st = response ? response.status : 0;
            lastError = "HTTP " + st;
            if (st === 429) translationReportApiKeyStatus(key, "quota", lastError);
            else if (st === 401) translationReportApiKeyStatus(key, "invalid", lastError);
            if (st === 401 || st === 403 || st === 429 || st === 503) continue;
            return { entities: [], error: lastError };
        }

        translationReportApiKeyStatus(key, "ok");
        try {
            var data = JSON.parse(response.text());
            var raw = provider.protocol === "gemini"
                ? ((data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts) || []).map(function (p) { return p.thought ? "" : (p.text || ""); }).join("")
                : (data.choices && data.choices[0] && data.choices[0].message ? data.choices[0].message.content : "");
            raw = String(raw || "").trim().replace(/^```[^\n]*\n([\s\S]*?)\n```$/, "$1");
            var parsed = JSON.parse(raw);
            var list = Array.isArray(parsed) ? parsed : (parsed.entities || parsed.items || parsed.memory || []);
            return { entities: Array.isArray(list) ? list : [], error: "" };
        } catch (e) {
            lastError = "Lỗi JSON từ model: " + String(e);
        }
    }
    return { entities: [], error: lastError || "Không có key khả dụng" };
}

function collectChaptersFromCurrent(info, limit) {
    var toc = [];
    try { toc = localBook.getTableOfContent() || []; } catch (e) {}
    toc.sort(function (a, b) { return Number(a.position || 0) - Number(b.position || 0); });

    var startPos = parseInt(info.lastReadChapterIndex, 10);
    if (isNaN(startPos) || startPos < 0) startPos = 0;

    var out = [];
    for (var i = 0; i < toc.length && out.length < limit; i++) {
        var pos = Number(toc[i].position);
        if (isNaN(pos) || pos < startPos) continue;
        var chap = null;
        try { chap = localBook.getChapterContent(pos); } catch (e2) {}
        if (!chap || !chap.content) continue;
        var raw = chap.content.raw || chap.content[""] || "";
        var clean = Html.parse(String(raw)).text().trim();
        if (!clean) continue;
        var title = (toc[i].title && (toc[i].title.raw || toc[i].title[""])) || ("Chương " + pos);
        out.push({ position: pos, title: String(title), text: clean });
    }
    return out;
}

function splitTextBlocks(text, maxLen) {
    var blocks = [];
    var rem = String(text || "").trim();
    while (rem.length > maxLen) {
        var cut = rem.lastIndexOf("\n", maxLen);
        if (cut < maxLen * 0.5) cut = maxLen;
        blocks.push(rem.substring(0, cut).trim());
        rem = rem.substring(cut).trim();
    }
    if (rem) blocks.push(rem);
    return blocks;
}

function loadBookMemoryMap(bookId) {
    var map = {};
    try {
        var total = localDatabase.count(ANALYSIS_SCOPE, bookId);
        var rows = localDatabase.list(ANALYSIS_SCOPE, bookId, 0, Math.min(total, ANALYSIS_MAX_MEMORY_ROWS));
        for (var i = 0; rows && i < rows.length; i++) {
            var k = String(rows[i].key || "").trim();
            if (!k) continue;
            try { map[k] = JSON.parse(String(rows[i].value || "")); }
            catch (e) { map[k] = { target: String(rows[i].value || ""), kind: "term" }; }
        }
    } catch (e2) {}
    return map;
}

function buildExistingMemorySummary(memory, blockText) {
    var lines = [];
    for (var src in memory) {
        if (!memory.hasOwnProperty(src)) continue;
        if (blockText.indexOf(src) < 0) continue;
        var item = memory[src];
        lines.push("- " + src + " => " + (item.target || "") + " [" + (item.kind || "term") + "]" +
            (item.aliases && item.aliases.length ? " (aliases: " + item.aliases.join(", ") + ")" : "") +
            (item.role ? " — " + item.role : ""));
    }
    return lines.join("\n");
}

function mergeAnalyzedEntities(bookId, memory, entities, text, position) {
    var records = [];
    for (var i = 0; i < entities.length; i++) {
        var ent = entities[i];
        if (!ent || !ent.source || !ent.target) continue;
        var src = String(ent.source).trim();
        var tgt = String(ent.target).trim();
        if (!src || !tgt || text.indexOf(src) < 0) continue;

        var old = memory[src] || {};
        var aliases = Array.isArray(old.aliases) ? old.aliases.slice(0) : [];
        if (Array.isArray(ent.aliases)) {
            for (var a = 0; a < ent.aliases.length; a++) {
                var al = String(ent.aliases[a] || "").trim();
                if (al && al !== src && aliases.indexOf(al) < 0) aliases.push(al);
            }
        }
        var chapters = Array.isArray(old.chapters) ? old.chapters.slice(0) : [];
        if (chapters.indexOf(position) < 0) chapters.push(position);

        var merged = {
            target: old.target || tgt,
            kind: old.kind || ent.kind || "term",
            gender: (old.gender && old.gender !== "unknown") ? old.gender : (ent.gender || "unknown"),
            role: old.role || String(ent.role || "").trim(),
            aliases: aliases.slice(0, 20),
            aliasTargets: old.aliasTargets || ent.aliasTargets || {},
            relationships: old.relationships || ent.relationships || [],
            note: old.note || String(ent.note || "").trim(),
            chapters: chapters.slice(-30),
            updatedAt: Date.now()
        };

        memory[src] = merged;
        records.push({ key: src, value: JSON.stringify(merged) });
    }
    if (records.length === 0) return 0;
    try { return Number(localDatabase.upsertAll(ANALYSIS_SCOPE, bookId, records)) || 0; } catch (e) { return 0; }
}

function resolveSelectedAnalysisModel(provider) {
    var saved = readConfigVal(MEMORY_ANALYSIS_MODEL_KEY, provider.defaultModel);
    var models = getProviderModels(provider.id);
    for (var i = 0; i < models.length; i++) {
        if (models[i].id === saved) return saved;
    }
    return provider.defaultModel;
}

function readConfigVal(key, fallback) {
    try {
        var v = localConfig.getItem(translationConfigKey(key));
        return (v === null || v === undefined || v === "") ? fallback : String(v);
    } catch (e) { return fallback; }
}