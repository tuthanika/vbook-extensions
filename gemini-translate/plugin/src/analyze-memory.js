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

var ANALYSIS_API_BASE = "https://generativelanguage.googleapis.com/v1beta/models/";
var ANALYSIS_TABLE = "translation_memory";
var ANALYSIS_SCOPE = "";   // empty scope; table = bookId so config.js can display per-book
var ANALYSIS_MAX_CHAPTERS = 30;
var ANALYSIS_BLOCK_LENGTH = 24000;
// Chapters are saved in a run from the one being read: past this many missing ones the rest of
// the book isn't looked through (each miss is a few database reads, for thousands of chapters).
var ANALYSIS_MAX_MISSING = 50;
var ANALYSIS_TIMEOUT = 90000;
var ANALYSIS_QUOTA_WAIT = 20000;
var ANALYSIS_MAX_QUOTA_WAITS = 3;
var ANALYSIS_MAX_MEMORY_ROWS = 2000;
var ANALYSIS_MAX_CONTEXT_ROWS = 80;

function execute() {
    var info;
    try {
        info = localBook.getInfo();
    } catch (e) {
        return Response.error("Không lấy được thông tin truyện: " + String(e));
    }
    if (!info || !info.id) {
        return Response.error("Action này chỉ dùng được khi mở cài đặt Gemini-End từ một truyện");
    }

    var apiKeys = analysisReadApiKeys();
    if (apiKeys.length === 0) {
        return Response.error("Vui lòng thêm Gemini API key trong cài đặt extension");
    }

    var chapterLimit = analysisReadInteger("memory_analysis_chapters", 5, 1, ANALYSIS_MAX_CHAPTERS);
    var chapters = analysisCollectChapters(info, chapterLimit);
    if (chapters.length === 0) {
        return Response.error("Không tìm thấy nội dung chương gốc đã lưu từ chương đang đọc trở đi");
    }

    var memory = analysisLoadMemory(String(info.id));
    var languages = translationRecalledLanguages(String(info.id));
    var parallel = analysisReadInteger("memory_analysis_parallel", 2, 1, 4);
    var jobs = [];
    for (var chapterIndex = 0; chapterIndex < chapters.length; chapterIndex++) {
        var blocks = analysisSplitContent(chapters[chapterIndex].text, ANALYSIS_BLOCK_LENGTH);
        for (var blockIndex = 0; blockIndex < blocks.length; blockIndex++) {
            jobs.push({
                chapter: chapters[chapterIndex],
                text: blocks[blockIndex],
                blockIndex: blockIndex,
                blockCount: blocks.length
            });
        }
    }

    var state = { keyIndex: 0, waits: 0, noThinking: false };
    var analyzedBlocks = 0;
    var skippedBlocks = 0;
    var changedRows = 0;
    var traceLogs = [];
    var traceText = function (title) {
        return traceLogs.length > 0 ? "\n\n" + title + ":\n" + traceLogs.slice(-15).join("\n") : "";
    };
    var next = 0;
    while (next < jobs.length) {
        // Phần đầu đi một mình để các phần sau nhận được tên đã chốt. Sau khi phải chờ quota thì gửi từng phần.
        var size = next === 0 || state.waits > 0 ? 1 : parallel;
        var wave = jobs.slice(next, next + size);
        next += wave.length;

        // fetch() gửi ngay, chỉ lúc đọc phản hồi mới chờ, nên cả đợt chạy cùng lúc.
        for (var sendIndex = 0; sendIndex < wave.length; sendIndex++) {
            var sending = wave[sendIndex];
            analysisBuildRequest(sending, analysisBuildMemoryContext(memory, sending.text), languages, state);
            sending.keyIndex = state.keyIndex;
            sending.waits = state.waits;
            analysisSend(sending, apiKeys[sending.keyIndex]);
        }

        // Kết quả nào đã về đều được giữ, kể cả khi phần khác trong đợt bị lỗi.
        var failure = "";
        for (var readIndex = 0; readIndex < wave.length; readIndex++) {
            var job = wave[readIndex];
            var result = analysisReceive(job, apiKeys, state, failure !== "", traceLogs);
            if (result.error) {
                if (!failure) failure = "Phân tích dừng ở chương " + job.chapter.position +
                    " (phần " + (job.blockIndex + 1) + "/" + job.blockCount + "): " + result.error;
                continue;
            }
            if (result.skipped) {
                skippedBlocks++;
                continue;
            }
            changedRows += analysisMergeEntities(
                String(info.id),
                memory,
                result.entities,
                job.text,
                job.chapter.position,
                translationIsChineseSource(job.text, languages.from),
                translationIsChineseLanguage(languages.to),
                analysisIsConvert(job.text, languages)
            );
            analyzedBlocks++;
        }
        if (failure) return Response.error(failure + traceText("Chi tiết quá trình gọi API"));
    }

    if (analyzedBlocks === 0) {
        return Response.error("Gemini không trả về kết quả phân tích dùng được. Hãy thử lại." +
            traceText("Nhật ký API"));
    }
    var message = "Đã phân tích " + chapters.length + " chương (" + analyzedBlocks + " phần" +
        (skippedBlocks > 0 ? ", bỏ qua " + skippedBlocks + " phần lỗi" : "") +
        "), thực hiện " + changedRows + " lượt cập nhật bộ nhớ dịch";
    return Response.success(message + traceText("Nhật ký API"));
}

