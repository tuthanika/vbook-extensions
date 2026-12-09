// model.js được app chạy độc lập (có thể rất thường xuyên) và cũng được config.js nạp lại để lấy danh sách.
// Vì vậy file này tự đọc config bằng vài dòng nhỏ, KHÔNG nạp prompts.js/provider.js (prompts.js ~90KB, nạp mỗi lần sẽ làm các menu cài đặt chậm).
var MODEL_CATALOG_CACHE_KEY = "openai_custom_models_cache";

function modelCatalogReadConfig(key) {
    var generation = 0;
    try { generation = parseInt(localStorage.getItem("translation_config_generation"), 10); } catch (e) {}
    if (isNaN(generation) || generation < 0) generation = 0;
    // Không bọc try: nếu môi trường không có localConfig thì ném lỗi để chuyển sang bộ nhớ đệm bên dưới.
    var value = localConfig.getItem(generation > 0 ? "g" + generation + "_" + key : key);
    return value === null || value === undefined ? "" : String(value);
}

// Model tuỳ chỉnh (mỗi dòng một model) chỉ áp dụng khi giao thức là OpenAI. Nếu script này không đọc được config thì dùng
// danh sách đã được config.js/translate.js ghi sẵn vào localStorage (translationSyncCustomModelCache).
function modelCatalogCustomIds() {
    var lines = null;
    try {
        var protocol = modelCatalogReadConfig("api_protocol").trim().toLowerCase();
        lines = protocol === "openai" ? modelCatalogReadConfig("openai_custom_models").split(/\r?\n/) : [];
    } catch (e) {
        lines = null;
    }
    if (lines === null) {
        try { lines = JSON.parse(String(localStorage.getItem(MODEL_CATALOG_CACHE_KEY) || "[]")); } catch (e2) { lines = []; }
        if (!Array.isArray(lines)) lines = [];
    }
    var ids = [];
    for (var i = 0; i < lines.length; i++) {
        var id = String(lines[i] || "").trim();
        if (id && ids.indexOf(id) < 0) ids.push(id);
    }
    return ids;
}

function execute() {
    var models = [
        {
            id: "gemini-3.5-flash-lite",
            name: "Gemini 3.5 Flash-Lite",
            description: "Mặc định; nhanh và tiết kiệm nhất cho khối lượng dịch lớn",
            isNetworkRequired: true
        },
        {
            id: "gemini-3.6-flash",
            name: "Gemini 3.6 Flash",
            description: "Cân bằng chất lượng, tốc độ và chi phí",
            isNetworkRequired: true
        },
        {
            id: "gemini-3.8-flash",
            name: "Gemini 3.8 Flash",
            description: "Flash thông minh nhất, dịch kỹ hơn",
            isNetworkRequired: true
        },
        {
            id: "gemini-4-hydrogen",
            name: "Gemini 4 Hydrogen",
            description: "Gemini 4 nhanh và rẻ nhất; có free tier",
            isNetworkRequired: true
        },
        {
            id: "gemini-4-argon",
            name: "Gemini 4 Argon",
            description: "Gần bằng Carbon nhưng nhanh hơn; cần tài khoản trả phí",
            isNetworkRequired: true
        },
        {
            id: "gemini-4-carbon",
            name: "Gemini 4 Carbon",
            description: "Model mạnh nhất; chậm, đắt và cần tài khoản trả phí",
            isNetworkRequired: true
        },
        {
            id: "gemini-3-flash-preview",
            name: "Gemini 3 Flash Preview",
            description: "Bản preview, chất lượng cao với chi phí thấp",
            isNetworkRequired: true
        },
        {
            id: "gemini-3.1-pro-preview",
            name: "Gemini 3.1 Pro Preview",
            description: "Bản preview, chất lượng cao; cần tài khoản có quota Pro",
            isNetworkRequired: true
        },
        {
            id: "gemini-3.1-flash-lite",
            name: "Gemini 3.1 Flash-Lite",
            description: "Sắp ngừng (7/5/2027); nên chuyển sang 3.5 Flash-Lite",
            isNetworkRequired: true
        },
        {
            id: "gemini-2.5-flash",
            name: "Gemini 2.5 Flash",
            description: "Ngừng 1/12/2026, tự chuyển sang 3.5 Flash-Lite",
            isNetworkRequired: true
        },
        {
            id: "gemini-2.5-flash-lite",
            name: "Gemini 2.5 Flash-Lite",
            description: "Chỉ dùng được với tài khoản còn quyền truy cập Gemini 2.5",
            isNetworkRequired: true
        },
        {
            id: "gemini-2.5-pro",
            name: "Gemini 2.5 Pro",
            description: "Ngừng 1/12/2026, tự chuyển sang 3.8 Flash",
            isNetworkRequired: true
        },
        {
            id: "gemma-4-31b-it",
            name: "Gemma 4 31B",
            description: "Model mở của Google; suy nghĩ chỉ bật (high) hoặc tắt",
            isNetworkRequired: true
        },
        {
            id: "gemma-4-26b-a4b-it",
            name: "Gemma 4 26B A4B",
            description: "Gemma 4 MoE, nhanh hơn 31B; suy nghĩ chỉ bật (high) hoặc tắt",
            isNetworkRequired: true
        }
    ];

    // Model tuỳ chỉnh (giao thức OpenAI) tự nối vào cuối danh sách có sẵn; bỏ qua id trùng.
    try {
        var customIds = modelCatalogCustomIds();
        var existing = {};
        for (var i = 0; i < models.length; i++) existing[models[i].id] = true;
        for (var j = 0; j < customIds.length; j++) {
            if (existing[customIds[j]]) continue;
            existing[customIds[j]] = true;
            models.push({
                id: customIds[j],
                name: customIds[j],
                description: "Model tuỳ chỉnh (giao thức OpenAI)",
                isNetworkRequired: true
            });
        }
    } catch (e) {}
    return Response.success(models);
}
