load('prompts.js');

function translationReadModelCatalog() {
    var prevExecute = typeof execute === "function" ? execute : null;
    try {
        load("model.js");
        return typeof execute === "function" ? execute() : null;
    } finally {
        if (prevExecute) execute = prevExecute;
    }
}

function configIsEnabled(key, defaultValue) {
    try {
        var raw = localConfig.getItem(translationConfigKey(key));
        if (raw === null || raw === undefined || raw === "") return Boolean(defaultValue);
        return String(raw) === "true";
    } catch (e) {
        return Boolean(defaultValue);
    }
}

function execute() {
    initializeTranslationPrompts();
    initializeAddressPrompts();
    initializeBypassPrompts();
    translationSyncSelectedGenreTemp();

    var config = {};
    config[translationConfigKey("api_key")] = {
        title: "Gemini API keys",
        subtitle: "Danh sách API key; tự chuyển key khi hết quota",
        default: "",
        mode: "list",
        format: "text"
    };
    config[translationConfigKey("temperature")] = {
        title: "Temperature (gốc)",
        subtitle: "0.0 - 2.0; mặc định mọi truyện dùng mức này, hoặc khi bật Tự động temp theo thể loại ở truyện mà thể loại đó chưa có temp đặt sẵn",
        default: "0.2",
        mode: "input",
        format: "number"
    };

    var showGenreTempGroup = configIsEnabled(GROUP_GENRE_TEMP_KEY, false);
    config[translationConfigKey(GROUP_GENRE_TEMP_KEY)] = {
        title: "[Nhóm] Chỉnh temp theo thể loại",
        subtitle: "Bật để hiện chọn thể loại, mức temp và bảng JSON temp theo thể loại",
        default: "false",
        mode: "toggle"
    };

    if (showGenreTempGroup) {
        var styleOptions = translationAvailableStyleIds();
        var defaultTargetStyle = styleOptions.indexOf("lich-su-quan-su") >= 0 ? "lich-su-quan-su" : (styleOptions[0] || "tu-nhien");
        var currentTargetStyle = String(localConfig.getItem(translationConfigKey(GENRE_TEMP_TARGET_STYLE_KEY)) || defaultTargetStyle).trim() || defaultTargetStyle;
        var rawMap = String(localConfig.getItem(translationConfigKey(GENRE_TEMP_MAP_KEY)) || "").trim();
        var baseTemp = parseFloat(String(localConfig.getItem(translationConfigKey("temperature")) || "0.2"));
        if (isNaN(baseTemp)) baseTemp = 0.2;

        // FIX: ô chọn thể loại hiện luôn temp đang hiệu lực của từng thể loại ngay trong danh sách (config vBook là tĩnh,
        // không tự nạp lại khi đổi lựa chọn, nên hiển thị cả bảng ở đây thay cho việc "tự load giá trị khi chọn").
        var styleTitles = [];
        for (var si = 0; si < styleOptions.length; si++) {
            var eff = translationEffectiveGenreTemperature(styleOptions[si], rawMap, baseTemp);
            var mark = eff.source === "custom" ? " (đã chỉnh)" : (eff.source === "base" ? " (temp gốc)" : "");
            styleTitles.push(styleOptions[si] + " — " + eff.value + mark);
        }
        var curEff = translationEffectiveGenreTemperature(currentTargetStyle, rawMap, baseTemp);
        var curDef = translationDefaultGenreTemperature(currentTargetStyle);

        config[translationConfigKey(GENRE_TEMP_TARGET_STYLE_KEY)] = {
            title: "Chỉnh temp theo thể loại — Chọn thể loại",
            subtitle: "Danh sách hiện temp đang dùng của từng thể loại. Chọn thể loại cần đổi rồi nhập số ở mục dưới và lưu",
            default: defaultTargetStyle,
            values: styleOptions,
            titles: styleTitles,
            mode: "select"
        };
        config[translationConfigKey(GENRE_TEMP_TARGET_VALUE_KEY)] = {
            title: "Chỉnh temp theo thể loại — Mức temp mới (0.0 - 2.0)",
            subtitle: "Thể loại đang chọn hiện dùng " + curEff.value + (curDef !== null ? " (mặc định code: " + curDef + ")" : "") +
                ". Nhập số mới rồi lưu; nhập -1 để về mặc định. Ô tự xóa trống sau khi áp dụng (mở lại cài đặt để thấy)",
            default: "",
            mode: "input",
            format: "number"
        };
        config[translationConfigKey(GENRE_TEMP_MAP_KEY)] = {
            title: "Temp đã tự chỉnh theo thể loại (JSON)",
            subtitle: "Chỉ chứa thể loại bạn đã đổi, thể loại khác dùng mặc định trong code. Có thể sửa trực tiếp, xóa mục để về mặc định",
            default: "{}",
            mode: "input",
            format: "text"
        };
    }

    var showGeminiAdvancedGroup = configIsEnabled(GROUP_GEMINI_ADVANCED_KEY, false);
    config[translationConfigKey(GROUP_GEMINI_ADVANCED_KEY)] = {
        title: "[Nhóm] Gemini nâng cao",
        subtitle: "Bật để hiện mức suy nghĩ, token tối đa, bộ lọc an toàn, tự sửa chữ Hán sót, dùng Gemini dịch mục lục/chi tiết/khám phá, ưu tiên QT và nhật ký dịch",
        default: "false",
        mode: "toggle"
    };

    if (showGeminiAdvancedGroup) {
        config[translationConfigKey("max_output_tokens")] = {
            title: "Số token đầu ra tối đa",
            default: "16384",
            mode: "input",
            format: "number"
        };
        config[translationConfigKey("thinking_level")] = {
            title: "Mức suy nghĩ (Gemini 3 trở lên): low nhanh, high kỹ nhưng rất chậm, default theo model; Gemma 4 chỉ high là bật",
            default: "low",
            values: ["low", "minimal", "medium", "high", "default"],
            mode: "select"
        };
        config[translationConfigKey("enable_safety_filter")] = {
            title: "Bật bộ lọc an toàn Gemini",
            subtitle: "Mặc định tắt; khi tắt sẽ gửi BLOCK_NONE cho harassment, hate speech, sexually explicit và dangerous content",
            default: "false",
            mode: "toggle"
        };
        config[translationConfigKey("retry_untranslated_chinese")] = {
            title: "Tự sửa phần tiếng Trung còn sót",
            subtitle: "Gom các cụm tiếng Trung còn sót và gọi Gemini đúng 1 lần; nếu lần sửa lỗi thì giữ nguyên bản dịch ban đầu",
            default: "true",
            mode: "toggle"
        };
        config[translationConfigKey("translate_table_of_content")] = {
            title: "Dùng Gemini dịch mục lục",
            subtitle: "Tắt: dùng QT (Trung → Việt), sau đó Baidu; ngôn ngữ Baidu không hỗ trợ sẽ dùng Gemini",
            default: "false",
            mode: "toggle"
        };
        config[translationConfigKey("translate_detail")] = {
            title: "Dùng Gemini dịch chi tiết",
            subtitle: "Tắt: dùng QT (Trung → Việt), sau đó Baidu; ngôn ngữ Baidu không hỗ trợ sẽ dùng Gemini",
            default: "false",
            mode: "toggle"
        };
        config[translationConfigKey("translate_discovery")] = {
            title: "Dùng Gemini dịch khám phá",
            subtitle: "Tắt: dùng QT (Trung → Việt), sau đó Baidu; ngôn ngữ Baidu không hỗ trợ sẽ dùng Gemini",
            default: "false",
            mode: "toggle"
        };
        config[translationConfigKey("use_qt_fallback")] = {
            title: "Ưu tiên QT khi dịch bổ sung",
            subtitle: "Chỉ áp dụng cho nội dung tiếng Trung sang tiếng Việt; nếu tắt hoặc QT không dùng được sẽ chuyển sang Baidu",
            default: "true",
            mode: "toggle"
        };
        config[translationConfigKey("enable_debug_log")] = {
            title: "Bật nhật ký dịch (Debug log)",
            subtitle: "Mặc định tắt; khi bật sẽ lưu tối đa 20 dòng log gần nhất để kiểm tra bằng action Xem nhật ký dịch",
            default: "false",
            mode: "toggle"
        };
    }

    config[translationConfigKey("system_prompt")] = {
        title: "Prompt hệ thống dịch thuật",
        subtitle: "Có thể sửa toàn bộ hướng dẫn; giữ các biến {source_language}, {target_language}, {style_prompt}, {source_prompt}, {custom_instruction} và {memory_prompt} nếu muốn dùng dữ liệu tương ứng",
        default: translationDefaultSystemPrompt(),
        mode: "input",
        format: "text"
    };

    var showCustomBypassGroup = configIsEnabled(GROUP_CUSTOM_BYPASS_KEY, false);
    config[translationConfigKey(GROUP_CUSTOM_BYPASS_KEY)] = {
        title: "[Nhóm] Tùy chỉnh / Bypass",
        subtitle: "Bật để hiện thư viện prompt phong cách, preset xưng hô, thư viện prompt lách và cấu hình bypass",
        default: "false",
        mode: "toggle"
    };

    if (showCustomBypassGroup) {
        config.translation_prompts = {
            title: "Prompt phong cách dịch truyện",
            subtitle: "Dùng chung cho mọi truyện; khi thêm prompt mới hãy để trống bookId, nhập key là ID style và value là nội dung prompt",
            mode: "database"
        };
        config.address_prompts = {
            title: "Thư viện preset xưng hô / nối custom prompt",
            subtitle: "Danh sách preset; key là ID (ví dụ: co-phong), value là vài dòng nối thêm vào custom prompt của truyện khi được chọn",
            mode: "database"
        };
        config.bypass_prompts = {
            title: "Thư viện prompt lách bộ lọc",
            subtitle: "Danh sách preset; key là ID, value là nội dung prompt dạng văn bản thuần; có thể thêm mới, sửa hoặc xoá",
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
    config[translationConfigKey("memory_analysis_chapters")] = {
        title: "Số chương phân tích",
        subtitle: "Action sẽ đọc từ chương đang đọc và các chương kế sau, tối đa theo số lượng này",
        default: "5",
        mode: "input",
        format: "number"
    };

    var showAdvancedMemory = configIsEnabled(ADVANCED_MEMORY_ANALYSIS_KEY, false);
    config[translationConfigKey(ADVANCED_MEMORY_ANALYSIS_KEY)] = {
        title: "Lọc name nâng cao",
        subtitle: "Mặc định tắt (dùng cấu hình phân tích mặc định); bật để chọn model từ model.js, chỉnh temperature và prompt phân tích",
        default: "false",
        mode: "toggle"
    };
    if (showAdvancedMemory) {
        config[translationConfigKey(AUTO_MEMORY_USE_TRANSLATION_MODEL_KEY)] = {
            title: "Tự động học dùng chung model đang dịch",
            subtitle: "Mặc định tắt (fallback về model chuyên lọc name trong cài đặt phân tích, mặc định gemini-3.5-flash-lite); bật để dùng chính model đang dịch chương",
            default: "false",
            mode: "toggle"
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
        var safeDefaultModel = (modelOpts.ids.indexOf(currentAnalysisModel) >= 0)
            ? currentAnalysisModel
            : (modelOpts.ids.indexOf(ANALYSIS_DEFAULT_MODEL) >= 0 ? ANALYSIS_DEFAULT_MODEL : (modelOpts.ids[0] || ANALYSIS_DEFAULT_MODEL));

        config[translationConfigKey(MEMORY_ANALYSIS_MODEL_KEY)] = {
            title: "Model phân tích tên & quan hệ",
            subtitle: "Danh sách lấy từ model.js; mặc định gemini-3.5-flash-lite",
            default: safeDefaultModel,
            values: modelOpts.ids,
            titles: modelOpts.titles,
            mode: "select"
        };
        config[translationConfigKey(MEMORY_ANALYSIS_TEMP_KEY)] = {
            title: "Temperature phân tích tên & quan hệ",
            subtitle: "0.0 - 2.0; mặc định 0.1",
            default: "0.1",
            mode: "input",
            format: "number"
        };
        config[promptConfigKey] = {
            title: "Prompt phân tích tên & quan hệ",
            subtitle: "Tự nạp mẫu mặc định khi bật lần đầu; nếu xóa trắng toàn bộ và lưu sẽ tự khôi phục prompt mặc định. Hỗ trợ {source_language}, {target_language}, {max_entities}",
            default: defaultAnalysisPrompt,
            mode: "input",
            format: "text"
        };
    }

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

    try {
        if (localConfig.getItem(translationConfigKey("enable_debug_log")) !== "true") {
            localStorage.removeItem("dbg_log");
        }
    } catch (e) {}

    var bookInfo = null;
    try {
        bookInfo = localBook.getInfo();
    } catch (e) {}

    if (bookInfo && bookInfo.id) {
        var bookId = String(bookInfo.id);
        migrateBookTranslationMemory(bookId);
        var bookPromptKey = translationConfigKey(translationBookPromptConfigKey(bookId));
        config[bookPromptKey] = {
            title: "Yêu cầu dịch riêng cho truyện",
            subtitle: "Chỉ áp dụng cho truyện hiện tại; nếu có chọn preset xưng hô bên dưới thì sẽ nối thêm tự động",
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
            title: "Preset xưng hô / nối custom prompt (riêng truyện này)",
            subtitle: "Mặc định tắt; chọn preset (ví dụ: co-phong) để nối thêm vào custom prompt của truyện này",
            default: "none",
            values: addressValues,
            titles: addressTitles,
            mode: "select"
        };

        config[translationConfigKey(translationBookAutoTempConfigKey(bookId))] = {
            title: "Tự động temp theo thể loại (riêng truyện này)",
            subtitle: "Tắt: dùng Temperature gốc; Bật: dùng temp theo thể loại dịch đang chọn (nếu thể loại chưa có temp đặt sẵn thì dùng Temperature gốc)",
            default: "false",
            mode: "toggle"
        };

        if (showCustomBypassGroup) {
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

            var bypassSelectKey = translationConfigKey(translationBypassPromptConfigKey(bookId));
            config[bypassSelectKey] = {
                title: "Prompt lách bộ lọc (riêng truyện này)",
                subtitle: "Chọn preset cho truyện này; 'Dùng mặc định toàn cục' để theo cài đặt chung; quản lý preset trong 'Thư viện prompt lách bộ lọc'",
                default: "default",
                values: bypassValues,
                titles: bypassTitles,
                mode: "select"
            };
        }

        config[bookId] = {
            title: "Bộ nhớ dịch theo truyện",
            subtitle: "Tên riêng, địa danh, thuật ngữ và quan hệ do Gemini ghi nhớ riêng cho truyện này; có thể thêm, sửa hoặc xóa thủ công",
            mode: "database"
        };
    }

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