function analysisIsConvert(text, languages) {
    return languages.to === "vi" && !translationIsChineseSource(text, languages.from) && translationLooksVietnamese(text);
}

function analysisCollectChapters(info, limit) {
    var toc;
    try {
        toc = localBook.getTableOfContent();
    } catch (e) {
        return [];
    }
    if (!Array.isArray(toc) || toc.length === 0) return [];

    toc.sort(function (left, right) {
        return Number(left.position || 0) - Number(right.position || 0);
    });

    var startPosition = parseInt(info.lastReadChapterIndex, 10);
    if (isNaN(startPosition) || startPosition < 0) startPosition = 0;
    var selected = [];
    var seenPositions = {};
    var missing = 0;
    for (var index = 0; index < toc.length && selected.length < limit && missing < ANALYSIS_MAX_MISSING; index++) {
        var tocItem = toc[index];
        var position = Number(tocItem.position);
        if (isNaN(position) || position < startPosition) continue;
        if (String(tocItem.id || "").indexOf("_section_") >= 0) continue;
        if (seenPositions[position]) continue;
        seenPositions[position] = true;
        missing++;

        var content;
        try {
            content = localBook.getChapterContent(position);
        } catch (e2) {
            continue;
        }
        if (!content || !content.content) continue;

        var raw = content.content.raw;
        if (raw === null || raw === undefined) raw = content.content[""];
        if (raw === null || raw === undefined || String(raw).trim() === "") continue;
        var cleaned = analysisCleanContent(String(raw));
        if (!cleaned) continue;

        missing = 0;
        selected.push({
            position: position,
            title: analysisChapterTitle(tocItem.title, position),
            text: cleaned
        });
    }
    return selected;
}

function analysisChapterTitle(value, position) {
    if (value && value.raw) return String(value.raw);
    if (value && value[""]) return String(value[""]);
    if (value) {
        for (var key in value) {
            if (value.hasOwnProperty(key) && value[key]) return String(value[key]);
        }
    }
    return "Chương " + position;
}

function analysisCleanContent(value) {
    var text = String(value || "");
    if (/<[a-z][\s\S]*>/i.test(text)) {
        try {
            text = Html.parse(text).text();
        } catch (e) {}
    }
    return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
}

function analysisSplitContent(text, maxLength) {
    var blocks = [];
    var remaining = String(text || "").trim();
    while (remaining.length > maxLength) {
        var cut = remaining.lastIndexOf("\n\n", maxLength);
        if (cut < Math.floor(maxLength * 0.6)) cut = remaining.lastIndexOf("\n", maxLength);
        if (cut < Math.floor(maxLength * 0.6)) cut = maxLength;
        blocks.push(remaining.substring(0, cut).trim());
        remaining = remaining.substring(cut).trim();
    }
    if (remaining) blocks.push(remaining);
    return blocks;
}

function analysisResolveSettings(sourceName, targetName) {
    var defaultInstruction = translationRenderAnalysisPrompt(
        translationDefaultAnalysisPromptTemplate(),
        sourceName,
        targetName,
        ANALYSIS_MAX_ENTITIES
    );
    var available = translationAvailableModelOptions().ids;
    var model = analysisReadConfig(MEMORY_ANALYSIS_MODEL_KEY, ANALYSIS_DEFAULT_MODEL).trim() || ANALYSIS_DEFAULT_MODEL;
    if (available.length > 0 && available.indexOf(model) < 0) {
        model = ANALYSIS_DEFAULT_MODEL;
    }

    var rawTemp = parseFloat(analysisReadConfig(MEMORY_ANALYSIS_TEMP_KEY, String(ANALYSIS_DEFAULT_TEMPERATURE)));
    var temperature = isNaN(rawTemp) ? ANALYSIS_DEFAULT_TEMPERATURE : Math.min(2, Math.max(0, rawTemp));

    var customPrompt = analysisReadConfig(MEMORY_ANALYSIS_PROMPT_KEY, "").trim();
    var instruction = customPrompt
        ? translationRenderAnalysisPrompt(customPrompt, sourceName, targetName, ANALYSIS_MAX_ENTITIES)
        : defaultInstruction;

    return {
        model: model,
        temperature: temperature,
        instruction: instruction
    };
}

