load('prompts.js');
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
    translationMigrateApiKeyConfig();

    var config = {};
    config[translationConfigKey("api_key")] = {
        title: "Gemini API keys",
        subtitle: "Danh sách API key; tự chuyển key khi hết quota",
        default: "",
        mode: "list",
        format: "text",
        provider: "gemini"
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
        subtitle: "Bật để hiện chọn thể loại và ô chỉnh temp của thể loại đó",
        default: "false",
        mode: "toggle"
    };

    if (showGenreTempGroup) {
        var styleOptions = translationAvailableStyleIds();
        var defaultTargetStyle = styleOptions.indexOf("tu-nhien") >= 0 ? "tu-nhien" : (styleOptions[0] || "tu-nhien");
        var currentTargetStyle = String(localConfig.getItem(translationConfigKey(GENRE_TEMP_TARGET_STYLE_KEY)) || defaultTargetStyle).trim() || defaultTargetStyle;
        var baseTemp = parseFloat(String(localConfig.getItem(translationConfigKey("temperature")) || "0.2"));
        if (isNaN(baseTemp)) baseTemp = 0.2;

        // Danh sách chọn hiện temp đang dùng của từng thể loại.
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

        // config.js được app chạy lại sau khi đổi giá trị động, nên phần dưới đổi theo thể loại vừa chọn.
        // Mỗi thể loại có ô chọn chế độ; chỉ khi chọn "custom" mới hiện ô nhập số (xem translationGenreTempModeKey).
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
            subtitle: "Mặc định tắt; khi bật lưu nhật ký tổng gọn, chỉ gồm thông tin xử lý và lỗi quan trọng. Không lưu raw Trung, bản dịch hoặc nội dung prompt/bộ nhớ.",
            default: "false",
            mode: "toggle"
        };
    }

    config[translationConfigKey("system_prompt")] = {
        title: "Prompt hệ thống dịch thuật",
        subtitle: "Có thể sửa toàn bộ hướng dẫn; giữ các biến {source_language}, {target_language}, {style_prompt}, {tone_prompt}, {address_prompt}, {source_prompt}, {custom_instruction} và {memory_prompt} nếu muốn dùng dữ liệu tương ứng",
        default: translationDefaultSystemPrompt(),
        mode: "input",
        format: "text"
    };

    var showCustomBypassGroup = configIsEnabled(GROUP_CUSTOM_BYPASS_KEY, false);
    config[translationConfigKey(GROUP_CUSTOM_BYPASS_KEY)] = {
        title: "[Nhóm] Tùy chỉnh / Bypass",
        subtitle: "Bật để hiện thư viện prompt phong cách, yêu cầu xưng hô, thư viện prompt lách và cấu hình bypass",
        default: "false",
        mode: "toggle"
    };

    if (showCustomBypassGroup) {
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
        if (localConfig.getItem(translationConfigKey("enable_debug_log")) !== "true") debugLogClearAll();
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
                subtitle: "Chọn prompt lách bộ lọc cho truyện này; 'Dùng mặc định toàn cục' để theo cài đặt chung; quản lý prompt trong 'Thư viện prompt lách bộ lọc'",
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