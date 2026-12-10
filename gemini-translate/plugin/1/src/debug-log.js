// One aggregate debug log. All events and blocks are appended to a single localStorage key.
var DEBUG_LOG_TOTAL_KEY = "dbg_log";

function debugLogAppend(message) {
    try {
        var value = String(message || "");
        var total = String(localStorage.getItem(DEBUG_LOG_TOTAL_KEY) || "");
        if (total && total.charAt(0) === "[") {
            try {
                var old = JSON.parse(total);
                if (Array.isArray(old)) total = old.join("\n\n");
            } catch (ignored) {}
        }
        total += (total ? "\n" : "") + value;
        localStorage.setItem(DEBUG_LOG_TOTAL_KEY, total);
    } catch (e) {
        // Logging must never interrupt translation.
    }
}

function debugLogClearAll() {
    try {
        localStorage.removeItem(DEBUG_LOG_TOTAL_KEY);
    } catch (e) {}
}