function analysisBuildRequest(job, memoryContext, languages, state) {
    var chapter = job.chapter;
    var text = job.text;
    var chinese = translationIsChineseSource(text, languages.from);
    var convert = analysisIsConvert(text, languages);
    var sourceName = chinese ? translationLanguageName("zh") : translationLanguageName(convert ? "vi" : languages.from);
    var targetName = translationLanguageName(languages.to);
    var settings = analysisResolveSettings(sourceName, targetName);

    var userText = "CHƯƠNG: " + chapter.title + " (vị trí " + chapter.position +
        ", phần " + (job.blockIndex + 1) + "/" + job.blockCount + ")";
    if (memoryContext) userText += "\n\nBỘ NHỚ HIỆN TẠI:\n" + memoryContext;
    userText += "\n\nNỘI DUNG CẦN PHÂN TÍCH:\n" + text;

    var request = {
        systemInstruction: { parts: [{ text: settings.instruction + (convert ? TRANSLATION_CONVERT_MEMORY_NOTE : "") }] },
        contents: [{ role: "user", parts: [{ text: userText }] }],
        generationConfig: {
            temperature: settings.temperature,
            maxOutputTokens: 8192,
            responseMimeType: "application/json"
        }
    };
    applyGeminiSafetySettings(request);
    var endpoint = ANALYSIS_API_BASE + encodeURIComponent(settings.model) + ":generateContent";
    applyAnalysisGeminiThinking(request, endpoint);
    if (state.noThinking) delete request.generationConfig.thinkingConfig;
    job.model = settings.model;
    job.endpoint = endpoint;
    job.request = request;
}

function analysisSend(job, apiKey) {
    job.fetchError = "";
    try {
        job.response = fetch(job.endpoint, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "x-goog-api-key": apiKey
            },
            body: JSON.stringify(job.request),
            timeout: ANALYSIS_TIMEOUT
        });
    } catch (e) {
        job.fetchError = String(e);
        job.response = null;
    }
}

// Chờ phản hồi của một phần; key bị từ chối thì chuyển sang key kế tiếp. lastTry: một phần khác trong đợt đã lỗi
// hẳn nên không gửi thêm request. Trả về { entities, error, skipped }: error dừng cả lượt, skipped chỉ bỏ phần này.
function analysisReceive(job, apiKeys, state, lastTry, traceLogs) {
	// Đổi false sẽ dừng ngay sau khi thử lại x lần, ví dụ đổi 503 thành false nếu lọc dịch lỗi sẽ thử 2 lần rồi dừng
    var retryableStatuses = { 401: true, 402: true, 403: true, 429: true, 500: true, 502: true, 503: true, 529: true };
    var serverErrorRetries = 2;
    var keyIndex = job.keyIndex;
    var attempt = 0;
    var failedKeys = 0;
    var where = "Ch." + job.chapter.position + " (" + (job.blockIndex + 1) + "/" + job.blockCount + ") ";

    while (true) {
        var keyLabel = analysisMaskApiKey(apiKeys[keyIndex], keyIndex);
        var response = job.response;
        var ok = false;
        try {
            ok = !!response && response.ok;
        } catch (eOk) {
            job.fetchError = String(eOk);
            response = null;
        }
        // Lỗi mạng hoặc timeout: dừng, không gửi lại request có thể đã bị tính tiền.
        if (!response) {
            var netError = "[" + keyLabel + "] " + (job.fetchError || "Lỗi kết nối tới Gemini API");
            analysisLog(where + netError, traceLogs);
            return { entities: [], error: netError };
        }

        if (ok) {
            state.keyIndex = keyIndex;
            translationReportApiKeyStatus(apiKeys[keyIndex], "ok");
            return analysisReadAnswer(job, response, where + "[" + keyLabel + "] ", traceLogs);
        }

        if (!lastTry && job.request.generationConfig.thinkingConfig && analysisIsUnsupportedThinkingError(response)) {
            delete job.request.generationConfig.thinkingConfig;
            state.noThinking = true;
            analysisLog(where + "[" + keyLabel + "] model không hỗ trợ thinking -> bỏ qua thinkingConfig", traceLogs);
            analysisSend(job, apiKeys[keyIndex]);
            continue;
        }

        var details = analysisApiError(response);
        var lastError = "[" + keyLabel + "] " + details.message;
        var status = translationReportKeyError(apiKeys[keyIndex], response.status, lastError);
        if (lastTry) return { entities: [], error: lastError };

        if (translationIsServerError(status) && attempt < serverErrorRetries) {
            attempt++;
            analysisLog(where + "[" + keyLabel + "] HTTP " + status + " -> thử lại lần " + attempt + "/" + serverErrorRetries, traceLogs);
            sleep(2000);
            analysisSend(job, apiKeys[keyIndex]);
            continue;
        }

        analysisLog(where + lastError + (retryableStatuses[status] ? " -> chuyển key" : ""), traceLogs);
        if (!retryableStatuses[status]) return { entities: [], error: lastError };

        failedKeys++;
        if (failedKeys >= apiKeys.length) {
            // Giới hạn theo phút sẽ qua, giới hạn theo ngày thì không.
            if (status !== 429 || details.isDaily) return { entities: [], error: lastError };
            // Bị từ chối trước lần chờ mà phần khác trong đợt vừa thực hiện thì chỉ cần gửi lại.
            if (job.waits === state.waits) {
                if (state.waits >= ANALYSIS_MAX_QUOTA_WAITS) return { entities: [], error: lastError };
                state.waits++;
                analysisLog(where + "hết lượt gọi trong phút này, chờ " + ANALYSIS_QUOTA_WAIT / 1000 + " giây", traceLogs);
                sleep(ANALYSIS_QUOTA_WAIT);
            }
            job.waits = state.waits;
            failedKeys = 0;
        }
        keyIndex = (keyIndex + 1) % apiKeys.length;
        attempt = 0;
        analysisSend(job, apiKeys[keyIndex]);
    }
}

