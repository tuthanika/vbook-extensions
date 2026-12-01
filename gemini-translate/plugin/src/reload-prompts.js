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
        var styleItems = [];
        var defaults = translationDefaultPrompts();
        for (var key in defaults) {
            if (defaults.hasOwnProperty(key)) {
                styleItems.push({ id: key, value: defaults[key] });
            }
        }

        var err = writePromptTable(TRANSLATION_PROMPT_SCOPE, TRANSLATION_PROMPT_TABLE, styleItems);
        if (err) return Response.error(err);

        err = writePromptTable(ADDRESS_PROMPT_SCOPE, ADDRESS_PROMPT_TABLE, translationDefaultAddressPrompts());
        if (err) return Response.error(err);

        err = writePromptTable(BYPASS_PROMPT_SCOPE, BYPASS_PROMPT_TABLE, translationDefaultBypassPrompts());
        if (err) return Response.error(err);

        return Response.success("Đã nạp lại toàn bộ prompt mặc định từ bản extension mới. API key và bộ nhớ dịch theo truyện vẫn được giữ nguyên.");
    } catch (e) {
        return Response.error("Nạp lại prompt thất bại: " + String(e));
    }
}