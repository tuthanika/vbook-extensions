load('prompts.js');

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
        subtitle: "0.0 - 2.0; dùng cố định cho mọi lần dịch trừ khi truyện bật Tự động temp theo thể loại",
        default: "0.2",
        mode: "input",
        format: "number"
    };

    var styleOptions = translationAvailableStyleIds();
    var defaultTargetStyle = styleOptions.indexOf("do-thi") >= 0 ? "do-thi" : (styleOptions[0] || "tu-nhien");
    var currentTargetStyle = String(localConfig.getItem(translationConfigKey(GENRE_TEMP_TARGET_STYLE_KEY)) || defaultTargetStyle).trim() || defaultTargetStyle;
    var currentMap = {};
    try {
        var rawMap = String(localConfig.getItem(translationConfigKey(GENRE_TEMP_MAP_KEY)) || "").trim();
        if (rawMap) currentMap = JSON.parse(rawMap) || {};
    } catch (e) {}
    var currentTargetTemp = currentMap.hasOwnProperty(currentTargetStyle)
        ? String(currentMap[currentTargetStyle])
        : String(translationCustomGenreTemperature(currentTargetStyle, "") || "0.3");

    config[translationConfigKey(GENRE_TEMP_TARGET_STYLE_KEY)] = {
        title: "Chỉnh temp theo thể loại — Chọn thể loại",
        subtitle: "Chọn từ danh sách thể loại hiện có (kể cả thể loại mới thêm trong translation_prompts)",
        default: defaultTargetStyle,
        values: styleOptions,
        titles: styleOptions,
        mode: "select"
    };
    config[translationConfigKey(GENRE_TEMP_TARGET_VALUE_KEY)] = {
        title: "Chỉnh temp theo thể loại — Mức temp (0.0 - 2.0)",
        subtitle: "Nhập số rồi lưu cài đặt để cập nhật thẳng vào bảng temp của thể loại đã chọn ở trên",
        default: currentTargetTemp,
        mode: "input",
        format: "number"
    };
    config[translationConfigKey(GENRE_TEMP_MAP_KEY)] = {
        title: "Bảng Temperature theo thể loại (JSON)",
        subtitle: "Tự cập nhật khi chọn thể loại + nhập temp ở trên, hoặc sửa trực tiếp JSON; thể loại chưa khai báo sẽ tự dùng Temperature gốc",
        default: JSON.stringify(translationDefaultGenreTemperatureMap()),
        mode: "input",
        format: "text"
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
    config[translationConfigKey("enable_debug_log")] = {
        title: "Bật nhật ký dịch (Debug log)",
        subtitle: "Mặc định tắt; khi bật sẽ lưu tối đa 20 dòng log gần nhất để kiểm tra bằng action Xem nhật ký dịch",
        default: "false",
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
    config[translationConfigKey("system_prompt")] = {
        title: "Prompt hệ thống dịch thuật",
        subtitle: "Có thể sửa toàn bộ hướng dẫn; giữ các biến {source_language}, {target_language}, {style_prompt}, {source_prompt}, {custom_instruction} và {memory_prompt} nếu muốn dùng dữ liệu tương ứng",
        default: translationDefaultSystemPrompt(),
        mode: "input",
        format: "text"
    };
    config.translation_prompts = {
        title: "Prompt phong cách dịch truyện",
        subtitle: "Dùng chung cho mọi truyện; khi thêm prompt mới hãy để trống bookId, nhập key là ID style và value là nội dung prompt",
        mode: "database"
    };
    config.address_prompts = {
        title: "Thư viện preset xưng hô / nối custom prompt",
        subtitle: "Thêm, sửa hoặc xóa trực tiếp trong extension; key là ID preset (ví dụ: co-phong, hien-dai-kieu-trung), value là nội dung nối vào custom prompt của truyện",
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
            subtitle: "Mặc định tắt; chọn preset (ví dụ: hien-dai-kieu-trung, co-phong) để nối thêm vào custom prompt của truyện này",
            default: "none",
            values: addressValues,
            titles: addressTitles,
            mode: "select"
        };

        config[translationConfigKey(translationBookAutoTempConfigKey(bookId))] = {
            title: "Tự động temp theo thể loại (riêng truyện này)",
            subtitle: "Tắt: dùng Temperature gốc; Bật: dùng temp theo thể loại (nếu có khai báo), chưa có thì dùng Temperature gốc",
            default: "false",
            mode: "toggle"
        };

        var bypassValues = ["none", "default"];
        var bypassTitles = ["Tắt (không dùng prompt lách)", "Dùng mặc định toàn cục"];
        try {
            var bypassTotal = localDatabase.count(BYPASS_PROMPT_SCOPE, BYPASS_PROMPT_TABLE);
            var bypassRows = localDatabase.list(BYPASS_PROMPT_SCOPE, BYPASS_PROMPT_TABLE, 0, Math.min(bypassTotal, 100));
            for (var bi = 0; bi < bypassRows.length; bi++) {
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