function analysisReadAnswer(job, response, where, traceLogs) {
    var data;
    try {
        data = JSON.parse(response.text());
    } catch (e) {
        analysisLog(where + "bỏ qua, Gemini trả về dữ liệu không hợp lệ: " + String(e), traceLogs);
        return { entities: [], error: "", skipped: true };
    }
    var parsed = analysisParseEntities(analysisExtractText(data));
    if (parsed.error) {
        analysisLog(where + "bỏ qua, " + parsed.error, traceLogs);
        return { entities: [], error: "", skipped: true };
    }
    analysisLog(where + "OK (" + job.model + ", +" + parsed.entities.length + " mục)", traceLogs);
    return { entities: parsed.entities, error: "", skipped: false };
}

function analysisParseEntities(value) {
    var text = analysisStripFence(value);
    var data;
    try {
        data = JSON.parse(text);
    } catch (e) {
        var objectMatch = text.match(/\{[\s\S]*\}/);
        try {
            data = objectMatch ? JSON.parse(objectMatch[0]) : null;
        } catch (e2) {
            data = null;
        }
    }
    var entities = null;
    if (Array.isArray(data)) {
        entities = data;
    } else if (data && Array.isArray(data.entities)) {
        entities = data.entities;
    } else if (data && Array.isArray(data.items)) {
        entities = data.items;
    } else if (data && data.result && Array.isArray(data.result.entities)) {
        entities = data.result.entities;
    } else if (data && data.data && Array.isArray(data.data.entities)) {
        entities = data.data.entities;
    }
    if (!entities && data && typeof data === "object") {
        var discovered = [];
        for (var key in data) {
            if (!data.hasOwnProperty(key) || !Array.isArray(data[key])) continue;
            for (var itemIndex = 0; itemIndex < data[key].length; itemIndex++) {
                var item = data[key][itemIndex];
                if (item && (item.source || item.target)) discovered.push(item);
            }
        }
        if (discovered.length > 0) entities = discovered;
        else return { entities: [], error: "" };
    }
    if (!entities) return { entities: [], error: "Gemini trả về JSON không thể phân tích" };
    return { entities: entities.slice(0, ANALYSIS_MAX_ENTITIES), error: "" };
}

function analysisLoadMemory(bookId) {
    var memory = {};
    try {
        var total = localDatabase.count(ANALYSIS_SCOPE, bookId);
        var rows = localDatabase.list(ANALYSIS_SCOPE, bookId, 0, Math.min(total, ANALYSIS_MAX_MEMORY_ROWS));
        for (var index = 0; rows && index < rows.length; index++) {
            var key = analysisOneLine(rows[index].key);
            if (!key) continue;
            memory[key] = analysisParseMemoryValue(rows[index].value);
        }
    } catch (e) {}
    return memory;
}

function analysisParseMemoryValue(value) {
    var raw = String(value || "");
    try {
        var parsed = JSON.parse(raw);
        if (parsed && parsed.target) return parsed;
    } catch (e) {}
    return { target: raw, kind: "term", note: "", aliases: [], addressForms: [], relationships: [], chapters: [] };
}

