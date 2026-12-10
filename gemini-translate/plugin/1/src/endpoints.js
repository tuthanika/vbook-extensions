// Quản lý tập trung các nhà cung cấp (Endpoint) và danh sách model tương ứng.
// Khi thêm nhà cung cấp mới, chỉ cần bổ sung một object vào ENDPOINT_PROVIDERS.

var ENDPOINT_PROVIDER_KEY = "active_provider";
var ENDPOINT_CUSTOM_URL_PREFIX = "provider_base_url_";
var ENDPOINT_CUSTOM_MODELS_PREFIX = "provider_custom_models_";

var ENDPOINT_PROVIDERS = [
    {
        id: "gemini",
        name: "Google Gemini (Chính thức)",
        protocol: "gemini",
        defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta/models",
        defaultModel: "gemini-3.5-flash-lite",
        apiKeyProvider: "gemini",
        models: [
            { id: "gemini-3.5-flash-lite", name: "Gemini 3.5 Flash-Lite", description: "Mặc định; nhanh và tiết kiệm nhất cho khối lượng dịch lớn" },
            { id: "gemini-3.6-flash", name: "Gemini 3.6 Flash", description: "Cân bằng chất lượng, tốc độ và chi phí" },
            { id: "gemini-3.8-flash", name: "Gemini 3.8 Flash", description: "Flash thông minh nhất, dịch kỹ hơn" },
            { id: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen", description: "Gemini 4 nhanh và rẻ nhất; có free tier" },
            { id: "gemini-4-argon", name: "Gemini 4 Argon", description: "Gần bằng Carbon nhưng nhanh hơn" },
            { id: "gemini-4-carbon", name: "Gemini 4 Carbon", description: "Model mạnh nhất" },
            { id: "gemini-3-flash-preview", name: "Gemini 3 Flash Preview", description: "Bản preview chất lượng cao" },
            { id: "gemini-3.1-flash-lite", name: "Gemini 3.1 Flash-Lite", description: "Bản 3.1 Flash-Lite" },
            { id: "gemini-2.5-flash", name: "Gemini 2.5 Flash", description: "Gemini 2.5 Flash" },
            { id: "gemma-4-31b-it", name: "Gemma 4 31B", description: "Model mở của Google" },
            { id: "gemma-4-26b-a4b-it", name: "Gemma 4 26B A4B", description: "Gemma 4 MoE, nhanh hơn 31B" }
        ]
    },
    {
        id: "openai",
        name: "OpenAI / Tương thích OpenAI",
        protocol: "openai",
        defaultBaseUrl: "https://api.openai.com/v1",
        defaultModel: "gpt-4o-mini",
        apiKeyProvider: "openai",
        models: [
            { id: "gpt-4o-mini", name: "GPT-4o Mini", description: "Nhanh, rẻ, ổn định" },
            { id: "gpt-4o", name: "GPT-4o", description: "Chất lượng cao" },
            { id: "gpt-4.1-mini", name: "GPT-4.1 Mini", description: "Thế hệ 4.1 tiết kiệm" },
            { id: "gpt-4.1", name: "GPT-4.1", description: "Thế hệ 4.1 tiêu chuẩn" }
        ]
    },
    {
        id: "openrouter",
        name: "OpenRouter / Cloudflare Workers AI",
        protocol: "openai",
        defaultBaseUrl: "https://openrouter.ai/api/v1",
        defaultModel: "google/gemma-4-26b-a4b-it",
        apiKeyProvider: "openrouter",
        models: [
            { id: "google/gemma-4-26b-a4b-it", name: "Gemma 4 26B A4B", description: "Gemma 4 MoE tối ưu tốc độ" },
            { id: "google/gemini-2.5-flash-lite", name: "Gemini 2.5 Flash Lite (OR)", description: "Qua OpenRouter" },
            { id: "deepseek/deepseek-chat", name: "DeepSeek V3", description: "Mạnh về văn học Trung Quốc" },
            { id: "@cf/google/gemma-4-26b-a4b-it", name: "CF Workers: Gemma 4 26B A4B", description: "Dùng với Base URL Cloudflare Workers AI" }
        ]
    }
];

function getProviderDefinition(providerId) {
    var id = String(providerId || "").trim().toLowerCase();
    for (var i = 0; i < ENDPOINT_PROVIDERS.length; i++) {
        if (ENDPOINT_PROVIDERS[i].id === id) return ENDPOINT_PROVIDERS[i];
    }
    return ENDPOINT_PROVIDERS[0];
}

function getActiveProviderId() {
    try {
        var saved = localConfig.getItem(translationConfigKey(ENDPOINT_PROVIDER_KEY));
        if (saved && String(saved).trim()) return getProviderDefinition(saved).id;
    } catch (e) {}
    return ENDPOINT_PROVIDERS[0].id;
}

function getActiveProvider() {
    return getProviderDefinition(getActiveProviderId());
}

function getProviderBaseUrl(providerId) {
    var provider = getProviderDefinition(providerId || getActiveProviderId());
    try {
        var custom = localConfig.getItem(translationConfigKey(ENDPOINT_CUSTOM_URL_PREFIX + provider.id));
        if (custom && String(custom).trim()) {
            return String(custom).trim().replace(/\/+$/, "");
        }
    } catch (e) {}
    return provider.defaultBaseUrl;
}

function getProviderModels(providerId) {
    var provider = getProviderDefinition(providerId || getActiveProviderId());
    var list = [];
    var seen = {};
    for (var i = 0; i < provider.models.length; i++) {
        var m = provider.models[i];
        seen[m.id] = true;
        list.push({
            id: m.id,
            name: m.name,
            description: m.description || "",
            isNetworkRequired: true
        });
    }
    // Cho phép người dùng nhập thêm model ID tùy chỉnh (cách nhau bởi dấu phẩy hoặc xuống dòng)
    try {
        var rawCustom = localConfig.getItem(translationConfigKey(ENDPOINT_CUSTOM_MODELS_PREFIX + provider.id));
        if (rawCustom && String(rawCustom).trim()) {
            var parts = String(rawCustom).split(/[\n,;]+/);
            for (var j = 0; j < parts.length; j++) {
                var cid = String(parts[j] || "").trim();
                if (cid && !seen[cid]) {
                    seen[cid] = true;
                    list.push({
                        id: cid,
                        name: cid + " (Tùy chỉnh)",
                        description: "Model thêm thủ công cho " + provider.name,
                        isNetworkRequired: true
                    });
                }
            }
        }
    } catch (e) {}
    return list;
}

function resolveProviderApiKeys(providerId) {
    var provider = getProviderDefinition(providerId || getActiveProviderId());
    var keys = [];

    function addKey(val) {
        var k = String(val || "").trim();
        if (k && keys.indexOf(k) < 0) keys.push(k);
    }

    function collectFromGroupsRaw(rawGroups) {
        if (!rawGroups) return;
        var groups = typeof rawGroups === "string" ? JSON.parse(rawGroups) : rawGroups;
        if (!Array.isArray(groups)) return;

        var matched = [];
        var anyGroupKeys = [];
        for (var g = 0; g < groups.length; g++) {
            var grp = groups[g];
            if (!grp) continue;
            var list = Array.isArray(grp.keys) ? grp.keys : (Array.isArray(grp.apiKeys) ? grp.apiKeys : []);
            var gProv = String(grp.provider || grp.type || grp.name || "").trim().toLowerCase();
            var isMatch = (
                gProv === provider.id ||
                gProv === provider.apiKeyProvider ||
                (provider.id === "gemini" && gProv.indexOf("gemini") >= 0) ||
                (provider.id === "openai" && gProv.indexOf("openai") >= 0)
            );
            for (var k = 0; k < list.length; k++) {
                var item = list[k];
                var val = typeof item === "string" ? item : (item && (item.key || item.apiKey || item.value) || "");
                if (!String(val || "").trim()) continue;
                var cleanVal = String(val).trim();
                if (isMatch && matched.indexOf(cleanVal) < 0) matched.push(cleanVal);
                if (anyGroupKeys.indexOf(cleanVal) < 0) anyGroupKeys.push(cleanVal);
            }
        }
        if (matched.length > 0) {
            for (var m = 0; m < matched.length; m++) addKey(matched[m]);
        } else if (anyGroupKeys.length > 0) {
            for (var a = 0; a < anyGroupKeys.length; a++) addKey(anyGroupKeys[a]);
        }
    }

    try {
        if (typeof api_key_groups !== "undefined" && api_key_groups) {
            collectFromGroupsRaw(api_key_groups);
        }
    } catch (e1) {}

    if (keys.length === 0) {
        try {
            collectFromGroupsRaw(localConfig.getItem("api_key_groups"));
        } catch (e2) {}
    }

    if (keys.length === 0) {
        var raw = String(translationReadApiKeyValue() || "").trim();
        if (raw) {
            var values;
            try {
                values = JSON.parse(raw);
            } catch (e3) {
                values = raw.split(/[\n,]+/);
            }
            if (!Array.isArray(values)) values = [values];
            for (var i = 0; i < values.length; i++) {
                var v = values[i];
                if (typeof v === "string") addKey(v);
                else if (v && typeof v === "object") addKey(v.key || v.apiKey || v.value || "");
            }
        }
    }

    return keys;
}

var PROVIDER_KEY_CURSOR_PREFIX = "provider_key_cursor_";

function getNextRotatedApiKeys(providerId, apiKeys) {
    if (!Array.isArray(apiKeys) || apiKeys.length <= 1) {
        return Array.isArray(apiKeys) ? apiKeys.slice(0) : [];
    }
    var id = String(providerId || "gemini");
    var cursorKey = translationConfigKey(PROVIDER_KEY_CURSOR_PREFIX + id);
    var start = 0;
    try {
        var rawCur = parseInt(localStorage.getItem(cursorKey), 10);
        if (!isNaN(rawCur) && rawCur >= 0) {
            start = rawCur % apiKeys.length;
        }
        localStorage.setItem(cursorKey, String((start + 1) % apiKeys.length));
    } catch (e) {
        start = 0;
    }

    var rotated = [];
    for (var i = 0; i < apiKeys.length; i++) {
        rotated.push(apiKeys[(start + i) % apiKeys.length]);
    }
    return rotated;
}