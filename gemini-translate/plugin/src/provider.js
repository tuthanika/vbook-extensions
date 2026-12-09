// provider.js — lớp giao thức máy chủ AI dùng chung cho translate.js, analyze-memory.js, config.js, model.js.
// Hỗ trợ 2 giao thức: "gemini" (mặc định, Google generateContent) và "openai" (Chat Completions tương thích OpenAI).
// Mọi chỗ gọi API đều đi qua các hàm ở đây để logic dịch tự khớp với giao thức đang chọn.

var API_PROTOCOL_KEY = "api_protocol";
var OPENAI_BASE_URL_KEY = "openai_base_url";
var OPENAI_CUSTOM_MODELS_KEY = "openai_custom_models";
var OPENAI_DEFAULT_BASE_URL = "https://api.openai.com/v1";
var LLM_GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/models/";

// Giao thức đang chọn; giá trị lạ hoặc chưa lưu đều rơi về gemini để giữ nguyên hành vi cũ.
function translationApiProtocol() {
    var value = "";
    try {
        value = String(localConfig.getItem(translationConfigKey(API_PROTOCOL_KEY)) || "").trim().toLowerCase();
    } catch (e) {}
    return value === "openai" ? "openai" : "gemini";
}

function translationProviderName() {
    return translationApiProtocol() === "openai" ? "OpenAI" : "Gemini";
}

// URL gốc của máy chủ tương thích OpenAI. Người dùng có thể dán cả dạng .../v1 hoặc .../v1/chat/completions;
// luôn chuẩn hoá về phần gốc rồi tự nối /chat/completions khi gọi.
function translationOpenAIBaseUrl() {
    var raw = "";
    try {
        raw = String(localConfig.getItem(translationConfigKey(OPENAI_BASE_URL_KEY)) || "").trim();
    } catch (e) {}
    if (!raw) raw = OPENAI_DEFAULT_BASE_URL;
    raw = raw.replace(/\/+$/, "");
    raw = raw.replace(/\/chat\/completions$/i, "");
    return raw.replace(/\/+$/, "");
}

// Model tuỳ chỉnh: mỗi dòng một model. Chỉ nối vào danh sách khi đang dùng giao thức OpenAI.
function translationCustomModelIds() {
    if (translationApiProtocol() !== "openai") return [];
    var raw = "";
    try {
        raw = String(localConfig.getItem(translationConfigKey(OPENAI_CUSTOM_MODELS_KEY)) || "");
    } catch (e) {}
    var lines = raw.split(/\r?\n/);
    var ids = [];
    for (var i = 0; i < lines.length; i++) {
        var id = String(lines[i] || "").trim();
        if (id && ids.indexOf(id) < 0) ids.push(id);
    }
    return ids;
}

// Ghi danh sách model tuỳ chỉnh vào localStorage để model.js (chạy độc lập, có thể không đọc được localConfig) vẫn lấy được.
// Gọi ở config.js và translate.js; rẻ nên không cần kiểm tra thay đổi.
function translationSyncCustomModelCache() {
    try {
        localStorage.setItem("openai_custom_models_cache", JSON.stringify(translationCustomModelIds()));
    } catch (e) {}
}

// API key luôn dùng khoá "api_key" của vBook (chế độ nhóm key, vBook quản lý nhiều nhà cung cấp), không phụ thuộc giao thức.
function translationReadActiveApiKeyValue() {
    return translationReadApiKeyValue();
}

// Mức suy nghĩ: Gemini mặc định "low" như cũ; OpenAI mặc định "default" (không gửi reasoning_effort)
// vì model không phải loại suy luận sẽ từ chối tham số này.
function translationThinkingLevel() {
    var fallback = translationApiProtocol() === "openai" ? "default" : "low";
    try {
        var raw = localConfig.getItem(translationConfigKey("thinking_level"));
        if (raw !== null && raw !== undefined && String(raw).trim() !== "") return String(raw).trim();
    } catch (e) {}
    return fallback;
}

// Máy chủ tương thích OpenAI không đồng đều: nếu từ chối response_format/reasoning_effort (HTTP 400) thì thử lại không có chúng,
// và nhớ để các request sau trong lượt chạy khỏi gửi lại. Chỉ nhớ khi lần thử lại thành công (đúng là do tham số này).
var translationOpenAIOptionalParamsRejected = false;

function translationStripOptionalOpenAIParams(bodyText) {
    try {
        var body = JSON.parse(String(bodyText || ""));
        if (!body || (body.response_format === undefined && body.reasoning_effort === undefined)) return null;
        delete body.response_format;
        delete body.reasoning_effort;
        return JSON.stringify(body);
    } catch (e) {
        return null;
    }
}

// endpoint là object {protocol, model, url}; toString() trả về url nên log và regex theo "/models/..." của Gemini vẫn chạy như cũ.
// OpenAI đặt model trong body chứ không nằm trên URL nên phải mang model theo endpoint.
function translationBuildEndpoint(model) {
    var protocol = translationApiProtocol();
    var url = protocol === "openai"
        ? translationOpenAIBaseUrl() + "/chat/completions"
        : LLM_GEMINI_BASE_URL + encodeURIComponent(model) + ":generateContent";
    return {
        protocol: protocol,
        model: String(model || ""),
        url: url,
        toString: function () { return url; }
    };
}

function translationEndpointProtocol(endpoint) {
    return endpoint && endpoint.protocol === "openai" ? "openai" : "gemini";
}

