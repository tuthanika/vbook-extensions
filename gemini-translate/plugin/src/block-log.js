// ===== Gemini-End v9: log of chapters blocked by Gemini =====
// Separate from the debug log and OFF by default: nothing is written unless the user turns "Ghi log chương bị chặn" on.
// Only hard blocks are recorded (promptFeedback.blockReason or a finishReason other than STOP / MAX_TOKENS with no text).
// The translate script is not told which chapter it is translating, so the chapter is found by matching the start of the text against the saved
// original text of the chapters around the reading position (only chapters with saved content can match); otherwise the start of the text is kept.
// Storage (localStorage, readable in the Local viewer): "block_log" = readable list, "block_log_data" = records used to merge repeats.
var BLOCK_LOG_ENABLED_KEY = "block_log_enabled";
var BLOCK_LOG_TEXT_KEY = "block_log";
var BLOCK_LOG_DATA_KEY = "block_log_data";
var BLOCK_LOG_MAX = 300;
var BLOCK_LOG_MATCH_LIMIT = 400;

function blockLogEnabled() {
    try {
        return String(localConfig.getItem(translationConfigKey(BLOCK_LOG_ENABLED_KEY)) || "") === "true";
    } catch (e) {}
    return false;
}

function blockLogClearAll() {
    try {
        localStorage.removeItem(BLOCK_LOG_TEXT_KEY);
        localStorage.removeItem(BLOCK_LOG_DATA_KEY);
    } catch (e) {}
}

function blockLogTitleOf(tocItem, position) {
    var value = tocItem && tocItem.title;
    if (value && value.raw) return String(value.raw);
    if (value && value[""]) return String(value[""]);
    if (value) {
        for (var key in value) {
            if (value.hasOwnProperty(key) && value[key]) return String(value[key]);
        }
    }
    return "chương " + position;
}

function blockLogSnippet(text, length) {
    var lines = String(text || "").split(/\r?\n/);
    for (var i = 0; i < lines.length; i++) {
        var line = lines[i].replace(/^\s+|\s+$/g, "");
        if (line) return line.slice(0, length);
    }
    return "";
}

// Returns { position, index, title } when the text is found in a saved chapter, or null.
function blockLogFindChapter(text) {
    var needle = blockLogSnippet(text, 50);
    if (!needle) return null;
    var info = null;
    var toc = null;
    try {
        info = localBook.getInfo();
        toc = localBook.getTableOfContent();
    } catch (e) {
        return null;
    }
    if (!Array.isArray(toc) || toc.length === 0) return null;
    var items = [];
    for (var i = 0; i < toc.length; i++) {
        if (String(toc[i].id || "").indexOf("_section_") >= 0) continue;
        items.push(toc[i]);
    }
    items.sort(function (a, b) { return Number(a.position || 0) - Number(b.position || 0); });
    var anchor = info ? parseInt(info.lastReadChapterIndex, 10) : 0;
    if (isNaN(anchor) || anchor < 0) anchor = 0;
    var order = [];
    for (var k = 0; k < items.length; k++) order.push(k);
    order.sort(function (a, b) {
        return Math.abs(Number(items[a].position) - anchor) - Math.abs(Number(items[b].position) - anchor);
    });
    var checked = 0;
    for (var o = 0; o < order.length && checked < BLOCK_LOG_MATCH_LIMIT; o++) {
        var item = items[order[o]];
        var position = Number(item.position);
        var content = null;
        try {
            content = localBook.getChapterContent(position);
        } catch (e2) {
            continue;
        }
        if (!content || !content.content) continue;
        var raw = content.content.raw;
        if (raw === null || raw === undefined) raw = content.content[""];
        if (raw === null || raw === undefined) continue;
        checked++;
        if (String(raw).indexOf(needle) >= 0) {
            return { position: position, index: order[o] + 1, title: blockLogTitleOf(item, position) };
        }
    }
    return null;
}

function blockLogTime(now) {
    return new Date(now).toISOString().slice(0, 16).replace("T", " ");
}

function blockLogLine(record) {
    var head = record.index ? "#" + record.index + " (vị trí " + record.position + ") \"" + record.title + "\"" :
        "chưa xác định chương, gần vị trí đang đọc " + record.near + ", đoạn đầu: \"" + record.sample + "\"";
    return head + " | " + record.reason + " | " + record.count + " lần | gần nhất " + blockLogTime(record.at) +
        " | lách: " + record.bypass + " | kết quả: " + record.outcome;
}

function blockLogWriteAll(records) {
    records.sort(function (a, b) {
        var ia = a.index || 1000000000;
        var ib = b.index || 1000000000;
        return ia !== ib ? ia - ib : a.at - b.at;
    });
    var lines = [];
    for (var i = 0; i < records.length; i++) lines.push(blockLogLine(records[i]));
    try {
        localStorage.setItem(BLOCK_LOG_DATA_KEY, JSON.stringify(records));
        localStorage.setItem(BLOCK_LOG_TEXT_KEY, lines.join("\n"));
    } catch (e) {}
}

// info: { mode, bypassUsed, retried, recovered }
function blockLogRecord(text, reason, info) {
    if (!blockLogEnabled()) return;
    try {
        var chapter = blockLogFindChapter(text);
        var bookInfo = null;
        try { bookInfo = localBook.getInfo(); } catch (e0) {}
        var near = bookInfo && bookInfo.lastReadChapterIndex !== undefined ? bookInfo.lastReadChapterIndex : "?";
        var records = [];
        try {
            var stored = JSON.parse(localStorage.getItem(BLOCK_LOG_DATA_KEY) || "[]");
            if (Array.isArray(stored)) records = stored;
        } catch (e1) {}
        var sample = blockLogSnippet(text, 40);
        var key = chapter ? "p" + chapter.position : "s" + sample;
        var bypassText = info && info.bypassUsed ? (info.retried ? "đã thử lại với lách" : "đang dùng") : "chưa dùng";
        var outcome = info && info.recovered ? "đã dịch được" : "vẫn bị chặn";
        var found = null;
        for (var i = 0; i < records.length; i++) {
            if (records[i].key === key) { found = records[i]; break; }
        }
        var now = Date.now();
        if (!found) {
            found = { key: key, count: 0 };
            records.push(found);
        }
        found.count += 1;
        found.at = now;
        found.reason = String(reason || "");
        found.bypass = bypassText;
        found.outcome = outcome;
        found.sample = sample;
        found.near = near;
        if (chapter) {
            found.position = chapter.position;
            found.index = chapter.index;
            found.title = chapter.title;
        }
        if (records.length > BLOCK_LOG_MAX) {
            records.sort(function (a, b) { return b.at - a.at; });
            records = records.slice(0, BLOCK_LOG_MAX);
        }
        blockLogWriteAll(records);
    } catch (e) {
        // Logging must never interrupt translation.
    }
}
