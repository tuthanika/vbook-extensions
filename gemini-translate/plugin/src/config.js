load('prompts.js');
load('debug-log.js');
load('provider.js');

function translationReadModelCatalog() {
    var prevExecute = typeof execute === "function" ? execute : null;
    try {
        load("model.js");
        return typeof execute === "function" ? execute() : null;
    } finally {
        if (prevExecute) execute = prevExecute;
    }
}

function execute() {
    initializeTranslationPrompts();
    initializeAddressPrompts();
    initializeBypassPrompts();
    translationMigrateApiKeyConfig();

    var config = {};

    // Giao thức máy chủ đang chọn quyết định ô API key và các mục hiển thị bên dưới (mặc định gemini như trước).
    var protocol = translationApiProtocol();
    translationSyncCustomModelCache();
    var aiName = protocol === "openai" ? "AI" : "Gemini";

    // API key remains visible outside the advanced-settings menu.
    // Dùng chế độ nhóm key của vBook (vBook quản lý nhiều nhà cung cấp); mặc định liên kết nhóm Gemini, vẫn nhập thủ công cho OpenAI được.
    config[translationConfigKey("api_key")] = {
        title: "API keys",
        subtitle: "Danh sách API key; có thể nhập thủ công hoặc liên kết nhóm key của vBook (mặc định nhóm Gemini)",
        default: "",
        mode: "list",
        format: "text",
        provider: ["gemini", "openai", "cf"]
    };

    // The app reruns config.js when this dynamic value changes.
    // Keep the selected section in a single setting and show only that section's fields.
    var sectionKey = translationConfigKey("advanced_settings_section");
    var sectionIds = ["basic", "genre_temp", "server", "prompts", "memory", "name_filter"];
    var sectionLabels = ["Cơ bản", "Tùy chỉnh Temp", "Server", "Prompts", "Bộ nhớ dịch", "Lọc Name"];
    config[sectionKey] = {
        title: "Tùy chỉnh nâng cao",
        subtitle: "Chọn nhóm cài đặt muốn xem và chỉnh sửa",
        default: sectionLabels[0],
        values: sectionLabels,
        mode: "select"
    };
    var activeSection = "basic";
    try {
        var savedSection = String(localConfig.getItem(sectionKey) || "").trim();
        // Mục "Gemini" cũ đã đổi tên thành "Server"; giữ lựa chọn đã lưu của người dùng.
        if (savedSection === "gemini" || savedSection === "Gemini") savedSection = "server";
        var savedSectionIndex = sectionIds.indexOf(savedSection);
        if (savedSectionIndex >= 0) {
            // Migrate older stored IDs (basic, genre_temp, ...) to the visible labels.
            activeSection = sectionIds[savedSectionIndex];
            try { localConfig.setItem(sectionKey, sectionLabels[savedSectionIndex]); } catch (sectionWriteErr) {}
        } else {
            savedSectionIndex = sectionLabels.indexOf(savedSection);
            if (savedSectionIndex >= 0) activeSection = sectionIds[savedSectionIndex];
        }
    } catch (sectionReadErr) {}

    var bookInfo = null;
    try {
        bookInfo = localBook.getInfo();
    } catch (e) {}
    var bookId = bookInfo && bookInfo.id ? String(bookInfo.id) : "";
    var bookSettingsToggleKey = "";
    var showBookSettings = false;
    if (bookId) {
        migrateBookTranslationMemory(bookId);
        bookSettingsToggleKey = translationConfigKey("book_settings_visible_" + translationBookHexSuffix(bookId));
        try {
            showBookSettings = String(localConfig.getItem(bookSettingsToggleKey) || "false") === "true";
        } catch (bookSettingsErr) {}
    }

    // CƠ BẢN
    if (activeSection === "basic") {
        config[translationConfigKey("temperature")] = {
            title: "Temp gốc",
            subtitle: "0.0 - 2.0; mặc định mọi truyện dùng mức này, hoặc khi bật Tự động temp theo thể loại mà thể loại đó chưa có temp đặt sẵn",
            default: "0.2",
            mode: "input",
            format: "number"
        };
        config[translationConfigKey("max_output_tokens")] = {
            title: "Số token đầu ra tối đa",
            default: "16384",
            mode: "input",
            format: "number"
        };
        // Gemini gửi thinkingConfig, OpenAI gửi reasoning_effort. "none" = tắt suy nghĩ nếu model tắt được (không thì dùng mặc định của model); "default" = không gửi tham số. OpenAI mặc định "default".
        config[translationConfigKey("thinking_level")] = {
            title: "Mức suy nghĩ: low nhanh, high kỹ nhưng rất chậm, default theo model (không gửi tham số), none tắt suy nghĩ (model không tắt được thì dùng mặc định của model); Gemma 4 chỉ high là bật",
            default: protocol === "openai" ? "default" : "low",
            values: ["low", "minimal", "medium", "high", "default", "none"],
            mode: "select"
        };
    }

    // TEMP TUỲ CHỈNH
    if (activeSection === "genre_temp") {
        var styleOptions = translationAvailableStyleIds();
        var defaultTargetStyle = styleOptions.indexOf("tu-nhien") >= 0 ? "tu-nhien" : (styleOptions[0] || "tu-nhien");
        var currentTargetStyle = String(localConfig.getItem(translationConfigKey(GENRE_TEMP_TARGET_STYLE_KEY)) || defaultTargetStyle).trim() || defaultTargetStyle;
        var baseTemp = parseFloat(String(localConfig.getItem(translationConfigKey("temperature")) || "0.2"));
        if (isNaN(baseTemp)) baseTemp = 0.2;

        var styleTitles = [];
        for (var si = 0; si < styleOptions.length; si++) {
            var eff = translationEffectiveGenreTemperature(styleOptions[si], baseTemp);
            var mark = eff.source === "custom" ? " (đã chỉnh)" : (eff.source === "base" ? " (temp gốc)" : "");
            styleTitles.push(styleOptions[si] + " — " + eff.value + mark);
        }

        config[translationConfigKey(GENRE_TEMP_TARGET_STYLE_KEY)] = {
            title: "Chỉnh temp theo thể loại — Chọn thể loại",
            default: defaultTargetStyle,
            values: styleOptions,
            titles: styleTitles,
            mode: "select"
        };

        var curDef = translationDefaultGenreTemperature(currentTargetStyle);
        var defText = curDef !== null ? String(curDef) : ("chưa có, dùng temp gốc " + baseTemp);
        config[translationConfigKey(translationGenreTempModeKey(currentTargetStyle))] = {
            title: "Temp của [" + currentTargetStyle + "] — chế độ",
            default: "default",
            values: ["default", "custom"],
            titles: ["Dùng mặc định của code (" + defText + ")", "Tự nhập temp riêng"],
            mode: "select"
        };
        if (translationGenreTempIsCustom(currentTargetStyle)) {
            config[translationConfigKey(translationGenreTempKey(currentTargetStyle))] = {
                title: "Temp tự nhập của [" + currentTargetStyle + "] (0.0 - 2.0)",
                default: String(curDef !== null ? curDef : baseTemp),
                mode: "input",
                format: "number"
            };
        }

    }

    // SERVER
    if (activeSection === "server") {
        config[translationConfigKey(API_PROTOCOL_KEY)] = {
            title: "Giao thức máy chủ",
            subtitle: "Mặc định Gemini (Google). Chọn OpenAI để dùng máy chủ tương thích OpenAI Chat Completions (OpenAI, OpenRouter, DeepSeek, proxy tự dựng...).",
            default: "gemini",
            values: ["gemini", "openai"],
            titles: ["Gemini (Google)", "OpenAI (tương thích)"],
            mode: "select"
        };

        if (protocol === "openai") {
            config[translationConfigKey(OPENAI_BASE_URL_KEY)] = {
                title: "URL giao thức tương thích OpenAI",
                subtitle: "Ví dụ " + OPENAI_DEFAULT_BASE_URL + " ; tự nối /chat/completions nên không cần ghi phần này (ghi sẵn cũng được)",
                default: OPENAI_DEFAULT_BASE_URL,
                mode: "input",
                format: "text"
            };
            config[translationConfigKey(OPENAI_CUSTOM_MODELS_KEY)] = {
                title: "Model tuỳ chỉnh",
                subtitle: "Mỗi dòng một model (xuống dòng để thêm nhiều model); tự nối vào danh sách model có sẵn. Mở lại màn chọn model để thấy danh sách mới",
                default: "",
                mode: "input",
                format: "text"
            };
        } else {
            config[translationConfigKey("enable_safety_filter")] = {
                title: "Bật bộ lọc an toàn Gemini",
                subtitle: "Mặc định tắt; khi tắt sẽ gửi BLOCK_NONE cho harassment, hate speech, sexually explicit và dangerous content",
                default: "false",
                mode: "toggle"
            };
        }
        config[translationConfigKey("retry_untranslated_chinese")] = {
            title: "Tự sửa phần tiếng Trung còn sót",
            subtitle: "Gom các cụm tiếng Trung còn sót và gọi " + aiName + " đúng 1 lần; nếu lần sửa lỗi thì giữ nguyên bản dịch ban đầu",
            default: "true",
            mode: "toggle"
        };
        config[translationConfigKey("translate_table_of_content")] = {
            title: "Dùng " + aiName + " dịch mục lục",
            subtitle: "Tắt: dùng QT (Trung → Việt), sau đó Baidu; ngôn ngữ Baidu không hỗ trợ sẽ dùng " + aiName,
            default: "false",
            mode: "toggle"
        };
        config[translationConfigKey("translate_detail")] = {
            title: "Dùng " + aiName + " dịch chi tiết",
            subtitle: "Tắt: dùng QT (Trung → Việt), sau đó Baidu; ngôn ngữ Baidu không hỗ trợ sẽ dùng " + aiName,
            default: "false",
            mode: "toggle"
        };
        config[translationConfigKey("translate_discovery")] = {
            title: "Dùng " + aiName + " dịch khám phá",
            subtitle: "Tắt: dùng QT (Trung → Việt), sau đó Baidu; ngôn ngữ Baidu không hỗ trợ sẽ dùng " + aiName,
            default: "false",
            mode: "toggle"
        };
        config[translationConfigKey("use_qt_fallback")] = {
            title: "Ưu tiên QT khi dịch bổ sung",
            subtitle: "Chỉ áp dụng cho nội dung tiếng Trung sang tiếng Việt; nếu tắt hoặc QT không dùng được sẽ chuyển sang Baidu",
            default: "true",
            mode: "toggle"
        };
    }

    // PROMPT: only global system prompt and shared prompt libraries. Per-book selections are above the menu.
    if (activeSection === "prompts") {
        config[translationConfigKey("system_prompt")] = {
            title: "Prompt hệ thống dịch thuật",
            subtitle: "Có thể sửa toàn bộ hướng dẫn; giữ các biến {source_language}, {target_language}, {style_prompt}, {tone_prompt}, {address_prompt}, {source_prompt}, {custom_instruction} và {memory_prompt} nếu muốn dùng dữ liệu tương ứng",
            default: translationDefaultSystemPrompt(),
            mode: "input",
            format: "text"
        };
        config.translation_prompts = {
            title: "Thư viện bối cảnh / quy ước thể loại",
            subtitle: "Dùng chung cho mọi truyện; chỉ mô tả bối cảnh và quy ước thuật ngữ, không đặt xưng hô hoặc giọng cảm xúc",
            mode: "database"
        };
        config.address_prompts = {
            title: "Thư viện yêu cầu xưng hô",
            subtitle: "Danh sách quy ước độc lập; key là ID, value chỉ điều khiển đại từ, danh xưng, kính ngữ và cách gọi",
            mode: "database"
        };
        config.bypass_prompts = {
            title: "Thư viện prompt lách bộ lọc",
            subtitle: "Danh sách prompt lách bộ lọc; key là ID, value là nội dung prompt dạng văn bản thuần; có thể thêm mới, sửa hoặc xoá",
            mode: "database"
        };

        var defaultBypassValues = ["none"];
        var defaultBypassTitles = ["Tắt (không dùng prompt lách mặc định)"];
        try {
            var defBypassTotal = localDatabase.count(BYPASS_PROMPT_SCOPE, BYPASS_PROMPT_TABLE);
            var defBypassRows = localDatabase.list(BYPASS_PROMPT_SCOPE, BYPASS_PROMPT_TABLE, 0, Math.min(defBypassTotal, 100));
            for (var dbi = 0; defBypassRows && dbi < defBypassRows.length; dbi++) {
                var dbKey = String(defBypassRows[dbi].key || "").trim();
                if (!dbKey) continue;
                defaultBypassValues.push(dbKey);
                defaultBypassTitles.push(dbKey);
            }
        } catch (defBypassErr) {}

        config[translationConfigKey("default_bypass_prompt")] = {
            title: "Prompt lách mặc định cho mọi truyện",
            subtitle: "Áp dụng khi truyện chưa chọn prompt lách riêng; 'none' để tắt",
            default: "none",
            values: defaultBypassValues,
            titles: defaultBypassTitles,
            mode: "select"
        };

    }

    // BỘ NHỚ DỊCH
    if (activeSection === "memory") {
        config[translationConfigKey("use_translation_memory")] = {
            title: "Sử dụng bộ nhớ dịch",
            subtitle: "Áp dụng tên riêng, địa danh, thuật ngữ và quan hệ đã lưu cho truyện hiện tại; dùng cho mọi cặp ngôn ngữ",
            default: "true",
            mode: "toggle"
        };
        config[translationConfigKey("auto_translation_memory")] = {
            title: "Tự động học bộ nhớ dịch",
            subtitle: "Tự lưu thực thể mới khi dịch chương; chỉ hoạt động khi Sử dụng bộ nhớ dịch đang bật",
            default: "true",
            mode: "toggle"
        };
        config[translationConfigKey(AUTO_MEMORY_USE_TRANSLATION_MODEL_KEY)] = {
            title: "Tự động học dùng chung model đang dịch",
            subtitle: "Mặc định tắt (dùng model chuyên phân tích tên); bật để dùng chính model đang dịch chương. ",
            default: "false",
            mode: "toggle"
        };

        try {
            var exportedMemoryJson = String(localConfig.getItem(translationConfigKey("exported_memory_json")) || localStorage.getItem("exported_memory_json") || "").trim();
            if (exportedMemoryJson) {
                config[translationConfigKey("exported_memory_json")] = {
                    title: "JSON bộ nhớ dịch đã xuất (Debug)",
                    subtitle: "Dữ liệu từ action Xuất bộ nhớ dịch; chạm để chọn tất cả và copy",
                    default: exportedMemoryJson,
                    mode: "input",
                    format: "text"
                };
            }
        } catch (eExportView) {}
    }

    // LỌC NAME
    if (activeSection === "name_filter") {
        config[translationConfigKey("memory_analysis_chapters")] = {
            title: "Số chương phân tích",
            subtitle: "Action sẽ đọc từ chương đang đọc và các chương kế sau, tối đa theo số lượng này",
            default: "5",
            mode: "input",
            format: "number"
        };
        var modelOpts = translationAvailableModelOptions();
        var promptConfigKey = translationConfigKey(MEMORY_ANALYSIS_PROMPT_KEY);
        var defaultAnalysisPrompt = translationDefaultAnalysisPromptTemplate();
        try {
            var existingPrompt = localConfig.getItem(promptConfigKey);
            if (existingPrompt === null || existingPrompt === undefined || String(existingPrompt).trim() === "") {
                localConfig.setItem(promptConfigKey, defaultAnalysisPrompt);
            }
        } catch (promptInitErr) {}

        var currentAnalysisModel = "";
        try {
            currentAnalysisModel = String(localConfig.getItem(translationConfigKey(MEMORY_ANALYSIS_MODEL_KEY)) || "").trim();
        } catch (modelReadErr) {}
        var safeDefaultModel = modelOpts.ids.indexOf(currentAnalysisModel) >= 0
            ? currentAnalysisModel
            : ANALYSIS_DEFAULT_MODEL;

        config[translationConfigKey(MEMORY_ANALYSIS_MODEL_KEY)] = {
            title: "Model phân tích tên & quan hệ",
            subtitle: "Danh sách lấy từ model.js; mặc định " + ANALYSIS_DEFAULT_MODEL,
            default: safeDefaultModel,
            values: modelOpts.ids,
            titles: modelOpts.titles,
            mode: "select"
        };
        config[translationConfigKey(MEMORY_ANALYSIS_TEMP_KEY)] = {
            title: "Temperature phân tích tên & quan hệ",
            subtitle: "0.0 - 2.0; mặc định " + ANALYSIS_DEFAULT_TEMPERATURE,
            default: String(ANALYSIS_DEFAULT_TEMPERATURE),
            mode: "input",
            format: "number"
        };
        config[promptConfigKey] = {
            title: "Prompt phân tích tên & quan hệ",
            subtitle: "Tự nạp mẫu mặc định nếu chưa có; nếu xóa trắng toàn bộ và lưu sẽ tự khôi phục prompt mặc định. Hỗ trợ {source_language}, {target_language}, {max_entities}",
            default: defaultAnalysisPrompt,
            mode: "input",
            format: "text"
        };
    }

    // Nhật ký là thiết lập chung, luôn nằm ngoài các nhóm; công tắc truyện đặt ngay sau nó.
    config[translationConfigKey("enable_debug_log")] = {
        title: "Bật nhật ký dịch (Debug log)",
        subtitle: "Mặc định tắt; khi bật lưu nhật ký tổng gọn, chỉ gồm thông tin xử lý và lỗi quan trọng. Không lưu raw Trung, bản dịch hoặc nội dung prompt/bộ nhớ.",
        default: "false",
        mode: "toggle"
    };

    if (bookId) {
        config[bookSettingsToggleKey] = {
            title: "Hiện thiết lập riêng cho truyện này",
            subtitle: "Bật để hiển thị các thiết lập dịch, xưng hô, giọng kể và prompt lách dành riêng cho truyện hiện tại; tắt chỉ ẩn mục, không xóa giá trị đã lưu",
            default: "false",
            mode: "toggle"
        };

        if (showBookSettings) {
            config[translationConfigKey(translationBookAutoTempConfigKey(bookId))] = {
                title: "Tự động temp theo thể loại (riêng truyện này)",
                subtitle: "Tắt: dùng Temperature gốc; Bật: dùng temp theo thể loại dịch đang chọn (nếu thể loại chưa có temp đặt sẵn thì dùng Temperature gốc)",
                default: "false",
                mode: "toggle"
            };

            config[translationConfigKey(translationBookPromptConfigKey(bookId))] = {
                title: "Yêu cầu dịch riêng cho truyện",
                subtitle: "Chỉ chứa yêu cầu nội dung riêng của truyện; không dùng thay yêu cầu xưng hô hoặc giọng thể loại",
                default: "",
                mode: "input",
                format: "text"
            };

            var addressValues = ["none"];
            var addressTitles = ["Tắt (dịch bình thường)"];
            try {
                var addrTotal = localDatabase.count(ADDRESS_PROMPT_SCOPE, ADDRESS_PROMPT_TABLE);
                var addrRows = localDatabase.list(ADDRESS_PROMPT_SCOPE, ADDRESS_PROMPT_TABLE, 0, Math.min(addrTotal, 100));
                for (var ai = 0; addrRows && ai < addrRows.length; ai++) {
                    var aKey = String(addrRows[ai].key || "").trim();
                    if (!aKey) continue;
                    addressValues.push(aKey);
                    addressTitles.push(aKey);
                }
            } catch (addrErr) {}

            config[translationConfigKey(translationBookAddressConfigKey(bookId))] = {
                title: "Yêu cầu xưng hô (riêng truyện này)",
                subtitle: "Chọn quy ước xưng hô độc lập với thể loại và giọng kể; AI đọc nguyên tác/ngữ cảnh trước và áp dụng preset khi phù hợp",
                default: "none",
                values: addressValues,
                titles: addressTitles,
                mode: "select"
            };

            var toneDefinitions = translationDefaultToneDefinitions();
            var toneValues = [];
            var toneTitles = [];
            for (var ti = 0; ti < toneDefinitions.length; ti++) {
                toneValues.push(toneDefinitions[ti].id);
                toneTitles.push(toneDefinitions[ti].name);
            }
            config[translationConfigKey(translationToneConfigKey(bookId))] = {
                title: "Sắc thái văn phong / giọng kể (riêng truyện này)",
                subtitle: "Độc lập với yêu cầu xưng hô. Chọn hài hước, u ám, căng thẳng...; Mặc định tuân thủ giọng điệu nguyên tác; các sắc thái khác nhấn thêm giọng đó nhưng không thêm chi tiết mới",
                default: "mac-dinh",
                values: toneValues,
                titles: toneTitles,
                mode: "select"
            };

            var bypassValues = ["none", "default"];
            var bypassTitles = ["Tắt (không dùng prompt lách)", "Dùng mặc định toàn cục"];
            try {
                var bypassTotal = localDatabase.count(BYPASS_PROMPT_SCOPE, BYPASS_PROMPT_TABLE);
                var bypassRows = localDatabase.list(BYPASS_PROMPT_SCOPE, BYPASS_PROMPT_TABLE, 0, Math.min(bypassTotal, 100));
                for (var bi = 0; bypassRows && bi < bypassRows.length; bi++) {
                    var bKey = String(bypassRows[bi].key || "").trim();
                    if (!bKey) continue;
                    bypassValues.push(bKey);
                    bypassTitles.push(bKey);
                }
            } catch (bypassErr) {}

            config[translationConfigKey(translationBypassPromptConfigKey(bookId))] = {
                title: "Prompt lách bộ lọc (riêng truyện này)",
                subtitle: "Chọn prompt lách bộ lọc cho truyện này; 'Dùng mặc định toàn cục' để theo cài đặt chung; quản lý prompt trong 'Thư viện prompt lách bộ lọc'",
                default: "default",
                values: bypassValues,
                titles: bypassTitles,
                mode: "select"
            };
        }

        // Giữ bộ nhớ dịch của truyện ở vị trí cuối cùng, kể cả khi nhóm thiết lập riêng đang tắt.
        config[bookId] = {
            title: "Bộ nhớ dịch theo truyện",
            subtitle: "Tên riêng, địa danh, thuật ngữ và quan hệ do Gemini ghi nhớ riêng cho truyện này; có thể thêm, sửa hoặc xóa thủ công",
            mode: "database"
        };
    }

    // Clear stale debug logs regardless of which section is currently visible.
    try {
        if (localConfig.getItem(translationConfigKey("enable_debug_log")) !== "true") debugLogClearAll();
    } catch (e) {}

    return Response.success(config);
}

