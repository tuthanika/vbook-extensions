load('prompts.js');

function writePromptTable(scope, table, items) {
    var cleared = localDatabase.clear(scope, table);
    if (!cleared) {
        return "Không thể xóa dữ liệu cũ của bảng " + table;
    }
    if (!items || items.length === 0) return "";

    var rows = [];
    for (var i = 0; i < items.length; i++) {
        rows.push({ key: items[i].id, value: items[i].value });
    }
    var inserted = Number(localDatabase.upsertAll(scope, table, rows));
    if (inserted !== rows.length) {
        return "Không thể ghi đầy đủ prompt mới cho bảng " + table;
    }
    return "";
}

function execute() {
    try {
        // Ghi lại mọi thư viện prompt (thể loại, khối, đại từ, danh hiệu, độ tự do, giọng kể) rồi prompt lách.
        for (var i = 0; i < TRANSLATION_LIBRARY_KINDS.length; i++) {
            var kind = TRANSLATION_LIBRARY_KINDS[i];
            var err = writePromptTable(PROMPT_LIBRARY_SCOPE, translationLibraryTable(kind), translationLibraryRows(kind));
            if (err) return Response.error(err);
        }

        var bypassErr = writePromptTable(BYPASS_PROMPT_SCOPE, BYPASS_PROMPT_TABLE, translationDefaultBypassPrompts());
        if (bypassErr) return Response.error(bypassErr);

        // v73: prompt hệ thống lưu trong cấu hình (config "system_prompt") chứ không nằm trong các bảng prompt ở trên.
        // Trước đây nút này không đụng tới nó nên prompt hệ thống cũ (hoặc ô trống) vẫn còn, phải bấm khôi phục cài đặt gốc mới có bản mới.
        // Ghi đè bằng prompt mặc định hiện tại trong code. Chỉ đụng tới đúng khóa này, API key và các cài đặt khác giữ nguyên.
        try {
            localConfig.setItem(translationConfigKey("system_prompt"), translationDefaultSystemPrompt());
        } catch (e) {
            return Response.error("Không thể ghi lại prompt hệ thống mặc định: " + String(e));
        }

        // v73: prompt phân tích tên & quan hệ (mục Lọc Name) cũng được config.js chép vào cấu hình lần đầu rồi dùng bản đã lưu,
        // nên bản mặc định mới (quy tắc tên nước ngoài dạng Latin) sẽ không có hiệu lực nếu không ghi đè ở đây.
        try {
            localConfig.setItem(translationConfigKey(MEMORY_ANALYSIS_PROMPT_KEY), translationDefaultAnalysisPromptTemplate());
        } catch (e2) {
            return Response.error("Không thể ghi lại prompt phân tích tên mặc định: " + String(e2));
        }

        return Response.success("Đã nạp lại toàn bộ prompt mặc định (prompt hệ thống, prompt phân tích tên, thể loại, khối dùng chung, đại từ, danh hiệu, độ tự do câu chữ, giọng kể, prompt lách). API key và bộ nhớ dịch theo truyện vẫn được giữ nguyên. Hãy mở lại trang cài đặt extension để thấy prompt mới.");
    } catch (e) {
        return Response.error("Nạp lại prompt thất bại: " + String(e));
    }
}