// ===== Gemini-End v9: local rate limit and concurrency cap =====
// vBook's own "thread_num" and "delay" only apply to downloads and update checks, not to translation, so the extension limits itself.
// Counters live in localStorage (persistent per extension, shared by every script run) and never store the raw API key, only a short hash.
// Google counts limits per project; the default scope is one counter per key (assumes one key per project). Scope "all" uses one shared counter.
// Limits: requests per minute (0 = off), requests per rolling 24h (0 = off), simultaneous requests (0 = off).
// Note: localStorage has no atomic operations, so several scripts running at the same moment can overshoot slightly.
var RATE_RPM_KEY = "rate_limit_rpm";
var RATE_SCOPE_KEY = "rate_limit_scope";
var RATE_CONCURRENCY_KEY = "rate_limit_concurrency";
var RATE_RPD_KEY = "rate_limit_rpd";
var RATE_DEFAULT_RPM = 15;
var RATE_DEFAULT_CONCURRENCY = 3;
var RATE_SHORT_WAIT_MS = 2500;
var RATE_CONCURRENCY_MAX_WAIT_MS = 15000;
var rateLimitConcurrencyBlockedUntil = 0;
var RATE_INFLIGHT_KEY = "rl_inflight";
var RATE_INFLIGHT_STALE_MS = 150000;
var RATE_MINUTE_MS = 60000;
var RATE_DAY_MS = 86400000;

function rateLimitNumber(configKey, fallback) {
    try {
        var raw = localConfig.getItem(translationConfigKey(configKey));
        if (raw === null || raw === undefined || String(raw).trim() === "") return fallback;
        var value = parseFloat(String(raw).replace(",", "."));
        return isNaN(value) || value < 0 ? fallback : Math.floor(value);
    } catch (e) {}
    return fallback;
}

function rateLimitSettings() {
    var scope = "key";
    try {
        var raw = localConfig.getItem(translationConfigKey(RATE_SCOPE_KEY));
        if (raw !== null && raw !== undefined && String(raw).trim() === "all") scope = "all";
    } catch (e) {}
    return {
        rpm: rateLimitNumber(RATE_RPM_KEY, RATE_DEFAULT_RPM),
        rpd: rateLimitNumber(RATE_RPD_KEY, 0),
        concurrency: rateLimitNumber(RATE_CONCURRENCY_KEY, RATE_DEFAULT_CONCURRENCY),
        scope: scope
    };
}

function rateLimitHash(text) {
    var value = String(text || "");
    var hash = 5381;
    for (var i = 0; i < value.length; i++) hash = (hash * 33 + value.charCodeAt(i)) % 4294967296;
    return hash.toString(16);
}

function rateLimitKeyFromOptions(options) {
    try {
        if (options && options.headers) return String(options.headers["x-goog-api-key"] || "");
    } catch (e) {}
    return "";
}

function rateLimitLog(message) {
    try {
        if (typeof dbgLog === "function") dbgLog(message);
    } catch (e) {}
}

function rateLimitLabel(apiKey) {
    try {
        if (typeof maskApiKey === "function") return maskApiKey(apiKey);
    } catch (e) {}
    return "key:" + rateLimitHash(apiKey);
}

function rateLimitSleep(ms) {
    if (!ms || ms <= 0) return;
    try {
        if (typeof debugLogFlush === "function") debugLogFlush();
    } catch (e) {}
    if (typeof sleep === "function") sleep(ms);
}

function rateLimitReadList(storageKey) {
    try {
        var raw = localStorage.getItem(storageKey);
        if (!raw) return [];
        var list = JSON.parse(raw);
        return Array.isArray(list) ? list : [];
    } catch (e) {}
    return [];
}

function rateLimitWriteList(storageKey, list) {
    try {
        localStorage.setItem(storageKey, JSON.stringify(list));
    } catch (e) {}
}

// Returns 0 when a slot is free now (the caller then commits), otherwise the milliseconds until the oldest request leaves the window.
function rateLimitWait(list, limit, windowMs, now) {
    var kept = [];
    for (var i = 0; i < list.length; i++) {
        if (typeof list[i] === "number" && list[i] > now - windowMs) kept.push(list[i]);
    }
    list.length = 0;
    for (var k = 0; k < kept.length; k++) list.push(kept[k]);
    if (kept.length < limit) return 0;
    kept.sort(function (a, b) { return a - b; });
    var oldest = kept[kept.length - limit];
    return Math.max(50, oldest + windowMs - now + 50);
}

// Reserves one request for the key. Returns 0 on success or the wait in ms.
function rateLimitReserve(apiKey, settings) {
    var id = settings.scope === "all" ? "all" : "k" + rateLimitHash(apiKey);
    var minuteKey = "rl_m_" + id;
    var dayKey = "rl_d_" + id;
    var now = Date.now();
    var minuteList = settings.rpm > 0 ? rateLimitReadList(minuteKey) : [];
    var dayList = settings.rpd > 0 ? rateLimitReadList(dayKey) : [];
    var wait = 0;
    if (settings.rpm > 0) wait = Math.max(wait, rateLimitWait(minuteList, settings.rpm, RATE_MINUTE_MS, now));
    if (settings.rpd > 0) wait = Math.max(wait, rateLimitWait(dayList, settings.rpd, RATE_DAY_MS, now));
    if (wait > 0) return wait;
    if (settings.rpm > 0) {
        minuteList.push(now);
        rateLimitWriteList(minuteKey, minuteList);
    }
    if (settings.rpd > 0) {
        dayList.push(now);
        rateLimitWriteList(dayKey, dayList);
    }
    return 0;
}

