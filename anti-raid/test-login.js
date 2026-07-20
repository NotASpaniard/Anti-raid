// Kiểm tra kết nối: đăng nhập, in thông tin bot & danh sách server, rồi thoát.
const { Client, GatewayIntentBits } = require("discord.js");
const { token, simGuilds } = require("./config/config.json");

const client = new Client({ intents: [GatewayIntentBits.Guilds] });

const timer = setTimeout(() => {
  console.error("❌ Hết thời gian chờ (15s) — token sai hoặc mạng lỗi?");
  process.exit(1);
}, 15000);

client.once("clientReady", (c) => {
  clearTimeout(timer);
  console.log(`✅ Đăng nhập OK: ${c.user.tag} (id ${c.user.id})`);
  console.log(`   Số server bot đang ở: ${c.guilds.cache.size}`);
  for (const g of c.guilds.cache.values()) {
    const flag = (simGuilds || []).includes(g.id) ? "  <-- server test (simGuilds)" : "";
    console.log(`   - ${g.name} (${g.id})${flag}`);
  }
  const inClone = c.guilds.cache.has((simGuilds || [])[0]);
  console.log(inClone ? "✅ Bot ĐÃ ở trong server test." : "⚠️ Bot CHƯA ở trong server test — hãy mời bot vào.");
  client.destroy();
  process.exit(0);
});

client.on("error", (e) => console.error("error:", e.message));
client.login(token).catch((e) => {
  clearTimeout(timer);
  console.error("❌ Login thất bại:", e.message);
  process.exit(1);
});