function analysisBuildMemoryContext(memory, text) {
    var lines = [];
    for (var source in memory) {
        if (!memory.hasOwnProperty(source)) continue;
        var data = memory[source] || {};
        if (data.canonical) continue;
        var aliases = Array.isArray(data.aliases) ? data.aliases : [];
        var addressForms = Array.isArray(data.addressForms) ? data.addressForms : [];
        var isCharacter = String(data.kind || "") === "character";
        var matched = translationTermInText(text, source);
        if (isCharacter) {
            for (var aliasIndex = 0; !matched && aliasIndex < aliases.length; aliasIndex++) {
                if (translationTermInText(text, String(aliases[aliasIndex]))) matched = true;
            }
            for (var addressIndex = 0; !matched && addressIndex < addressForms.length; addressIndex++) {
                if (translationTermInText(text, String(addressForms[addressIndex]))) matched = true;
            }
        }
        if (!matched) continue;

        var line = "- " + source;
        if (isCharacter && aliases.length > 0) {
            var aliasLabels = [];
            var aliasTargets = data.aliasTargets && typeof data.aliasTargets === "object" ? data.aliasTargets : {};
            for (var aliasLabelIndex = 0; aliasLabelIndex < aliases.length; aliasLabelIndex++) {
                var aliasLabel = String(aliases[aliasLabelIndex]);
                aliasLabels.push(aliasTargets[aliasLabel] ? aliasLabel + " => " + aliasTargets[aliasLabel] : aliasLabel);
            }
            line += " (bí danh: " + aliasLabels.join(", ") + ")";
        }
        if (isCharacter && addressForms.length > 0) line += " (cách gọi: " + addressForms.join(", ") + ")";
        line += " => " + String(data.target || "") + " [" + String(data.kind || "term") + "]";
        var details = [];
        if (data.gender && data.gender !== "unknown") details.push("giới tính " + data.gender);
        if (data.role) details.push(String(data.role));
        var consolidatedNote = analysisMergeText(data.note, data.autoNote, 500);
        if (consolidatedNote) details.push(consolidatedNote);
        if (Array.isArray(data.relationships)) {
            for (var relationshipIndex = 0; relationshipIndex < data.relationships.length; relationshipIndex++) {
                var relationship = data.relationships[relationshipIndex];
                if (!relationship || !relationship.with || !relationship.type) continue;
                var relationshipText = relationship.with + ": " + relationship.type;
                if (relationship.addressTo) relationshipText += ", gọi " + relationship.addressTo;
                if (relationship.addressFrom) relationshipText += ", được gọi " + relationship.addressFrom;
                details.push(relationshipText);
            }
        }
        if (details.length > 0) line += " — " + details.join("; ");
        lines.push(line);
        if (lines.length >= ANALYSIS_MAX_CONTEXT_ROWS) break;
    }
    return lines.join("\n");
}

function analysisBuildFallbackNote(entity) {
    var note = analysisOneLine(entity && (entity.note || entity.memo || entity.description || ""));
    if (!note) return "";
    var source = analysisOneLine(entity && entity.source);
    var target = analysisOneLine(entity && entity.target);
    if (note === source || note === target) return "";
    return note;
}

