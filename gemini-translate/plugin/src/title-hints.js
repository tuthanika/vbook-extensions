// ===== Gemini-End: gợi ý cách gọi người ngoài theo từng đoạn =====
// Vấn đề: mô hình nhỏ hay Việt hóa 张姨 → "dì/cô Trương", 秦叔 → "chú Tần" dù prompt chọn Kiểu Trung.
// Giải pháp: quét đoạn cần dịch, với mỗi cụm "họ + danh hiệu/thân tộc" (张姨, 秦叔, 梁老师...) in sẵn bản dịch đúng theo kiểu đang chọn.
// Chỉ là gợi ý bổ sung (không chặn, không xóa gì), ưu tiên hơn bộ nhớ cho đúng các cụm này; bật/tắt trong mục Prompts.
// Chỉ chạy khi trục Danh hiệu là một trong hai kiểu có sẵn (han-viet-co-dinh = Kiểu Trung, thuan-viet = Kiểu Việt).
var TITLE_HINTS_MODE_KEY = "title_hints_mode";
var TITLE_HINTS_MAX = 30;

var TITLE_HINT_SURNAMES = {
    "张": "Trương", "王": "Vương", "李": "Lý", "赵": "Triệu", "陈": "Trần", "刘": "Lưu", "杨": "Dương", "黄": "Hoàng", "周": "Chu", "吴": "Ngô",
    "徐": "Từ", "孙": "Tôn", "马": "Mã", "朱": "Chu", "胡": "Hồ", "郭": "Quách", "何": "Hà", "林": "Lâm", "罗": "La", "郑": "Trịnh",
    "梁": "Lương", "谢": "Tạ", "宋": "Tống", "唐": "Đường", "韩": "Hàn", "冯": "Phùng", "于": "Vu", "董": "Đổng", "萧": "Tiêu", "程": "Trình",
    "曹": "Tào", "袁": "Viên", "邓": "Đặng", "许": "Hứa", "傅": "Phó", "沈": "Thẩm", "曾": "Tằng", "彭": "Bành", "吕": "Lữ", "苏": "Tô",
    "卢": "Lư", "蒋": "Tưởng", "蔡": "Thái", "贾": "Giả", "丁": "Đinh", "魏": "Ngụy", "薛": "Tiết", "叶": "Diệp", "阎": "Diêm", "余": "Dư",
    "潘": "Phan", "杜": "Đỗ", "戴": "Đới", "夏": "Hạ", "钟": "Chung", "汪": "Uông", "任": "Nhậm", "姜": "Khương", "范": "Phạm", "石": "Thạch",
    "姚": "Diêu", "谭": "Đàm", "廖": "Liêu", "邹": "Trâu", "熊": "Hùng", "陆": "Lục", "郝": "Hác", "孔": "Khổng", "崔": "Thôi", "康": "Khang",
    "毛": "Mao", "邱": "Khâu", "秦": "Tần", "江": "Giang", "史": "Sử", "顾": "Cố", "侯": "Hầu", "邵": "Thiệu", "孟": "Mạnh", "龙": "Long",
    "段": "Đoạn", "雷": "Lôi", "钱": "Tiền", "汤": "Thang", "尹": "Doãn", "黎": "Lê", "武": "Vũ", "乔": "Kiều", "贺": "Hạ", "赖": "Lại",
    "龚": "Cung", "高": "Cao", "田": "Điền", "方": "Phương", "金": "Kim", "常": "Thường", "易": "Dịch"
};
var TITLE_HINT_COMPOUND_SURNAMES = {
    "欧阳": "Âu Dương", "司马": "Tư Mã", "上官": "Thượng Quan", "诸葛": "Gia Cát", "慕容": "Mộ Dung", "夏侯": "Hạ Hầu", "皇甫": "Hoàng Phủ", "东方": "Đông Phương", "令狐": "Lệnh Hồ", "公孙": "Công Tôn"
};
// Danh hiệu/thân tộc → [Kiểu Trung, Kiểu Việt]; Kiểu Việt rỗng nghĩa là cần giới tính hoặc ngữ cảnh nên không gợi ý.
// Kiểu Trung đặt sau họ ("Trương di"); Kiểu Việt đặt trước họ ("dì Trương").
var TITLE_HINT_SUFFIXES = [
    ["阿姨", "a di", "dì"], ["叔叔", "thúc thúc", "chú"], ["伯伯", "bá bá", "bác"], ["老师", "lão sư", ""], ["老板", "lão bản", "ông chủ"], ["师傅", "sư phụ", ""],
    ["总", "tổng", "giám đốc"], ["哥", "ca", "anh"], ["姐", "tỷ", "chị"], ["叔", "thúc", "chú"], ["伯", "bá", "bác"], ["婶", "thẩm", "thím"], ["姨", "di", "dì"]
];

