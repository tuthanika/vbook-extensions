// ===== Gemini-End: lưới an toàn hẹp cho bộ nhớ dịch =====
// Cách gọi người ngoài (họ/tên + danh hiệu hoặc từ thân tộc: 周老师, 陈叔, 梁姨...) do trục "Danh hiệu & cách gọi người ngoài" quyết định khi dịch
// (Kiểu Trung hoặc Kiểu Việt). Bộ nhớ có ưu tiên cao hơn xưng hô nên nếu lỡ lưu "陈叔 => chú Trần" thì sẽ ép sai kiểu.
// Chế độ bảo vệ (menu Lọc Name):
//   prompt       (A, mặc định): chỉ nhờ prompt học; code không chặn, chỉ ghi log "WOULD-SKIP" để bạn xem chế độ B sẽ chặn gì.
//   prompt_guard (B): không đưa vào prompt dịch những dòng thỏa ĐỒNG THỜI hai điều kiện:
//       1) nguồn có dạng chữ + hậu tố danh hiệu/thân tộc;  2) bản dịch bắt đầu bằng từ xưng hô tiếng Việt (chú, dì, thầy...).
//   Dòng bị bỏ qua chỉ không vào prompt, dữ liệu trong bộ nhớ không bị xóa. Tên thật như "思姐 => Tư Tỷ" không thỏa điều kiện 2 nên không bị chặn.
var MEMORY_GUARD_MODE_KEY = "memory_guard_mode";
var MEMORY_GUARD_SOURCE_SUFFIXES = ["老师", "老板", "师傅", "大哥", "大姐", "阿姨", "叔叔", "伯伯", "爷爷", "奶奶", "大佬", "同志", "先生", "太太", "夫人", "小姐", "女士", "总", "哥", "姐", "姨", "叔", "伯", "婶", "老"];
var MEMORY_GUARD_TARGET_PREFIXES = ["thầy", "cô", "chú", "dì", "bác", "ông", "bà", "anh", "chị", "cậu", "mợ", "thím", "dượng", "cụ"];

function memoryGuardMode() {
    try {
        var value = localConfig.getItem(translationConfigKey(MEMORY_GUARD_MODE_KEY));
        return String(value === null || value === undefined ? "" : value) === "prompt_guard" ? "prompt_guard" : "prompt";
    } catch (e) {}
    return "prompt";
}

function memoryGuardSourceIsAddressForm(source) {
    var text = String(source || "");
    for (var i = 0; i < MEMORY_GUARD_SOURCE_SUFFIXES.length; i++) {
        var suffix = MEMORY_GUARD_SOURCE_SUFFIXES[i];
        if (text.length > suffix.length && text.substring(text.length - suffix.length) === suffix) return true;
    }
    return false;
}

function memoryGuardTargetStartsWithAddressWord(target) {
    var first = String(target || "").replace(/^\s+/, "").split(/\s+/)[0].toLowerCase();
    return MEMORY_GUARD_TARGET_PREFIXES.indexOf(first) >= 0;
}

function memoryGuardShouldSkip(source, target, kind, targetLanguage) {
    if (String(targetLanguage || "vi") !== "vi") return false;
    if (!memoryGuardSourceIsAddressForm(source)) return false;
    if (!memoryGuardTargetStartsWithAddressWord(target)) return false;
    if (memoryGuardMode() === "prompt_guard") {
        dbgLog("MEMORY GUARD SKIPPED kind=" + kind + " source=" + source + " target=" + target + " reason=address-form");
        return true;
    }
    dbgLog("MEMORY GUARD WOULD-SKIP kind=" + kind + " source=" + source + " target=" + target + " (chế độ A không chặn; chọn B trong Lọc Name để bỏ qua)");
    return false;
}