function analysisMergeEntities(bookId, memory, entities, text, position, chinese, chineseTarget, convert) {
    if (!Array.isArray(entities) || entities.length === 0) return 0;
    if (convert) {
        entities = entities.map(function (entity) {
            return translationFilterConvertItem(entity, text, null, memory);
        }).filter(function (entity) { return entity; });
    }

    // First pass: collect explicit character alias ownership before writing anything.
    // This makes the result independent of whether Gemini lists the nickname before or after the real name.
    var aliasOwners = {};
    var ambiguousAliases = {};
    for (var ownerIndex = 0; ownerIndex < entities.length; ownerIndex++) {
        var ownerEntity = entities[ownerIndex];
        if (!ownerEntity || analysisNormalizeKind(ownerEntity.kind) !== "character") continue;
        var ownerSource = analysisOneLine(ownerEntity.source);
        if (!ownerSource) continue;
        var ownerAliases = Array.isArray(ownerEntity.aliases) ? ownerEntity.aliases : [];
        for (var ownerAliasIndex = 0; ownerAliasIndex < ownerAliases.length; ownerAliasIndex++) {
            var ownerAlias = analysisOneLine(ownerAliases[ownerAliasIndex]);
            if (!ownerAlias || ownerAlias === ownerSource) continue;
            if (chinese && !analysisContainsChinese(ownerAlias)) continue;
            // If two characters share an alias, do not guess which person it identifies.
            if (aliasOwners[ownerAlias] && aliasOwners[ownerAlias] !== ownerSource) ambiguousAliases[ownerAlias] = true;
            else if (!ambiguousAliases[ownerAlias]) aliasOwners[ownerAlias] = ownerSource;
        }
    }

    // Group multiple records for the same person under one canonical source name.
    var groups = {};
    var groupOrder = [];
    for (var index = 0; index < entities.length; index++) {
        var entity = entities[index];
        if (!entity) continue;
        var source = analysisOneLine(entity.source);
        var target = analysisOneLine(entity.target);
        if (!source || !target) continue;
        if (analysisContainsChinese(target) && !chineseTarget) continue;
        var kind = analysisNormalizeKind(entity.kind);
        var canonical = kind === "character" && aliasOwners[source] && !ambiguousAliases[source]
            ? aliasOwners[source]
            : analysisFindCanonical(memory, source);
        if (!canonical) canonical = source;
        if (!groups[canonical]) {
            groups[canonical] = { items: [], source: canonical };
            groupOrder.push(canonical);
        }
        groups[canonical].items.push(entity);
    }

    var records = [];
    for (var groupIndex = 0; groupIndex < groupOrder.length; groupIndex++) {
        var canonicalName = groupOrder[groupIndex];
        var group = groups[canonicalName];
        var old = memory[canonicalName] || {};
        var primary = null;
        for (var primaryIndex = 0; primaryIndex < group.items.length; primaryIndex++) {
            if (analysisOneLine(group.items[primaryIndex].source) === canonicalName) {
                primary = group.items[primaryIndex];
                break;
            }
        }
        if (!primary) primary = group.items[0];

        var merged = {};
        var mergedAliases = Array.isArray(old.aliases) ? old.aliases.slice(0) : [];
        var mergedAliasTargets = old.aliasTargets && typeof old.aliasTargets === "object" ? old.aliasTargets : {};
        var mergedAddressForms = Array.isArray(old.addressForms) ? old.addressForms.slice(0) : [];
        var mergedRelationships = Array.isArray(old.relationships) ? old.relationships.slice(0) : [];
        var mergedNote = analysisMergeText(old.note, old.autoNote, 500);
        var mergedRole = analysisOneLine(old.role || "");
        var mergedGender = analysisMergeSingle(old.gender, primary.gender, "unknown");
        var targetValue = analysisOneLine(old.target) || analysisOneLine(primary.target);
        var kindValue = analysisNormalizeKind(old.kind || primary.kind);

        for (var itemIndex = 0; itemIndex < group.items.length; itemIndex++) {
            var item = group.items[itemIndex];
            var itemSource = analysisOneLine(item.source);
            var itemNote = analysisBuildFallbackNote(item);
            mergedNote = analysisMergeText(mergedNote, itemNote, 500);
            mergedRole = analysisMergeText(mergedRole, item.role, 400);
            mergedGender = analysisMergeSingle(mergedGender, item.gender, "unknown");
            if (itemSource !== canonicalName && kindValue === "character" && mergedAliases.indexOf(itemSource) < 0) mergedAliases.push(itemSource);
            mergedAliases = analysisMergeAliases(mergedAliases, item.aliases, canonicalName, text, chinese);
            if (item.aliasTargets && typeof item.aliasTargets === "object") {
                for (var aliasTargetName in item.aliasTargets) {
                    if (!item.aliasTargets.hasOwnProperty(aliasTargetName)) continue;
                    var aliasTargetValue = analysisOneLine(item.aliasTargets[aliasTargetName]);
                    if (aliasTargetName && aliasTargetValue && !mergedAliasTargets[aliasTargetName]) mergedAliasTargets[aliasTargetName] = aliasTargetValue;
                }
            }
            mergedAddressForms = analysisMergeAddressForms(mergedAddressForms, item.addressForms, canonicalName, text, chinese);
            mergedRelationships = analysisMergeRelationships(mergedRelationships, item.relationships, canonicalName, chineseTarget);
        }

        // If an earlier run created a separate row for a now-confirmed alias, absorb its
        // useful facts and leave a redirect row so it no longer appears as a second character.
        var redirectAliases = [];
        if (kindValue === "character") {
            for (var aliasIndex = 0; aliasIndex < mergedAliases.length; aliasIndex++) {
                var aliasName = analysisOneLine(mergedAliases[aliasIndex]);
                if (!aliasName || aliasName === canonicalName || !memory[aliasName]) continue;
                var oldAlias = memory[aliasName];
                if (oldAlias.canonical && oldAlias.canonical !== canonicalName) continue;
                mergedNote = analysisMergeText(mergedNote, oldAlias.note, 500);
                mergedRole = analysisMergeText(mergedRole, oldAlias.role, 400);
                mergedRelationships = analysisMergeRelationships(mergedRelationships, oldAlias.relationships, canonicalName, chineseTarget);
                if (oldAlias.gender && oldAlias.gender !== "unknown" && mergedGender === "unknown") mergedGender = oldAlias.gender;
                redirectAliases.push(aliasName);
            }
        }

        merged.target = targetValue;
        merged.kind = kindValue;
        merged.note = mergedNote;
        merged.autoNote = "";
        merged.aliases = mergedAliases.slice(0, 20);
        merged.aliasTargets = mergedAliasTargets;
        merged.addressForms = mergedAddressForms.slice(0, 30);
        merged.gender = mergedGender || "unknown";
        merged.role = mergedRole;
        merged.relationships = mergedRelationships;
        merged.chapters = analysisMergeChapters(old.chapters, position);
        merged.updatedAt = Date.now();

        memory[canonicalName] = merged;
        records.push({ key: canonicalName, value: JSON.stringify(merged) });

        for (var redirectIndex = 0; redirectIndex < redirectAliases.length; redirectIndex++) {
            var redirectName = redirectAliases[redirectIndex];
            var redirect = {
                target: targetValue,
                kind: "character",
                canonical: canonicalName,
                aliases: [],
                addressForms: [],
                note: "",
                relationships: [],
                chapters: []
            };
            memory[redirectName] = redirect;
            records.push({ key: redirectName, value: JSON.stringify(redirect) });
        }
    }

    if (records.length === 0) return 0;
    try {
        return Number(localDatabase.upsertAll(ANALYSIS_SCOPE, bookId, records)) || 0;
    } catch (e) {
        return 0;
    }
}

