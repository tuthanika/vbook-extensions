load('prompts.js');

function execute() {
    try {
        for (var i = 0; i < TRANSLATION_LIBRARY_KINDS.length; i++) {
            var kind = TRANSLATION_LIBRARY_KINDS[i];
            var table = translationLibraryTable(kind);
            var cleared = localDatabase.clear(PROMPT_LIBRARY_SCOPE, table);
            if (!cleared) return Response.error("Không thể xóa các prompt đã sửa của bảng " + table);

            var items = translationLibraryRows(kind);
            var rows = [];
            for (var j = 0; j < items.length; j++) rows.push({ key: items[j].id, value: items[j].value });
            if (rows.length > 0) {
                var inserted = Number(localDatabase.upsertAll(PROMPT_LIBRARY_SCOPE, table, rows));
                if (inserted !== rows.length) return Response.error("Không thể khôi phục đầy đủ prompt mặc định của bảng " + table);
            }
        }
        translationNextConfigGeneration();
        return Response.success("Đã khôi phục cấu hình và prompt về mặc định (giữ nguyên API key). Hãy mở lại trang cài đặt extension.");
    } catch (e) {
        return Response.error("Không thể khôi phục cài đặt gốc: " + String(e));
    }
}