function migrateBookTranslationMemory(bookId) {
    if (!bookId) return;
    try {
        var oldTotal = localDatabase.count(bookId, TRANSLATION_MEMORY_TABLE);
        if (!oldTotal || oldTotal <= 0) return;

        var oldRows = localDatabase.list(bookId, TRANSLATION_MEMORY_TABLE, 0, Math.min(oldTotal, 2000));
        if (!oldRows || oldRows.length === 0) return;

        var existingKeys = {};
        var newTotal = localDatabase.count("", bookId);
        if (newTotal > 0) {
            var newRows = localDatabase.list("", bookId, 0, Math.min(newTotal, 2000));
            for (var ni = 0; newRows && ni < newRows.length; ni++) {
                existingKeys[String(newRows[ni].key || "")] = true;
            }
        }

        var toInsert = [];
        for (var oi = 0; oi < oldRows.length; oi++) {
            var k = String(oldRows[oi].key || "");
            if (!k || existingKeys[k]) continue;
            toInsert.push({ key: k, value: String(oldRows[oi].value || "") });
        }
        if (toInsert.length > 0) {
            localDatabase.upsertAll("", bookId, toInsert);
        }
        localDatabase.clear(bookId, TRANSLATION_MEMORY_TABLE);
    } catch (e) {}
}

