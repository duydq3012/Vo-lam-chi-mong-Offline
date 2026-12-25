// Stable entry point for npm, systemd and staging scripts.
// Admin-edited settings (server/src/config/store.cjs) are applied before any game module loads, so
// a module that reads its config into constants at load time already sees the override.
const settings = require("./src/config/store.cjs");
const loaded = settings.init(settings.defaultDir());
if (loaded.length) console.log("Cấu hình do quản trị viên sửa: " + loaded.join(", "));
require("./src/app.cjs");
