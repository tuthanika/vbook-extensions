# Gemini-End v1 — báo cáo rà soát

Ext mới hoàn toàn (tên `Gemini-End`, version 1), tách khỏi `Gemini Dev-Mod` nên không ảnh hưởng bản đang test. Code gốc là v50; mọi tính năng ngoài phần prompt giữ nguyên.

## 1. Cấu trúc prompt: mỗi quy tắc một chủ

| Lớp | Chủ của | Không được chứa |
|---|---|---|
| Lõi (prompt hệ thống) | Nhiệm vụ, thứ tự ưu tiên, nội dung vs câu chữ, nhất quán tên/danh xưng, bộ nhớ, định dạng, tự kiểm tra | Quy ước thể loại, đại từ, giọng |
| Thể loại | Bối cảnh, thuật ngữ, quy ước địa danh; 4 dòng `@...=` đặt mặc định cho các trục khác; dòng `{block:ID}` chèn khối | Đại từ, văn phong |
| Khối dùng chung (9) | Đoạn quy tắc từng bị chép ở nhiều thể loại | — |
| Đại từ (9) | tôi/anh/em, ta/ngươi, lời kể, độc thoại | Danh hiệu |
| Danh hiệu (9) | lão sư, tổng, tước vị, kính ngữ | Đại từ |
| Độ tự do câu chữ (3) | Sát nguyên tác / Cân bằng / Làm mượt | Giọng cảm xúc |
| Giọng kể (9) | hài, u ám, căng thẳng... | Độ tự do câu chữ |
| Prompt lách, Bộ nhớ | như cũ | — |

Thứ tự trong prompt: lõi → thể loại → xưng hô → bộ nhớ → yêu cầu riêng → loại nội dung → **văn phong (cuối, sát văn bản)**.

Quy tắc chọn giá trị từng trục: ô chọn riêng của truyện > chỉ thị `@` của thể loại > mặc định (`none`, `sat-nguyen-tac`, `mac-dinh`). Mặc định thể loại chỉ áp dụng khi dịch sang tiếng Việt; dịch sang ngôn ngữ khác thì chỉ lựa chọn riêng của truyện có tác dụng.

## 2. Menu cấu hình

- Mục **Thư viện prompt** (mới) chứa 6 bảng sửa được: Thể loại, Khối dùng chung, Đại từ, Danh hiệu, Độ tự do câu chữ, Giọng kể. Mỗi bảng thêm/sửa/xóa như thư viện prompt lách.
- Mục **Prompts** giữ prompt hệ thống, thư viện prompt lách, prompt lách mặc định.
- Theo truyện: 4 ô chọn (Đại từ, Danh hiệu, Độ tự do câu chữ, Giọng kể), mặc định "Theo thể loại"; thay cho 2 ô cũ (Yêu cầu xưng hô, Sắc thái).
- Cú pháp thể loại: 4 dòng đầu `@dai-tu=`, `@danh-hieu=`, `@tu-do=`, `@giong=` (ID hoặc `none`); dòng chỉ chứa `{block:ID}` được thay bằng nội dung khối.

## 3. Đối chiếu tính năng cũ

- Hàm bị bỏ (15) đều là hàm của cơ chế xưng hô/sắc thái cũ, đã có hàm thay: `translationResolveAxes`, `translationComposeAddressPrompt`, `translationComposeStylePrompt`, `translationLoadGenre`, `translationLibrary*`.
- Mọi ô cấu hình khác không đổi (so tên từng mục ở cả 6 mục cũ): chỉ mất 2 ô theo truyện (xưng hô, sắc thái) và thêm 4 ô trục + 6 thư viện.
- Giữ nguyên: nhóm API key và báo trạng thái key, temp theo thể loại và công tắc theo truyện, thinking, bộ lọc an toàn, sửa chữ Hán sót, QT/Baidu, bộ nhớ dịch và tự học, phân tích tên, xuất bộ nhớ, nhật ký, action nạp lại/khôi phục, danh sách thể loại (21), prompt lách (7).
- Log mới có dòng `AXES style=... dai-tu=ID(nguồn,chars) ...` ghi rõ từng trục lấy từ truyện/thể loại/mặc định.

## 4. Quy tắc cũ → vị trí mới (không bỏ sót)

