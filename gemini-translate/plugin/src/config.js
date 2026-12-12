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

function execute() {
    initializePromptLibraries();
    initializeBypassPrompts();
    translationMigrateApiKeyConfig();

    var config = {};

    // API key remains visible outside the advanced-settings menu.
    config[translationConfigKey("api_key")] = {
        title: "Gemini API keys",
        subtitle: "Danh sách API key; có thể nhập thủ công hoặc liên kết nhiều nhóm Gemini của vBook",
        default: "",
        mode: "list",
        format: "text",
        provider: "gemini"
    };

    // The app reruns config.js when this dynamic value changes.
    // Keep the selected section in a single setting and show only that section's fields.
    var sectionKey = translationConfigKey("advanced_settings_section");
    var sectionIds = ["basic", "genre_temp", "gemini", "prompts", "libraries", "memory", "name_filter"];
    var sectionLabels = ["Cơ bản", "Tùy chỉnh Temp", "Gemini", "Prompts", "Thư viện prompt", "Bộ nhớ dịch", "Lọc Name"];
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
        config[translationConfigKey("thinking_level")] = {
            title: "Mức suy nghĩ (Gemini 3 trở lên): low nhanh, high kỹ nhưng rất chậm, default theo model; Gemma 4 chỉ high là bật",
            default: "low",
            values: ["low", "minimal", "medium", "high", "default"],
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

    // GEMINI
    if (activeSection === "gemini") {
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
        config[translationConfigKey("title_hints_mode")] = {
            title: "Gợi ý cách gọi người ngoài theo đoạn",
            subtitle: "Quét đoạn đang dịch, với các cụm họ + danh hiệu/thân tộc (张姨, 秦叔, 梁老师...) in sẵn bản dịch đúng theo kiểu Danh hiệu đang chọn (Kiểu Trung hoặc Kiểu Việt), ưu tiên hơn bộ nhớ cho đúng các cụm đó. Chỉ là gợi ý bổ sung, không chặn hay xóa gì; dùng khi model Việt hóa sai",
            default: "on",
            values: ["on", "off"],
            titles: ["Bật (mặc định)", "Tắt"],
            mode: "select"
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

    // THƯ VIỆN PROMPT: mỗi thư viện là một bảng có thể thêm, sửa, xóa; key là ID, value là nội dung.
    if (activeSection === "libraries") {
        config.translation_prompts = {
            title: "Thể loại (bối cảnh & quy ước thuật ngữ)",
            subtitle: "Key là ID thể loại. Value: 4 dòng đầu '@dai-tu=', '@danh-hieu=', '@tu-do=', '@giong=' là mặc định của thể loại cho các trục tương ứng (ID trong thư viện bên dưới, hoặc none); dòng '{block:ID}' chèn một khối dùng chung; phần còn lại là quy ước bối cảnh/thuật ngữ. Không đặt đại từ hay giọng văn ở đây",
            mode: "database"
        };
        config.block_prompts = {
            title: "Khối quy tắc dùng chung",
            subtitle: "Đoạn quy tắc dùng lại cho nhiều thể loại (địa danh, thơ, cảnh hành động...). Sửa một khối là mọi thể loại chèn khối đó cùng đổi; mỗi thể loại chèn bằng một dòng riêng '{block:ID}'",
            mode: "database"
        };
        config.pronoun_prompts = {
            title: "Đại từ xưng hô",
            subtitle: "Key là ID; value chỉ điều khiển đại từ và cách gọi quan hệ (tôi/anh/em, ta/ngươi, lời kể, độc thoại), không đặt danh hiệu",
            mode: "database"
        };
        config.title_prompts = {
            title: "Danh hiệu & chức danh",
            subtitle: "Key là ID; value chỉ điều khiển cách dịch danh hiệu, chức danh, kính ngữ và cách gọi người ngoài/người lớn tuổi (lão sư, tổng, thúc, di hoặc thầy, chú, dì...)",
            mode: "database"
        };
        config.freedom_prompts = {
            title: "Độ tự do câu chữ",
            subtitle: "Key là ID; value nói được phép chỉnh câu chữ đến mức nào (cấu trúc câu, chọn từ, nhịp). Không đặt giọng cảm xúc hay quy tắc nội dung ở đây",
            mode: "database"
        };
        config.tone_prompts = {
            title: "Giọng kể",
            subtitle: "Key là ID; value mô tả giọng điệu cần nhấn (hài, u ám, căng thẳng...). Không đặt quy tắc xưng hô hoặc độ tự do câu chữ ở đây",
            mode: "database"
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
            subtitle: "Mặc định tắt (dùng model chuyên phân tích tên); bật để dùng chính model đang dịch chương",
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
        config[translationConfigKey("memory_guard_mode")] = {
            title: "Chế độ bảo vệ bộ nhớ dịch",
            subtitle: "A: chỉ nhờ prompt học, code không chặn gì (mặc định, an toàn cho tên; log ghi dòng chế độ B sẽ bỏ qua). B: thêm lưới hẹp, không đưa vào prompt dịch những dòng có nguồn dạng họ/tên + danh hiệu hoặc từ thân tộc VÀ bản dịch bắt đầu bằng từ xưng hô tiếng Việt (chú, dì, thầy...). Dữ liệu không bị xóa. Áp dụng cho cả tự học và Lọc Name",
            default: "prompt",
            values: ["prompt", "prompt_guard"],
            titles: ["A. Chỉ prompt (mặc định)", "B. Prompt + lưới an toàn"],
            mode: "select"
        };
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
            } else if (translationIsPreviousDefaultText(existingPrompt, PREVIOUS_ANALYSIS_PROMPT_HASHES) &&
                translationHashText(existingPrompt) !== translationHashText(defaultAnalysisPrompt)) {
                // Prompt phân tích đang là bản mặc định cũ (chưa bị sửa tay) nên được thay bằng bản mới.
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
            subtitle: "Bật để hiển thị các thiết lập dịch, đại từ, danh hiệu, độ tự do câu chữ, giọng kể và prompt lách dành riêng cho truyện hiện tại; tắt chỉ ẩn mục, không xóa giá trị đã lưu",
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
                subtitle: "Chỉ chứa yêu cầu nội dung riêng của truyện; không dùng thay đại từ, danh hiệu, độ tự do câu chữ hoặc giọng kể",
                default: "",
                mode: "input",
                format: "text"
            };

            // Gemini-End: 4 trục độc lập. "Theo thể loại" lấy giá trị mặc định do prompt thể loại đang chọn chỉ định (dòng @dai-tu=, @danh-hieu=, @tu-do=, @giong=).
            var axisTitles = {
                pronoun: ["Đại từ xưng hô (riêng truyện này)", "Chỉ điều khiển đại từ và cách gọi quan hệ (bố/con, anh/em, ta/ngươi...); 'Theo thể loại' lấy theo thể loại đang dịch. Quản lý trong 'Thư viện prompt'"],
                title: ["Danh hiệu & cách gọi người ngoài (riêng truyện này)", "Kiểu Trung: Chu lão sư, Trần thúc, Lương di...; Kiểu Việt: thầy Chu, chú Trần, dì Lương...; độc lập với đại từ xưng hô. Quản lý trong 'Thư viện prompt'"],
                freedom: ["Độ tự do câu chữ (riêng truyện này)", "Sát nguyên tác: chỉ chỉnh khi câu cứng; Cân bằng: tự nhiên như truyện mạng nhưng bám nhịp từng câu; Làm mượt: được viết lại câu cho trôi chảy. Luôn giữ nguyên nội dung"],
                tone: ["Giọng kể (riêng truyện này)", "Chọn hài hước, u ám, căng thẳng...; Mặc định tuân thủ giọng điệu nguyên tác; các giọng khác nhấn thêm giọng đó nhưng không thêm chi tiết mới"]
            };
            for (var axi = 0; axi < TRANSLATION_AXIS_ORDER.length; axi++) {
                var axisName = TRANSLATION_AXIS_ORDER[axi];
                var axisOptions = translationLibraryOptions(axisName);
                config[translationConfigKey(translationBookAxisConfigKey(axisName, bookId))] = {
                    title: axisTitles[axisName][0],
                    subtitle: axisTitles[axisName][1],
                    default: "auto",
                    values: ["auto", "none"].concat(axisOptions.values),
                    titles: ["Theo thể loại (mặc định)", "Tắt (không thêm chỉ dẫn này)"].concat(axisOptions.titles),
                    mode: "select"
                };
            }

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