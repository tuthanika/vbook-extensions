load('prompts.js');

function execute() {
    var book = null;
    try {
        book = localBook.getInfo();
    } catch (e) {}

    if (!book || !book.id) {
        return Response.error("Không xác định được truyện hiện tại.");
    }

    var bookId = String(book.id);
    var total = 0;
    try {
        total = localDatabase.count("", bookId);
    } catch (eCount) {
        return Response.error("Không đọc được bộ nhớ dịch: " + eCount);
    }

    var items = [];
    var limit = Math.min(total, 2000);
    if (limit > 0) {
        var rows = localDatabase.list("", bookId, 0, limit);
        for (var i = 0; rows && i < rows.length; i++) {
            var key = String(rows[i].key || "");
            var rawVal = String(rows[i].value || "");
            var parsedVal = rawVal;
            try {
                parsedVal = JSON.parse(rawVal);
            } catch (eParse) {}
            items.push({
                source: key,
                value: parsedVal
            });
        }
    }

    var bookName = "";
    try {
        if (book.name) bookName = String(book.name.raw || book.name || "");
    } catch (eName) {}

    var payload = {
        bookId: bookId,
        bookName: bookName,
        total: total,
        exported: items.length,
        items: items
    };

    var jsonText = JSON.stringify(payload);
    try {
        localStorage.setItem("exported_memory_json", jsonText);
    } catch (eStorage) {}
    try {
        localConfig.setItem(translationConfigKey("exported_memory_json"), jsonText);
    } catch (eConfig) {}

    console.log("BOOK: " + bookName + " (" + bookId + ") | " + items.length + "/" + total);
    for (var j = 0; j < items.length; j++) {
        console.log((j + 1) + ". " + JSON.stringify(items[j]));
    }

    return Response.success(
        "Đã xuất " + items.length + "/" + total + " mục vào nhật ký hành động và lưu vào Cài đặt (mục JSON bộ nhớ dịch đã xuất)."
    );
}
