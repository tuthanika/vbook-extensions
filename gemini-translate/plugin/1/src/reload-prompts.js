load('prompts.js');

function execute() {
    try {
        localDatabase.clear(TRANSLATION_PROMPT_SCOPE, TRANSLATION_PROMPT_TABLE);
        localDatabase.clear(ADDRESS_PROMPT_SCOPE, ADDRESS_PROMPT_TABLE);
        localDatabase.clear(TONE_PROMPT_SCOPE, TONE_PROMPT_TABLE);
        localDatabase.clear(WRITING_PROMPT_SCOPE, WRITING_PROMPT_TABLE);
        localDatabase.clear(BYPASS_PROMPT_SCOPE, BYPASS_PROMPT_TABLE);
        initializeAllPromptLibraries();
        return Response.success("Đã nạp lại toàn bộ thư viện prompt mặc định cho Gemini End.");
    } catch (e) {
        return Response.error("Lỗi khi nạp lại prompt: " + String(e));
    }
}