function translationEndpointUrl(endpoint) {
    return endpoint && endpoint.url ? endpoint.url : String(endpoint || "");
}

function translationLlmHeaders(endpoint, apiKey) {
    var headers = { "Content-Type": "application/json" };
    if (translationEndpointProtocol(endpoint) === "openai") {
        headers["Authorization"] = "Bearer " + apiKey;
    } else {
        headers["x-goog-api-key"] = apiKey;
    }
    return headers;
}

// options: { temperature, maxOutputTokens, json (yêu cầu trả JSON), thinking (áp mức suy nghĩ Gemini) }
function translationBuildLlmRequest(endpoint, systemInstruction, userText, options) {
    options = options || {};
    if (translationEndpointProtocol(endpoint) === "openai") {
        // Không gửi safetySettings (tham số riêng của Google). response_format tương đương responseMimeType của Gemini
        // (ép trả JSON hợp lệ); reasoning_effort tương đương thinkingLevel. Cả hai có dự phòng khi máy chủ từ chối.
        var body = {
            model: endpoint.model,
            messages: [
                { role: "system", content: systemInstruction },
                { role: "user", content: userText }
            ],
            temperature: options.temperature,
            max_tokens: options.maxOutputTokens
        };
        if (!translationOpenAIOptionalParamsRejected) {
            if (options.json) body.response_format = { type: "json_object" };
            if (options.thinking) {
                var efforts = { none: "none", minimal: "minimal", low: "low", medium: "medium", high: "high" };
                var effort = efforts[translationThinkingLevel()];
                if (effort) body.reasoning_effort = effort;
            }
        }
        return body;
    }
    var request = {
        systemInstruction: { parts: [{ text: systemInstruction }] },
        contents: [{ role: "user", parts: [{ text: userText }] }],
        generationConfig: {
            temperature: options.temperature,
            maxOutputTokens: options.maxOutputTokens
        }
    };
    if (options.json) request.generationConfig.responseMimeType = "application/json";
    applyGeminiSafetySettings(request);
    if (options.thinking && typeof applyGeminiThinking === "function") applyGeminiThinking(request, endpoint);
    return request;
}

// Lấy thông báo lỗi từ nhiều dạng thân lỗi: OpenAI/Gemini {"error":{"message"}}, Cloudflare {"errors":[{"code","message"}]},
// {"message"} hoặc chuỗi thô. Trước đây chỉ đọc error.message nên lỗi 400 của Cloudflare bị mất lý do.
function translationErrorMessage(errorData, rawText) {
    var message = "";
    try {
        if (errorData) {
            if (errorData.error && errorData.error.message) message = String(errorData.error.message);
            else if (typeof errorData.error === "string") message = errorData.error;
            else if (Array.isArray(errorData.errors) && errorData.errors.length > 0) {
                var parts = [];
                for (var i = 0; i < errorData.errors.length && i < 3; i++) {
                    var item = errorData.errors[i];
                    if (!item) continue;
                    var text = typeof item === "string" ? item : String(item.message || "");
                    if (text && item.code) text = "(" + item.code + ") " + text;
                    if (text) parts.push(text);
                }
                message = parts.join("; ");
            } else if (errorData.message) message = String(errorData.message);
        }
    } catch (e) {}
    if (!message && rawText) message = String(rawText);
    message = message.replace(/\s+/g, " ").trim();
    return message.length > 400 ? message.substring(0, 400) + "..." : message;
}

// Một số máy chủ trả HTTP 200 nhưng thân là {"error":{...}} hoặc {"success":false,"errors":[...]}.
function translationLlmBodyError(data) {
    if (data && !data.candidates && !data.choices && (data.error || (data.success === false && data.errors))) {
        return translationErrorMessage(data, "") || "Máy chủ trả về lỗi không rõ";
    }
    return "";
}

function translationOpenAIExtractText(data) {
    if (!data || !data.choices || data.choices.length === 0) return "";
    var choice = data.choices[0] || {};
    var content = choice.message ? choice.message.content : undefined;
    var out = "";
    if (typeof content === "string") {
        out = content;
    } else if (Array.isArray(content)) {
        for (var i = 0; i < content.length; i++) {
            var part = content[i];
            if (part && typeof part.text === "string") out += part.text;
        }
    } else if (typeof choice.text === "string") {
        out = choice.text;
    }
    // Một số máy chủ nhúng phần suy nghĩ vào content; bỏ đi để không lẫn vào bản dịch.
    return out.replace(/^\s*<think>[\s\S]*?<\/think>\s*/i, "");
}

// Quy về cùng quy ước với Gemini: "length" -> MAX_TOKENS để logic cắt token hiện có tiếp tục dùng được.
function translationOpenAIFinishReason(data) {
    if (data && data.choices && data.choices.length > 0 && data.choices[0].finish_reason) {
        var reason = String(data.choices[0].finish_reason);
        if (reason === "length") return "MAX_TOKENS";
        if (reason === "content_filter") return "CONTENT_FILTER";
        return reason;
    }
    return "";
}

// Bóc đối tượng JSON ra khỏi câu trả lời có kèm lời dẫn hoặc code fence (máy chủ OpenAI không có responseMimeType).
function translationExtractJsonText(value) {
    var text = String(value || "").trim();
    if (!text) return text;
    var first = text.charAt(0);
    if (first === "{" || first === "[") return text;
    var match = text.match(/\{[\s\S]*\}/);
    return match ? match[0] : text;
}
