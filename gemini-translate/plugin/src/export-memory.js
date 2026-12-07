load('prompts.js');

function execute() {
    var info;
    try {
        info = localBook.getInfo();
    } catch (e) {
        return Response.error("Không lấy được thông tin truyện: " + String(e));
    }
    if (!info || !info.id) {
        return Response.error("Action này chỉ dùng được khi mở cài đặt Gemini Translate từ một truyện");
    }

    var bookId = String(info.id);
    var total = 0;
    var rows = [];
    try {
        total = Number(localDatabase.count("", bookId)) || 0;
        if (total > 0) {
            rows = localDatabase.list("", bookId, 0, Math.min(total, 2000)) || [];
        }
    } catch (e2) {
        return Response.error("Không đọc được bộ nhớ dịch: " + String(e2));
    }

    var entries = {};
    for (var i = 0; i < rows.length; i++) {
        var key = String(rows[i].key || "").trim();
        if (!key) continue;
        var rawVal = String(rows[i].value || "");
        try {
            entries[key] = JSON.parse(rawVal);
        } catch (parseErr) {
            entries[key] = rawVal;
        }
    }

    var bookName = "";
    if (typeof info.name === "string" || typeof info.name === "number") bookName = String(info.name);
    else if (info.name && typeof info.name === "object") {
        bookName = String(info.name.title || info.name.name || info.name.text || info.name.value || "");
    }

    var jsonText = JSON.stringify({
        bookId: bookId,
        bookName: bookName,
        count: rows.length,
        memory: entries
    }, null, 2);

    try {
        localConfig.setItem(translationConfigKey("exported_memory_json"), jsonText);
    } catch (e3) {}
    try {
        localStorage.setItem("exported_memory_json", jsonText);
    } catch (e4) {}

    return Response.success("Đã xuất " + rows.length + " mục bộ nhớ dịch. Mở lại Cài đặt extension để xem và sao chép JSON.");
}
