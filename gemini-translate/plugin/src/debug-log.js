// One aggregate debug log. All events and blocks are appended to a single localStorage key.
// v9: lines are buffered in memory and written in a few batches per request (the old code rewrote the whole log for every line, which
// grows quadratically and makes the settings screen lag), the log is trimmed to a size cap, and it is cleared when a new run starts
// after an idle gap (so one "pre-translate 100 chapters" run stays together, and the next run starts from an empty log).
var DEBUG_LOG_TOTAL_KEY = "dbg_log";
var DEBUG_LOG_LAST_KEY = "dbg_log_last";
var DEBUG_LOG_MAX_CHARS_KEY = "debug_log_max_chars";
var DEBUG_LOG_GAP_KEY = "debug_log_gap_seconds";
var DEBUG_LOG_DEFAULT_MAX_CHARS = 200000;
var DEBUG_LOG_DEFAULT_GAP_SECONDS = 180;
var debugLogBuffer = [];
var debugLogBuffering = false;

function debugLogNumber(configKey, fallback) {
    try {
        var raw = localConfig.getItem(translationConfigKey(configKey));
        if (raw === null || raw === undefined || String(raw).trim() === "") return fallback;
        var value = parseFloat(String(raw).replace(",", "."));
        return isNaN(value) || value < 0 ? fallback : value;
    } catch (e) {}
    return fallback;
}

// Called once at the start of a translate run: buffer lines in memory and start a fresh log if the previous run ended long ago.
function debugLogBeginBuffer() {
    debugLogBuffering = true;
    debugLogBuffer = [];
    try {
        var gapMs = debugLogNumber(DEBUG_LOG_GAP_KEY, DEBUG_LOG_DEFAULT_GAP_SECONDS) * 1000;
        var last = Number(localStorage.getItem(DEBUG_LOG_LAST_KEY) || 0);
        if (gapMs > 0 && last > 0 && Date.now() - last > gapMs) localStorage.removeItem(DEBUG_LOG_TOTAL_KEY);
    } catch (e) {}
}

function debugLogWrite(lines) {
    if (!lines || lines.length === 0) return;
    try {
        var total = String(localStorage.getItem(DEBUG_LOG_TOTAL_KEY) || "");
        if (total && total.charAt(0) === "[") {
            try {
                var old = JSON.parse(total);
                if (Array.isArray(old)) total = old.join("\n\n");
            } catch (ignored) {}
        }
        total += (total ? "\n" : "") + lines.join("\n");
        var cap = Math.floor(debugLogNumber(DEBUG_LOG_MAX_CHARS_KEY, DEBUG_LOG_DEFAULT_MAX_CHARS));
        if (cap > 0 && total.length > cap) {
            total = total.slice(total.length - cap);
            var cut = total.indexOf("\n");
            if (cut >= 0) total = total.slice(cut + 1);
        }
        localStorage.setItem(DEBUG_LOG_TOTAL_KEY, total);
        localStorage.setItem(DEBUG_LOG_LAST_KEY, String(Date.now()));
    } catch (e) {
        // Logging must never interrupt translation.
    }
}

function debugLogAppend(message) {
    var value = String(message || "");
    if (debugLogBuffering) debugLogBuffer.push(value);
    else debugLogWrite([value]);
}

function debugLogFlush() {
    if (debugLogBuffer.length === 0) return;
    var lines = debugLogBuffer;
    debugLogBuffer = [];
    debugLogWrite(lines);
}

function debugLogEndBuffer() {
    try {
        debugLogFlush();
    } finally {
        debugLogBuffering = false;
    }
}

function debugLogClearAll() {
    try {
        localStorage.removeItem(DEBUG_LOG_TOTAL_KEY);
        localStorage.removeItem(DEBUG_LOG_LAST_KEY);
    } catch (e) {}
}