| Quy tắc cũ | Vị trí mới |
|---|---|
| Vai trò, nhiệm vụ, TTS | Lõi dòng 1 |
| Ưu tiên (1)–(6) | Lõi; (1) có thêm nhân vật, giới tính, quan hệ; văn phong thành (5) |
| Danh xưng xác định từ nguyên tác, yêu cầu xưng hô chỉ là ưu tiên, "nghe tự nhiên hơn" | Lõi |
| Bộ nhớ chỉ là dữ liệu nhận diện | Lõi |
| Lời kể/thoại/độc thoại chỉ để chọn đại từ; danh xưng nhất quán kể cả lời thoại | Lõi |
| Không làm kiểu cách/suồng sã/thô hơn nguyên tác | Lõi (độ thô, trang trọng là NỘI DUNG) + Giọng mặc định |
| Nội dung vs câu chữ | Lõi |
| Không dịch từng chữ, thơ giữ nhịp, không thêm bớt, không đoán giới tính | Lõi |
| Biệt danh 茜茜/小刘/老刘/阿强 | Lõi |
| Giữ số liệu, URL, placeholder, HTML | Lõi |
| Tự kiểm tra, chỉ trả bản dịch | Lõi |
| Mỗi dòng/đoạn nguồn = một dòng/đoạn dịch | **Mới** (lõi) |
| "Chỉ chỉnh câu chữ khi cần" (giọng mặc định cũ) | Độ tự do: Sát nguyên tác |
| Làm mượt (v73) | Độ tự do: Làm mượt |
| Địa danh hiện đại/cổ phong/phó bản/hiện trường, thơ cổ phong, nhất quán thế giới, cảnh hành động, giao diện số liệu | Khối dùng chung (trước chép lặp 2–5 lần) |
| Dòng "loại dấu vết dịch máy" (đô thị, thương chiến) | Độ tự do: Cân bằng |
| Kính ngữ Nhật trong Light Novel | Danh hiệu: Nhật Bản |
| Preset xưng hô cũ (9) | Tách thành Đại từ (9) + Danh hiệu (9); `hien-dai-tq` = Đại từ hiện đại trung tính + Danh hiệu Hán Việt cố định; `hien-dai-kieu-trung` = Đại từ linh hoạt + Danh hiệu theo thân thiết |
| Dòng ưu tiên và "hai chiều" lặp trong từng preset | Viết 1 lần trong code, đứng ở đầu/cuối khối xưng hô |
| `TONE_COMMON_RULE` lặp ở 9 giọng | Bỏ; thay bằng 1 dòng tiêu đề VĂN PHONG |
| Mới: danh hiệu `thuan-viet`; khối `doi-song-hien-dai` (cho Đô thị, vốn chỉ có 3 dòng) | Thêm |

## 5. Kết quả công cụ kiểm tra (21 thể loại × mặc định)

- 0 vấn đề: chỉ thị `@` đều trỏ tới ID có thật; khối bắt buộc theo nhóm thể loại đều có; không còn `{...}` chưa thay, không lộ dòng `@`; đủ 11 cụm khóa của prompt cũ; không có câu trùng trong prompt hoàn chỉnh.
- Chạy giả lập 5 tình huống dịch: mặc định, ghi đè theo truyện, dịch sang tiếng Anh, thể loại biên tập, thể loại tự thêm có khối thiếu và ID sai (đều rơi về mặc định và ghi vào log, không lỗi).
- Độ dài (ký tự, cùng tính năng: thể loại + Hán Việt cố định + làm mượt): Ngôn tình hiện đại 6.610 so với 6.928 cũ; Đô thị 6.180 so với 6.425; Huyền huyễn 6.979 so với 7.261. Ngắn hơn khoảng 4%, **không giảm một nửa**; lợi ích chính là hết chồng chéo, không phải ngắn hơn nhiều. Muốn nhẹ hơn cho Gemma, đặt Độ tự do hoặc Danh hiệu về "Tắt" ở truyện cần.

## 6. Thay đổi hành vi mặc định (cần biết)