function initializeTranslationPrompts() {
    try {
        var defaults = translationDefaultPrompts();
        var rows = [];
        var total = localDatabase.count(TRANSLATION_PROMPT_SCOPE, TRANSLATION_PROMPT_TABLE);
        if (total === 0) {
            for (var style in defaults) {
                if (!defaults.hasOwnProperty(style)) continue;
                rows.push({ key: style, value: defaults[style] });
            }
        } else {
            var storedPrompts = {};
            var storedRows = localDatabase.list(
                TRANSLATION_PROMPT_SCOPE,
                TRANSLATION_PROMPT_TABLE,
                0,
                total
            );
            for (var rowIndex = 0; storedRows && rowIndex < storedRows.length; rowIndex++) {
                storedPrompts[String(storedRows[rowIndex].key || "")] = String(storedRows[rowIndex].value || "");
            }
            var definitions = translationDefaultStyleDefinitions();
            for (var index = 0; index < definitions.length; index++) {
                var definition = definitions[index];
                var stored = storedPrompts[definition.id];
                if (stored === translationLegacyPrompt(definition.rule) ||
                    (definition.id === "tu-nhien" && stored === undefined)) {
                    rows.push({ key: definition.id, value: definition.rule });
                }
            }
        }
        if (rows.length > 0) localDatabase.upsertAll(TRANSLATION_PROMPT_SCOPE, TRANSLATION_PROMPT_TABLE, rows);
    } catch (e) {}
}