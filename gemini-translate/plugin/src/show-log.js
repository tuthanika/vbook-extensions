function execute() {
    var arr = [];
    try { arr = JSON.parse(localStorage.getItem("dbg_log") || "[]"); } catch (e) {}
    return Response.success(arr.slice(-20).join("\n") || "Chưa có log");
}