- Ô theo truyện mặc định "Theo thể loại" nên Đại từ, Danh hiệu, Độ tự do **tự có giá trị theo thể loại** (trước đây ô xưng hô mặc định là tắt). Muốn như cũ: chọn "Tắt" ở từng ô.
- Mặc định Độ tự do: Cân bằng cho ngôn tình/đô thị/light novel/điền văn/kinh doanh/huyền huyễn/kiếm hiệp/fantasy/huyền ảo/mạt thế/tự nhiên; Sát nguyên tác cho lịch sử, triều đường, trinh thám, vô hạn lưu, game, khoa huyễn, tà dị, sắc hiệp; Biên tập convert: tắt.
- "Nạp lại prompt mặc định" xóa cả mục bạn tự thêm trong 6 thư viện mới (giống cách cũ với thư viện xưng hô); bản mở lại cấu hình chỉ bổ sung mục mặc định còn thiếu, không ghi đè mục đã sửa.

## 7. Chưa kiểm chứng

Chưa chạy trong ứng dụng vBook thật và chưa dịch thử bằng model. Phần đã chạy là mô phỏng bằng Node với cơ sở dữ liệu giả; cần bạn mở màn hình cấu hình và dịch thử vài chương để xác nhận.

## 8. Sửa sau lần dịch thử đầu (version 2)

Hai lỗi độc lập, đều đã tái hiện và kiểm tra bằng giả lập:

**A. Prompt xưng hô (thầy Chu, Lương dì)**
- Quy tắc Danh hiệu cũ chỉ nêu dạng tiếng Việt cần tránh, không nêu chữ Hán nguồn làm điểm bám, và cấm cả "anh/chị" nên model áp luôn "đặt sau họ/tên" cho từ thân tộc → "Lương dì". Nay: nêu rõ nguồn (周老师, 李总, 林姐...), ví dụ Chu lão sư, và loại trừ hai nhóm: biệt danh tiền tố 老X/小X/阿X (theo quy tắc biệt danh) và từ thân tộc.
- Từ thân tộc (姨, 叔, 伯, 婶, 爷爷, 奶奶...) thuộc trục Đại từ (3 mục hiện đại): dùng từ thân tộc tiếng Việt đặt **trước** tên (dì Lương, chú Trần, bác Vương), không đảo ra sau tên.
- Tiêu đề phần VĂN PHONG nay nói rõ: tên riêng, biệt danh, danh hiệu, đại từ, thuật ngữ đã quy ước ở các phần trên không được đổi chỉ để câu mượt hơn (trước đây "chọn cách nói tự nhiên" của Làm mượt kéo "Chu lão sư" thành "thầy Chu").

**B. Bộ nhớ dịch lọc 老周 thành Chu**
- Nguyên nhân: prompt tự học cấm đưa "danh xưng" vào target nên model bỏ chữ "lão" (老周 → "Chu"); khi gặp bí danh không có bản dịch riêng, code còn thay bằng target của tên chính. Hai điều này khiến bộ nhớ ép model dịch "lão Chu" thành "Chu" ở lời kể.
- Sửa prompt tự học và prompt phân tích: biệt danh 老X/小X/阿X là ngoại lệ, phải ghi đủ tiền tố (老周 → Lão Chu); cụm họ/tên + danh hiệu hoặc từ thân tộc (周老师, 李总, 林姐, 梁姨) không ghi vào bộ nhớ.
- Sửa code (không phụ thuộc model): khi lưu, loại bản dịch biệt danh 老X/小X/阿X nếu mất tiền tố Lão/Tiểu/A; khi nạp vào prompt, không còn dùng target của tên chính thay cho bí danh, bí danh dạng danh hiệu/thân tộc và mục nhân vật dạng 周老师 bị bỏ qua. Nếu bí danh chưa có bản dịch riêng, dòng nhân vật ghi "dịch theo quy tắc biệt danh, không thay bằng tên chính".
- Dữ liệu sai đã học từ trước không cần xóa tay: bị lọc khi nạp vào prompt (log ghi `MEMORY ALIAS TARGET REJECTED`, `MEMORY TITLE FORM SKIPPED`).
- Giới hạn: kiểm tra tiền tố chỉ áp dụng khi dịch sang tiếng Việt và chỉ cho 老/小/阿; danh sách hậu tố danh hiệu là 15 từ thông dụng (老师, 老板, 总, 哥, 姐, 姨, 叔, 伯, 婶...), danh hiệu hiếm hơn vẫn có thể lọt vào bộ nhớ.
