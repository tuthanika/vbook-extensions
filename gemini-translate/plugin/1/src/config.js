load('prompts.js');
load('endpoints.js');
load('debug-log.js');

function execute() {
    initializeAllPromptLibraries();

    var config = {};

    // 1. MENU CHỌN NHÀ CUNG CẤP (ENDPOINT)
    var providerIds = [];
    var providerTitles = [];
    for (var pi = 0; pi < ENDPOINT_PROVIDERS.length; pi++) {
        providerIds.push(ENDPOINT_PROVIDERS[pi].id);
        providerTitles.push(ENDPOINT_PROVIDERS[pi].name);
    }
    var activeProvider = getActiveProvider();

    config[translationConfigKey(ENDPOINT_PROVIDER_KEY)] = {
        title: "Nhà cung cấp AI (Endpoint)",
        subtitle: "Chọn nhà cung cấp dịch; khi vào truyện chỉ hiển thị các model thuộc nhà cung cấp này",
        default: "gemini",
        values: providerIds,
        titles: providerTitles,
        mode: "select"
    };

    // Cho phép tùy chỉnh Base URL & thêm model riêng cho nhà cung cấp đang chọn
    config[translationConfigKey(ENDPOINT_CUSTOM_URL_PREFIX + activeProvider.id)] = {
        title: "Base URL (" + activeProvider.name + ")",
        subtitle: "Để mặc định hoặc nhập URL proxy/Workers AI tương thích",
        default: activeProvider.defaultBaseUrl,
        mode: "input",
        format: "text"
    };

    config[translationConfigKey(ENDPOINT_CUSTOM_MODELS_PREFIX + activeProvider.id)] = {
        title: "Thêm Model ID tùy chỉnh (" + activeProvider.id + ")",
        subtitle: "Nhập thêm mã model cách nhau bằng dấu phẩy để hiện trong danh sách chọn model",
        default: "",
        mode: "input",
        format: "text"
    };

    // 2. MENU TÙY CHỈNH NÂNG CAO (Giữ bố cục menu như bản cũ)
    var sectionKey = translationConfigKey("advanced_settings_section");
    var sectionIds = ["basic", "genre_temp", "gemini", "prompts", "memory", "name_filter"];
    var sectionLabels = ["Cơ bản", "Tùy chỉnh Temp", "Nhà cung cấp & Bổ sung", "Prompts", "Bộ nhớ dịch", "Lọc Name"];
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
        var idx = sectionLabels.indexOf(savedSection);
        if (idx >= 0) activeSection = sectionIds[idx];
    } catch (e) {}

    var bookInfo = null;
    try { bookInfo = localBook.getInfo(); } catch (e2) {}
    var bookId = bookInfo && bookInfo.id ? String(bookInfo.id) : "";
    var bookSettingsToggleKey = "";
    var showBookSettings = false;
    if (bookId) {
        bookSettingsToggleKey = translationConfigKey("book_settings_visible_" + translationBookHexSuffix(bookId));
        try {
            showBookSettings = String(localConfig.getItem(bookSettingsToggleKey) || "false") === "true";
        } catch (e3) {}
    }

    // --- NHÓM: CƠ BẢN ---
    if (activeSection === "basic") {
        config[translationConfigKey("temperature")] = {
            title: "Temperature gốc",
            subtitle: "0.0 - 2.0; mặc định 0.25",
            default: "0.25",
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
            title: "Mức suy nghĩ (Thinking Level)",
            subtitle: "low nhanh, medium cân bằng, high kỹ (chậm), minimal tắt suy nghĩ",
            default: "low",
            values: ["minimal", "low", "medium", "high", "default"],
            mode: "select"
        };
    }

    // --- NHÓM: TÙY CHỈNH TEMP ---
    if (activeSection === "genre_temp") {
        var styleOptions = translationAvailableStyleIds();
        var defaultTargetStyle = styleOptions.indexOf("do-thi") >= 0 ? "do-thi" : (styleOptions[0] || "do-thi");
        var currentTargetStyle = String(localConfig.getItem(translationConfigKey(GENRE_TEMP_TARGET_STYLE_KEY)) || defaultTargetStyle).trim() || defaultTargetStyle;
        var baseTemp = parseFloat(String(localConfig.getItem(translationConfigKey("temperature")) || "0.25"));
        if (isNaN(baseTemp)) baseTemp = 0.25;

        var styleTitles = [];
        for (var si = 0; si < styleOptions.length; si++) {
            var eff = translationEffectiveGenreTemperature(styleOptions[si], baseTemp);
            styleTitles.push(styleOptions[si] + " — " + eff.value);
        }

        config[translationConfigKey(GENRE_TEMP_TARGET_STYLE_KEY)] = {
            title: "Chọn thể loại chỉnh Temp",
            default: defaultTargetStyle,
            values: styleOptions,
            titles: styleTitles,
            mode: "select"
        };

        var curDef = translationDefaultGenreTemperature(currentTargetStyle);
        config[translationConfigKey(translationGenreTempModeKey(currentTargetStyle))] = {
            title: "Chế độ Temp của [" + currentTargetStyle + "]",
            default: "default",
            values: ["default", "custom"],
            titles: ["Mặc định (" + (curDef !== null ? curDef : baseTemp) + ")", "Tự nhập riêng"],
            mode: "select"
        };
        if (translationGenreTempIsCustom(currentTargetStyle)) {
            config[translationConfigKey(translationGenreTempKey(currentTargetStyle))] = {
                title: "Temp tự nhập [" + currentTargetStyle + "] (0.0 - 2.0)",
                default: String(curDef !== null ? curDef : baseTemp),
                mode: "input",
                format: "number"
            };
        }
    }

    // --- NHÓM: NHÀ CUNG CẤP & BỔ SUNG ---
    if (activeSection === "gemini") {
        config[translationConfigKey("enable_safety_filter")] = {
            title: "Bật bộ lọc an toàn Gemini",
            subtitle: "Mặc định tắt (gửi BLOCK_NONE)",
            default: "false",
            mode: "toggle"
        };
        config[translationConfigKey("retry_untranslated_chinese")] = {
            title: "Tự sửa chữ Hán còn sót",
            subtitle: "Gom các cụm chữ Hán còn sót và dịch bổ sung 1 lần",
            default: "true",
            mode: "toggle"
        };
        config[translationConfigKey("translate_table_of_content")] = {
            title: "Dùng AI dịch mục lục",
            subtitle: "Tắt: ưu tiên QT/Baidu cho nhanh và tiết kiệm",
            default: "false",
            mode: "toggle"
        };
        config[translationConfigKey("translate_detail")] = {
            title: "Dùng AI dịch chi tiết truyện",
            default: "false",
            mode: "toggle"
        };
        config[translationConfigKey("translate_discovery")] = {
            title: "Dùng AI dịch trang khám phá",
            default: "false",
            mode: "toggle"
        };
        config[translationConfigKey("use_qt_fallback")] = {
            title: "Ưu tiên QT khi dịch bổ sung",
            default: "true",
            mode: "toggle"
        };
    }

    // --- NHÓM: PROMPTS (Thêm/sửa trực tiếp từng mảnh prompt đã chia tách) ---
    if (activeSection === "prompts") {
        config[translationConfigKey("system_prompt")] = {
            title: "1. Prompt Lõi (System Core)",
            subtitle: "Quy tắc nền tảng; giữ các biến {genre_prompt}, {writing_prompt}, {tone_prompt}, {address_prompt}, {custom_instruction}, {name_filter_prompt}, {memory_prompt}",
            default: translationDefaultSystemPrompt(),
            mode: "input",
            format: "text"
        };
        config.translation_prompts = {
            title: "2. Thư viện Thể loại (Mặc định: do-thi)",
            subtitle: "Chạm để xem, thêm mới hoặc sửa trực tiếp prompt từng thể loại",
            mode: "database"
        };
        config.writing_prompts = {
            title: "3. Thư viện Hành văn",
            subtitle: "Chạm để thêm/sửa trực tiếp các kiểu hành văn (bám sát làm mượt, sát nghĩa, truyện mạng...)",
            mode: "database"
        };
        config.tone_prompts = {
            title: "4. Thư viện Sắc thái",
            subtitle: "Chạm để thêm/sửa trực tiếp từng sắc thái kể chuyện",
            mode: "database"
        };
        config.address_prompts = {
            title: "5. Thư viện Xưng hô",
            subtitle: "Chạm để thêm/sửa trực tiếp các bộ quy ước xưng hô",
            mode: "database"
        };
        config.bypass_prompts = {
            title: "6. Thư viện Bypass nhạy cảm (Tiếng Anh)",
            subtitle: "Gửi ở phần User đi kèm văn bản raw để tránh từ chối nhầm; có thể sửa trực tiếp",
            mode: "database"
        };
        config[translationConfigKey("enable_bypass_prompt")] = {
            title: "Bật Bypass từ nhạy cảm / thô tục",
            subtitle: "Mặc định bật; gửi chỉ dẫn tiếng Anh ở role User cùng raw",
            default: "true",
            mode: "toggle"
        };
    }

    // --- NHÓM: BỘ NHỚ DỊCH ---
    if (activeSection === "memory") {
        config[translationConfigKey("use_translation_memory")] = {
            title: "Sử dụng bộ nhớ dịch (Tự học)",
            subtitle: "Tách biệt với từ điển lọc Name; áp dụng nhân vật, địa danh, quan hệ đã học cho truyện",
            default: "true",
            mode: "toggle"
        };
        config[translationConfigKey("auto_translation_memory")] = {
            title: "Tự động học bộ nhớ khi dịch chương",
            subtitle: "Tự trích xuất thực thể mới sau mỗi chương dịch (chống trùng lặp với mục đã biết)",
            default: "true",
            mode: "toggle"
        };
        config[translationConfigKey(AUTO_MEMORY_USE_TRANSLATION_MODEL_KEY)] = {
            title: "Tự động học dùng chung model đang dịch",
            default: "false",
            mode: "toggle"
        };
        try {
            var exportedMemoryJson = String(localConfig.getItem(translationConfigKey("exported_memory_json")) || "").trim();
            if (exportedMemoryJson) {
                config[translationConfigKey("exported_memory_json")] = {
                    title: "JSON bộ nhớ dịch đã xuất",
                    default: exportedMemoryJson,
                    mode: "input",
                    format: "text"
                };
            }
        } catch (eExport) {}
    }

    // --- NHÓM: LỌC NAME (Chứa công tắc từ điển name lọc trước + cấu hình phân tích) ---
    if (activeSection === "name_filter") {
        config[translationConfigKey(NAME_FILTER_INCLUDE_KEY)] = {
            title: "Gửi kèm từ điển Name lọc trước của truyện",
            subtitle: "Mặc định bật; đọc từ mục lọc Name của truyện (localBook.getNames) và chèn vào System Prompt khi có dữ liệu",
            default: "true",
            mode: "toggle"
        };

        config[translationConfigKey(NAME_FILTER_ADDRESS_MODE_KEY)] = {
            title: "Chế độ xử lý xưng hô khi phân tích & lọc",
            subtitle: "strict: ràng buộc giữ đúng danh xưng kiểu Trung (Lão Chu...); skip: bỏ qua không lưu các cụm gọi vai vế/xưng hô vào bộ nhớ",
            default: "strict",
            values: ["strict", "skip"],
            titles: [
                "Ràng buộc chặt (Giữ Lão X, Tiểu X đúng chuẩn)",
                "Bỏ qua từ xưng hô (Chỉ lưu tên riêng thuần túy)"
            ],
            mode: "select"
        };

        config[translationConfigKey("memory_analysis_chapters")] = {
            title: "Số chương phân tích mỗi lần chạy Action",
            default: "5",
            mode: "input",
            format: "number"
        };

        var currentProviderModels = getProviderModels(activeProvider.id);
        var modelIds = [];
        var modelTitles = [];
        for (var mi = 0; mi < currentProviderModels.length; mi++) {
            modelIds.push(currentProviderModels[mi].id);
            modelTitles.push(currentProviderModels[mi].name);
        }
        config[translationConfigKey(MEMORY_ANALYSIS_MODEL_KEY)] = {
            title: "Model phân tích tên & quan hệ",
            subtitle: "Hiển thị theo nhà cung cấp [" + activeProvider.name + "]",
            default: activeProvider.defaultModel,
            values: modelIds,
            titles: modelTitles,
            mode: "select"
        };

        config[translationConfigKey(MEMORY_ANALYSIS_TEMP_KEY)] = {
            title: "Temperature phân tích",
            default: String(ANALYSIS_DEFAULT_TEMPERATURE),
            mode: "input",
            format: "number"
        };

        var currentFilterMode = String(localConfig.getItem(translationConfigKey(NAME_FILTER_ADDRESS_MODE_KEY)) || "strict");
        config[translationConfigKey(MEMORY_ANALYSIS_PROMPT_KEY)] = {
            title: "Prompt phân tích & chống trùng lặp (Tùy chỉnh)",
            subtitle: "Để trống để tự dùng mẫu chuẩn theo chế độ xưng hô đang chọn; hỗ trợ {source_language}, {target_language}, {max_entities}",
            default: translationDefaultAnalysisPromptTemplate(currentFilterMode),
            mode: "input",
            format: "text"
        };
    }

    // 3. NHẬT KÝ & THIẾT LẬP RIÊNG CHO TỪNG TRUYỆN
    config[translationConfigKey("enable_debug_log")] = {
        title: "Bật nhật ký dịch (Debug log)",
        default: "false",
        mode: "toggle"
    };

    if (bookId) {
        config[bookSettingsToggleKey] = {
            title: "Thiết lập riêng cho truyện này",
            subtitle: "Bật để chỉnh xưng hô, sắc thái, hành văn hoặc yêu cầu riêng; giá trị đã chỉnh sẽ được giữ nguyên kể cả khi đổi thể loại",
            default: "false",
            mode: "toggle"
        };

        if (showBookSettings) {
            config[translationConfigKey(translationBookPromptConfigKey(bookId))] = {
                title: "Yêu cầu riêng cho truyện này",
                subtitle: "Ghi chú đặc thù của riêng bộ truyện này (nhân vật, thuật ngữ đặc biệt...)",
                default: "",
                mode: "input",
                format: "text"
            };

            // Xưng hô riêng truyện
            var addrIds = ["auto"].concat(listLibraryIds(ADDRESS_PROMPT_SCOPE, ADDRESS_PROMPT_TABLE, translationDefaultAddressPrompts()));
            var addrTitles = ["Tự động theo thể loại đang chọn"].concat(addrIds.slice(1));
            config[translationConfigKey(translationBookAddressConfigKey(bookId))] = {
                title: "Xưng hô (riêng truyện này)",
                subtitle: "Nếu chọn thủ công, truyện sẽ luôn giữ lựa chọn này dù đổi qua lại giữa các thể loại",
                default: "auto",
                values: addrIds,
                titles: addrTitles,
                mode: "select"
            };

            // Hành văn riêng truyện
            var writeIds = ["auto"].concat(listLibraryIds(WRITING_PROMPT_SCOPE, WRITING_PROMPT_TABLE, translationDefaultWritingDefinitions()));
            var writeTitles = ["Tự động theo thể loại đang chọn (Mặc định: bám sát & làm mượt)"].concat(writeIds.slice(1));
            config[translationConfigKey(translationBookWritingConfigKey(bookId))] = {
                title: "Cách hành văn (riêng truyện này)",
                subtitle: "Nếu chọn thủ công, truyện sẽ giữ lựa chọn này",
                default: "auto",
                values: writeIds,
                titles: writeTitles,
                mode: "select"
            };

            // Sắc thái riêng truyện
            var toneIds = ["auto"].concat(listLibraryIds(TONE_PROMPT_SCOPE, TONE_PROMPT_TABLE, translationDefaultToneDefinitions()));
            var toneTitles = ["Tự động theo thể loại đang chọn"].concat(toneIds.slice(1));
            config[translationConfigKey(translationToneConfigKey(bookId))] = {
                title: "Sắc thái (riêng truyện này)",
                subtitle: "Nếu chọn thủ công, truyện sẽ giữ lựa chọn này",
                default: "auto",
                values: toneIds,
                titles: toneTitles,
                mode: "select"
            };

            // Bypass riêng truyện
            var bypassIds = ["default", "none"].concat(listLibraryIds(BYPASS_PROMPT_SCOPE, BYPASS_PROMPT_TABLE, translationDefaultBypassPrompts()));
            var bypassTitles = ["Theo cài đặt chung", "Tắt riêng truyện này"].concat(bypassIds.slice(2));
            config[translationConfigKey(translationBypassPromptConfigKey(bookId))] = {
                title: "Bypass từ nhạy cảm (riêng truyện này)",
                default: "default",
                values: bypassIds,
                titles: bypassTitles,
                mode: "select"
            };

            config[translationConfigKey(translationBookAutoTempConfigKey(bookId))] = {
                title: "Tự động Temp theo thể loại (riêng truyện này)",
                default: "false",
                mode: "toggle"
            };
        }

        config[bookId] = {
            title: "Bộ nhớ dịch của truyện (Database)",
            subtitle: "Xem, thêm, sửa hoặc xóa thủ công các thực thể đã học của truyện này",
            mode: "database"
        };
    }

    try {
        if (localConfig.getItem(translationConfigKey("enable_debug_log")) !== "true") debugLogClearAll();
    } catch (e4) {}

    return Response.success(config);
}