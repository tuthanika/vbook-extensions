function execute() {
    return Response.success([
        { id: "zh", name: "Tiếng Trung (Tự động)", type: "from" },
        { id: "zh-CN", name: "Tiếng Trung Giản Thể", type: "from" },
        { id: "zh-TW", name: "Tiếng Trung Phồn Thể", type: "from" },
        { id: "en", name: "Tiếng Anh" },
        { id: "ja", name: "Tiếng Nhật", type: "from" },
        { id: "ko", name: "Tiếng Hàn", type: "from" },
        { id: "vi", name: "Tiếng Việt" }
    ]);
}