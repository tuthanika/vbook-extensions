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

        return Response.success("Đã nạp lại toàn bộ prompt mặc định (thể loại, khối dùng chung, đại từ, danh hiệu, độ tự do câu chữ, giọng kể, prompt lách). API key và bộ nhớ dịch theo truyện vẫn được giữ nguyên.");
    } catch (e) {
        return Response.error("Nạp lại prompt thất bại: " + String(e));
    }
}