function analysisFindCanonical(memory, source) {
    if (memory[source] && memory[source].canonical) return memory[source].canonical;
    var owner = "";
    for (var key in memory) {
        if (!memory.hasOwnProperty(key) || key === source) continue;
        var profile = memory[key];
        if (!profile || profile.canonical || String(profile.kind || "") !== "character") continue;
        var aliases = Array.isArray(profile.aliases) ? profile.aliases : [];
        if (aliases.indexOf(source) < 0) continue;
        if (owner && owner !== key) return "";
        owner = key;
    }
    if (owner) return owner;
    return memory[source] ? source : "";
}


function analysisMergeAddressForms(oldForms, newForms, source, text, chinese) {
    var result = [];
    var lists = [Array.isArray(oldForms) ? oldForms : [], Array.isArray(newForms) ? newForms : []];
    for (var listIndex = 0; listIndex < lists.length; listIndex++) {
        for (var index = 0; index < lists[listIndex].length; index++) {
            var form = analysisOneLine(lists[listIndex][index]);
            if (!form || form === source) continue;
            if (chinese && !analysisContainsChinese(form)) continue;
            if (listIndex === 1 && !translationTermInText(text, form)) continue;
            if (result.indexOf(form) < 0) result.push(form);
            if (result.length >= 30) return result;
        }
    }
    return result;
}

function analysisMergeAliases(oldAliases, newAliases, source, text, chinese) {
    var result = [];
    var lists = [Array.isArray(oldAliases) ? oldAliases : [], Array.isArray(newAliases) ? newAliases : []];
    for (var listIndex = 0; listIndex < lists.length; listIndex++) {
        for (var index = 0; index < lists[listIndex].length; index++) {
            var alias = analysisOneLine(lists[listIndex][index]);
            if (!alias || alias === source) continue;
            if (chinese && !analysisContainsChinese(alias)) continue;
            if (listIndex === 1 && !translationTermInText(text, alias)) continue;
            if (result.indexOf(alias) < 0) result.push(alias);
            if (result.length >= 20) return result;
        }
    }
    return result;
}

function analysisSanitizeAddressTerm(value, selfName, otherName, chineseTarget) {
    var text = analysisOneLine(value || "");
    if (!text) return "";
    if (text === selfName || text === otherName) return "";
    if (!chineseTarget && analysisContainsChinese(text)) return "";
    return text;
}

function analysisMergeRelationships(oldRelationships, newRelationships, selfName, chineseTarget) {
    var result = [];
    var indexByKey = {};
    var lists = [
        Array.isArray(oldRelationships) ? oldRelationships : [],
        Array.isArray(newRelationships) ? newRelationships : []
    ];
    for (var listIndex = 0; listIndex < lists.length; listIndex++) {
        for (var index = 0; index < lists[listIndex].length; index++) {
            var item = lists[listIndex][index];
            if (!item) continue;
            var withName = analysisOneLine(item.with);
            var type = analysisOneLine(item.type);
            if (!withName || !type) continue;
            var key = withName.toLowerCase() + "|" + type.toLowerCase();
            var addressTo = analysisSanitizeAddressTerm(item.addressTo, selfName, withName, chineseTarget);
            var addressFrom = analysisSanitizeAddressTerm(item.addressFrom, selfName, withName, chineseTarget);
            if (indexByKey[key] === undefined) {
                indexByKey[key] = result.length;
                result.push({
                    with: withName,
                    type: type,
                    addressTo: addressTo,
                    addressFrom: addressFrom
                });
            } else {
                // Preserve established non-empty values; enrich only missing directional forms.
                var existing = result[indexByKey[key]];
                if (!existing.addressTo && addressTo) existing.addressTo = addressTo;
                if (!existing.addressFrom && addressFrom) existing.addressFrom = addressFrom;
            }
            if (result.length >= 20) return result;
        }
    }
    return result;
}

function analysisMergeChapters(oldChapters, position) {
    var result = Array.isArray(oldChapters) ? oldChapters.slice(0) : [];
    if (result.indexOf(position) < 0) result.push(position);
    if (result.length > 30) result = result.slice(result.length - 30);
    return result;
}

function analysisMergeSingle(oldValue, newValue, fallback) {
    var oldText = analysisOneLine(oldValue || "");
    var newText = analysisOneLine(newValue || "");
    if (oldText && oldText !== fallback) return oldText;
    return newText || oldText || fallback;
}

