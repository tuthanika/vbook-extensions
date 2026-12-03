load('prompts.js');

function execute() {
    var actions = {
        reload_prompts: {
            name: "Nạp lại prompt mặc định",
            description: "Cập nhật lại prompt thể loại, preset xưng hô và prompt lách theo bản extension mới; giữ nguyên API key, cấu hình và bộ nhớ dịch theo truyện.",
            script: "reload-prompts.js"
        },
        restore_defaults: {
            name: "Khôi phục cài đặt gốc",
            description: "Đặt lại toàn bộ cấu hình Gemini Translate về mặc định (gồm cả API key). Bộ nhớ dịch theo truyện không bị xóa.",
            script: "reset-defaults.js"
        }
    };
    try {
        if (localConfig.getItem(translationConfigKey("enable_debug_log")) === "true") {
            actions.show_log = {
                name: "Xem nhật ký dịch",
                description: "Hiện tối đa 20 dòng log gần nhất",
                script: "show-log.js"
            };
        }
    } catch (e) {}
    try {
        var book = localBook.getInfo();
        if (book && book.id) {
            actions.analyze_translation_memory = {
                name: "Phân tích tên và quan hệ",
                description: "Phân tích từ chương đang đọc và các chương kế sau để cập nhật bộ nhớ dịch của truyện",
                script: "analyze-memory.js"
            };
            actions.export_translation_memory = {
                name: "Xuất bộ nhớ dịch",
                description: "Xuất toàn bộ bộ nhớ dịch hiện có của truyện ra JSON để kiểm tra/debug",
                script: "export-memory.js"
            };
        }
    } catch (e) {}
    return Response.success(actions);
}