function rateLimitEnter(cap) {
    // The cap is global (not per key): once a request gave up waiting, the others in the same moment fail at once instead of each waiting again.
    if (Date.now() < rateLimitConcurrencyBlockedUntil) return "";
    var waited = 0;
    while (true) {
        var now = Date.now();
        var list = rateLimitReadList(RATE_INFLIGHT_KEY);
        var live = [];
        for (var i = 0; i < list.length; i++) {
            var stamp = parseInt(String(list[i]).split(":")[0], 10);
            if (!isNaN(stamp) && stamp > now - RATE_INFLIGHT_STALE_MS) live.push(list[i]);
        }
        if (live.length < cap) {
            var token = now + ":" + Math.floor(Math.random() * 1000000);
            live.push(token);
            rateLimitWriteList(RATE_INFLIGHT_KEY, live);
            return token;
        }
        rateLimitWriteList(RATE_INFLIGHT_KEY, live);
        if (waited >= RATE_CONCURRENCY_MAX_WAIT_MS || typeof sleep !== "function") {
            rateLimitConcurrencyBlockedUntil = Date.now() + 1500;
            return "";
        }
        rateLimitSleep(500);
        waited += 500;
    }
}

function rateLimitLeave(token) {
    if (!token) return;
    var list = rateLimitReadList(RATE_INFLIGHT_KEY);
    var kept = [];
    for (var i = 0; i < list.length; i++) {
        if (list[i] !== token) kept.push(list[i]);
    }
    rateLimitWriteList(RATE_INFLIGHT_KEY, kept);
}

// Starts one request. Returns { ok: true, token } or { ok: false, waitMs, reason }.
function rateLimitBegin(apiKey) {
    var settings = rateLimitSettings();
    if (settings.rpm <= 0 && settings.rpd <= 0 && settings.concurrency <= 0) return { ok: true, token: "" };
    var token = "";
    if (settings.concurrency > 0) {
        token = rateLimitEnter(settings.concurrency);
        if (!token) {
            rateLimitLog("RATE BLOCK concurrency cap=" + settings.concurrency + " " + rateLimitLabel(apiKey));
            return { ok: false, waitMs: 1000, global: true, reason: "đang có " + settings.concurrency + " yêu cầu chạy cùng lúc" };
        }
    }
    var wait = rateLimitReserve(apiKey, settings);
    if (wait > 0 && wait <= RATE_SHORT_WAIT_MS) {
        rateLimitLog("RATE WAIT " + rateLimitLabel(apiKey) + " ms=" + wait);
        rateLimitSleep(wait);
        wait = rateLimitReserve(apiKey, settings);
    }
    if (wait > 0) {
        rateLimitLeave(token);
        var perWhat = settings.scope === "all" ? "tất cả key" : "key này";
        rateLimitLog("RATE SKIP " + rateLimitLabel(apiKey) + " wait=" + wait + "ms rpm=" + settings.rpm + " scope=" + settings.scope);
        return { ok: false, waitMs: wait, reason: "đã đủ " + (settings.rpm > 0 ? settings.rpm + " yêu cầu/phút" : settings.rpd + " yêu cầu/ngày") + " cho " + perWhat };
    }
    return { ok: true, token: token };
}

function rateLimitEnd(token) {
    rateLimitLeave(token);
}

// A response-like object for a request that was not sent because of the local limit. Status 429 makes the callers move on to the next key,
// and readApiError / translationReportApiKeyStatus recognise localLimit so the app is NOT told the key hit a real quota.
function rateLimitSyntheticResponse(gate) {
    return {
        ok: false,
        status: 429,
        localLimit: true,
        localWaitMs: gate.waitMs || 1000,
        localGlobal: !!gate.global,
        localReason: gate.reason || "",
        text: function () { return ""; }
    };
}

// fetch with the local limit applied; never throws because of the limit.
function rateLimitedFetch(endpoint, options) {
    var gate = rateLimitBegin(rateLimitKeyFromOptions(options));
    if (!gate.ok) return rateLimitSyntheticResponse(gate);
    try {
        return fetch(endpoint, options);
    } finally {
        rateLimitEnd(gate.token);
    }
}

// Milliseconds until the key could send a request (0 = now), without reserving anything.
function rateLimitPeek(apiKey, settings) {
    var id = settings.scope === "all" ? "all" : "k" + rateLimitHash(apiKey);
    var now = Date.now();
    var wait = 0;
    if (settings.rpm > 0) wait = Math.max(wait, rateLimitWait(rateLimitReadList("rl_m_" + id), settings.rpm, RATE_MINUTE_MS, now));
    if (settings.rpd > 0) wait = Math.max(wait, rateLimitWait(rateLimitReadList("rl_d_" + id), settings.rpd, RATE_DAY_MS, now));
    return wait;
}

// For long loops (manual name analysis): if every key is at its limit, wait here (up to maxWaitMs) so the loop can use the first key to free up
// instead of failing. Returns the milliseconds waited.
function rateLimitWaitForAnyKey(apiKeys, maxWaitMs) {
    var settings = rateLimitSettings();
    if (settings.rpm <= 0 && settings.rpd <= 0) return 0;
    var waited = 0;
    while (waited <= maxWaitMs) {
        var minWait = -1;
        for (var i = 0; i < apiKeys.length; i++) {
            var wait = rateLimitPeek(apiKeys[i], settings);
            if (wait === 0) return waited;
            minWait = minWait < 0 ? wait : Math.min(minWait, wait);
        }
        if (minWait < 0) return waited;
        rateLimitLog("RATE WAIT all keys at limit; waiting ms=" + minWait);
        rateLimitSleep(minWait);
        waited += minWait;
    }
    return waited;
}