function analysisMergeText(oldValue, newValue, maxLength) {
    var result = [];
    var values = [String(oldValue || ""), String(newValue || "")];
    for (var i = 0; i < values.length; i++) {
        var parts = values[i].split(/[;；\n]+/);
        for (var j = 0; j < parts.length; j++) {
            var part = analysisOneLine(parts[j]);
            if (!part) continue;
            var key = part.toLowerCase().replace(/[\s，,。.!！?？:：]+/g, "");
            var duplicate = false;
            for (var k = 0; k < result.length; k++) {
                var existingKey = result[k].toLowerCase().replace(/[\s，,。.!！?？:：]+/g, "");
                if (existingKey === key) {
                    duplicate = true;
                    break;
                }
            }
            if (!duplicate) result.push(part);
        }
    }
    return result.join("; ").substring(0, maxLength);
}

function analysisNormalizeKind(value) {
    var kind = String(value || "term").toLowerCase();
    if (kind === "character" || kind === "place" || kind === "organization" || kind === "term") return kind;
    return "term";
}

function analysisReadApiKeys() {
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
    for (var index = 0; index < values.length; index++) {
        var key = String(values[index] || "").trim();
        if (key && keys.indexOf(key) < 0) keys.push(key);
    }
    return keys;
}

function analysisReadConfig(key, fallback) {
    var value = localConfig.getItem(translationConfigKey(key));
    return value === null || value === undefined || value === "" ? fallback : String(value);
}

function analysisReadInteger(key, fallback, min, max) {
    var value = parseInt(analysisReadConfig(key, String(fallback)), 10);
    if (isNaN(value)) value = fallback;
    if (value < min) value = min;
    if (value > max) value = max;
    return value;
}

function analysisExtractText(data) {
    if (!data || !data.candidates || data.candidates.length === 0) return "";
    var content = data.candidates[0].content;
    if (!content || !content.parts) return "";
    var result = "";
    for (var index = 0; index < content.parts.length; index++) {
        var part = content.parts[index];
        // v16: không lấy phần suy nghĩ làm kết quả phân tích.
        if (part && part.text && !part.thought) result += String(part.text);
    }
    return result;
}

function analysisMaskApiKey(apiKey, keyIndex) {
    var key = String(apiKey || "").trim();
    var idx = (typeof keyIndex === "number" && keyIndex >= 0) ? ("Key #" + (keyIndex + 1)) : "Key";
    if (!key) return idx;
    if (key.length <= 10) return idx + " (" + key + ")";
    return idx + " (" + key.substring(0, 6) + "..." + key.substring(key.length - 4) + ")";
}

function analysisExtractProjectInfo(data, rawText) {
    var info = [];
    try {
        if (data && data.error && Array.isArray(data.error.details)) {
            for (var i = 0; i < data.error.details.length; i++) {
                var d = data.error.details[i];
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

function analysisApiError(response) {
    var text = "";
    try {
        text = response.text();
    } catch (eRead) {}
    var data;
    try {
        data = JSON.parse(text);
    } catch (e) {
        data = null;
    }
    var statusLabel = "Gemini HTTP " + response.status;
    if (response.status === 503) statusLabel += " (Service Unavailable - quá tải)";
    else if (response.status === 500) statusLabel += " (Internal Error)";
    else if (response.status === 429) statusLabel += " (Hết quota / Rate limit)";
    else if (response.status === 403) statusLabel += " (Bị từ chối / Project bị khóa)";
    else if (response.status === 401) statusLabel += " (API key không hợp lệ)";
    else if (response.status === 402) statusLabel += " (Hết tín dụng trả trước)";

    var message = data && data.error && data.error.message ? analysisOneLine(data.error.message) : "";
    if (response.status === 504 && !message) return { message: translationHttpError("Gemini", 504, ""), isDaily: false };
    var extra = analysisExtractProjectInfo(data, text);
    var result = statusLabel;
    if (extra) result += " [" + extra + "]";
    if (message) result += ": " + message;
    return { message: result, isDaily: /PerDay/i.test(String(text)) };
}

function analysisStripFence(value) {
    var text = String(value || "").trim();
    var match = text.match(/^```[^\n]*\n([\s\S]*?)\n```$/);
    return match ? match[1] : text;
}

function analysisContainsChinese(value) {
    return /[\u3400-\u9fff\uf900-\ufaff]/.test(String(value || ""));
}

function analysisOneLine(value) {
    return String(value || "").replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim();
}

function analysisLog(message, traceLogs) {
    var line = "[Gemini Memory Analysis] " + String(message);
    console.log(line);
    if (Array.isArray(traceLogs)) {
        traceLogs.push(String(message));
        if (traceLogs.length > 40) traceLogs.shift();
    }
    try {
        if (analysisReadConfig("enable_debug_log", "false") === "true") {
            debugLogAppend(String(Date.now()) + " " + line, "autolearn");
        }
    } catch (e) {}
}