function titleHintsEnabled() {
    try {
        var value = localConfig.getItem(translationConfigKey(TITLE_HINTS_MODE_KEY));
        return String(value === null || value === undefined ? "" : value) !== "off";
    } catch (e) {}
    return true;
}

function titleHintsStyleKind(titleId) {
    if (titleId === "han-viet-co-dinh") return "trung";
    if (titleId === "thuan-viet") return "viet";
    return "";
}

function titleHintsBuild(text, titleId, targetLanguage) {
    var kind = titleHintsStyleKind(titleId);
    if (!kind || String(targetLanguage || "vi") !== "vi" || !titleHintsEnabled()) return "";
    var source = String(text || "");
    var found = {};
    var order = [];
    for (var s = 0; s < TITLE_HINT_SUFFIXES.length; s++) {
        var suffix = TITLE_HINT_SUFFIXES[s][0];
        var trung = TITLE_HINT_SUFFIXES[s][1];
        var viet = TITLE_HINT_SUFFIXES[s][2];
        var word = kind === "trung" ? trung : viet;
        if (!word) continue;
        var from = 0;
        while (order.length < TITLE_HINTS_MAX) {
            var at = source.indexOf(suffix, from);
            if (at < 0) break;
            from = at + suffix.length;
            // 叔/伯 viết đôi (叔叔, 伯伯) đã có mục riêng; tránh gợi ý lặp "họ + thúc".
            if ((suffix === "叔" || suffix === "伯") && source.charAt(at + 1) === suffix) continue;
            var surnameVi = "";
            var surnameZh = "";
            if (at >= 2 && TITLE_HINT_COMPOUND_SURNAMES[source.substring(at - 2, at)]) {
                surnameZh = source.substring(at - 2, at);
                surnameVi = TITLE_HINT_COMPOUND_SURNAMES[surnameZh];
            } else if (at >= 1 && TITLE_HINT_SURNAMES[source.charAt(at - 1)]) {
                surnameZh = source.charAt(at - 1);
                surnameVi = TITLE_HINT_SURNAMES[surnameZh];
            }
            if (!surnameVi) continue;
            // 小/老/大 + họ + danh hiệu (小李姐...) là biệt danh ghép, theo quy tắc biệt danh nên không gợi ý.
            var beforeSurname = at - surnameZh.length - 1;
            if (beforeSurname >= 0 && "小老大".indexOf(source.charAt(beforeSurname)) >= 0) continue;
            var form = surnameZh + suffix;
            if (found[form]) continue;
            found[form] = true;
            order.push(form + " → " + (kind === "trung" ? surnameVi + " " + word : word + " " + surnameVi));
        }
    }
    return order.length === 0 ? "" : order.join("; ");
}

function titleHintsBlock(text, titleId, targetLanguage) {
    var hints = titleHintsBuild(text, titleId, targetLanguage);
    if (!hints) return "";
    return "CÁCH GỌI NGƯỜI NGOÀI XUẤT HIỆN TRONG ĐOẠN NÀY (bắt buộc dùng đúng, ưu tiên hơn mọi dòng bộ nhớ có cùng nguồn): " + hints + ".";
}
