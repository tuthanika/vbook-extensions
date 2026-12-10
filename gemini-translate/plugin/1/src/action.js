load('prompts.js');

function execute() {
    var actions = {
        reload_prompts: {
            name: "Nạp lại prompt mặc định",
            description: "Cập nhật lại thư viện thể loại, hành văn, sắc thái, xưng hô và bypass mặc định; giữ nguyên API key và bộ nhớ truyện.",
            script: "reload-prompts.js"
        },
        restore_defaults: {
            name: "Khôi phục cài đặt gốc",
            description: "Đặt lại toàn bộ cấu hình Gemini End về mặc định. Bộ nhớ dịch theo truyện không bị xóa.",
            script: "reset-defaults.js"
        }
    };
    try {
        var book = localBook.getInfo();
        if (book && book.id) {
            actions.analyze_translation_memory = {
                name: "Phân tích tên và quan hệ",
                description: "Phân tích từ chương đang đọc trở đi để cập nhật bộ nhớ dịch của truyện",
                script: "analyze-memory.js"
            };
            actions.export_translation_memory = {
                name: "Xuất bộ nhớ dịch",
                description: "Xuất toàn bộ bộ nhớ dịch hiện có của truyện ra JSON",
                script: "export-memory.js"
            };
        }
    } catch (e) {}
    return Response.success(actions);
}