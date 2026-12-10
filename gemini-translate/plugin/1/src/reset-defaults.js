load('prompts.js');

function execute() {
    try {
        translationNextConfigGeneration();
        initializeAllPromptLibraries();
        return Response.success("Đã khôi phục cài đặt gốc cho Gemini End.");
    } catch (e) {
        return Response.error("Lỗi khôi phục cài đặt: " + String(e));
    }
}