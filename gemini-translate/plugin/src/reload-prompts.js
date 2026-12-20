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

        // v75: prompt hệ thống nằm trong cấu hình chứ không trong các bảng trên, và localConfig không có setItem trong action.
        // Đổi đợt riêng cho khóa system_prompt để nó trở về bản mặc định trong code; bản đã lưu trước đó vẫn nằm ở khóa cũ
        // nhưng không còn được dùng. API key và các cài đặt khác giữ nguyên.
        try {
            translationNextPromptEpoch();
        } catch (e) {
            return Response.error("Không thể đặt lại prompt hệ thống: " + String(e));
        }

        return Response.success("Đã nạp lại toàn bộ prompt mặc định (prompt hệ thống, thể loại, khối dùng chung, đại từ, danh hiệu, độ tự do câu chữ, giọng kể, prompt lách). API key và bộ nhớ dịch theo truyện vẫn được giữ nguyên. Hãy mở lại trang cài đặt extension để thấy prompt mới.");
    } catch (e) {
        return Response.error("Nạp lại prompt thất bại: " + String(e));
    }
}