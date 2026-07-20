/**
 * Rice Anti-Raid / Anti-Nuke Bot  —  chế độ Guardian tự động
 *
 * Bot bảo vệ server TỰ ĐỘNG ngay khi vào server. Không cần thao tác gì để nó chạy.
 * Chỉ có 2 slash command để bật/tắt:  /on  và  /off
 * -> Chỉ CHỦ SERVER hoặc ADMIN TỔNG (superAdmins trong config) mới dùng được.
 *
 * Cơ chế phòng thủ:
 *   - Giám sát audit log của các hành động nguy hiểm.
 *   - Đếm số lần mỗi "executor" thực hiện 1 loại hành động trong 1 cửa sổ thời gian.
 *   - Vượt ngưỡng -> tự động tước toàn bộ role / kick / ban kẻ đó (trừ whitelist & bot).
 *   - Raid tham gia hàng loạt -> bật lockdown (nâng verification) + xử lý acc mới.
 *
 * Yêu cầu: discord.js v14, Node.js v16.9+.
 * Bot cần quyền: View Audit Log, Manage Roles, Ban Members, Kick Members,
 *                Manage Guild, Manage Channels — role bot phải CAO HƠN kẻ tấn công.
 */

const fs = require("fs");
const path = require("path");
const {
  Client,
  GatewayIntentBits,
  Events,
  AuditLogEvent,
  PermissionFlagsBits,
  EmbedBuilder,
  GuildVerificationLevel,
  SlashCommandBuilder,
  MessageFlags,
  ChannelType,
} = require("discord.js");

const config = require("./config/config.json");

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,        // privileged: bật "Server Members Intent"
    GatewayIntentBits.GuildModeration,     // ban events
    GatewayIntentBits.GuildWebhooks,
    GatewayIntentBits.GuildEmojisAndStickers,
  ],
});

/* ------------------------------------------------------------------ *
 *  Trạng thái bật/tắt theo từng server (lưu ra file)                 *
 * ------------------------------------------------------------------ */

const STATE_PATH = path.join(__dirname, "data", "state.json");

function loadState() {
  try {
    return JSON.parse(fs.readFileSync(STATE_PATH, "utf8"));
  } catch {
    return {};
  }
}
function saveState() {
  fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true });
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
}

let state = loadState();

/** Mặc định BẬT (guardian tự động) trừ khi bị /off. */
function isEnabled(guildId) {
  const s = state[guildId];
  if (s && typeof s.enabled === "boolean") return s.enabled;
  return config.defaultEnabled !== false;
}
function setEnabled(guildId, value) {
  state[guildId] = { ...state[guildId], enabled: value };
  saveState();
}

/* ------------------------------------------------------------------ *
 *  Tiện ích                                                          *
 * ------------------------------------------------------------------ */

const isWhitelisted = (id) => config.whitelist.includes(id);
const isSuperAdmin = (userId, guild) =>
  userId === guild.ownerId || config.superAdmins.includes(userId);
const isSimGuild = (id) => (config.simGuilds || []).includes(id);

/* Trạng thái giả lập tấn công (dry-run). guildId -> report object. */
const simActive = new Set();
const simRuns = new Map();

async function report(guild, title, description, color = 0xffcc00) {
  console.log(`[${new Date().toISOString()}] ${title} :: ${description}`);
  if (!config.logChannelId) return;
  const channel = await guild.channels.fetch(config.logChannelId).catch(() => null);
  if (!channel || !channel.isTextBased()) return;
  const embed = new EmbedBuilder()
    .setTitle(title)
    .setDescription(description)
    .setColor(color)
    .setTimestamp(new Date());
  channel.send({ embeds: [embed] }).catch(() => {});
}

/** Bộ đếm cửa sổ thời gian trượt. key = `${executorId}:${actionKey}`. */
const buckets = new Map();
function registerHit(executorId, actionKey, limit, windowMs) {
  const now = Date.now();
  const id = `${executorId}:${actionKey}`;
  const arr = (buckets.get(id) || []).filter((t) => now - t < windowMs);
  arr.push(now);
  buckets.set(id, arr);
  return arr.length >= limit;
}

setInterval(() => {
  const now = Date.now();
  for (const [id, arr] of buckets) {
    const kept = arr.filter((t) => now - t < 60000);
    if (kept.length) buckets.set(id, kept);
    else buckets.delete(id);
  }
}, 60000);

/** Lấy executor từ audit log — chỉ chấp nhận entry vừa mới xảy ra. */
async function fetchExecutor(guild, auditType) {
  const me = guild.members.me;
  if (!me || !me.permissions.has(PermissionFlagsBits.ViewAuditLog)) return null;
  const logs = await guild.fetchAuditLogs({ type: auditType, limit: 1 }).catch(() => null);
  const entry = logs?.entries.first();
  if (!entry) return null;
  if (Date.now() - entry.createdTimestamp > 10000) return null;
  return entry.executor;
}

/** Trừng phạt kẻ tấn công. */
async function punish(guild, executor, reason) {
  if (!executor || executor.id === client.user.id) return;
  if (isWhitelisted(executor.id)) return;
  if (executor.id === guild.ownerId) {
    return report(guild, "⚠️ Chủ server thực hiện hành động nghi ngờ", `${executor.tag} — ${reason}`, 0xff0000);
  }

  const member = await guild.members.fetch(executor.id).catch(() => null);
  if (!member) return;

  const me = guild.members.me;
  if (member.roles.highest.position >= me.roles.highest.position) {
    return report(
      guild,
      "❌ Không thể xử lý kẻ tấn công",
      `${executor.tag} có role cao hơn/bằng bot. Hãy kéo role của bot lên trên cùng!`,
      0xff0000
    );
  }

  const mode = config.punishment;
  try {
    if (mode === "ban") await member.ban({ reason });
    else if (mode === "kick") await member.kick(reason);
    else await member.roles.set([], reason); // removeRoles: tước sạch quyền
    await report(
      guild,
      "🛡️ Đã chặn kẻ tấn công",
      `**${executor.tag}** (\`${executor.id}\`)\nLý do: ${reason}\nHình thức: \`${mode}\``,
      0xff0000
    );
  } catch (err) {
    await report(guild, "❌ Lỗi khi xử lý", `${executor.tag}: ${err.message}`, 0xff0000);
  }
}

/* ------------------------------------------------------------------ *
 *  Watcher chống nuke                                                *
 * ------------------------------------------------------------------ */

const WATCHERS = [
  { event: Events.ChannelDelete,      audit: AuditLogEvent.ChannelDelete, key: "channelDelete", label: "xóa kênh hàng loạt" },
  { event: Events.ChannelCreate,      audit: AuditLogEvent.ChannelCreate, key: "channelCreate", label: "spam tạo kênh" },
  { event: Events.GuildRoleDelete,    audit: AuditLogEvent.RoleDelete,    key: "roleDelete",    label: "xóa role hàng loạt" },
  { event: Events.GuildRoleCreate,    audit: AuditLogEvent.RoleCreate,    key: "roleCreate",    label: "spam tạo role" },
  { event: Events.GuildBanAdd,        audit: AuditLogEvent.MemberBanAdd,  key: "memberBan",     label: "ban thành viên hàng loạt" },
  { event: Events.GuildMemberRemove,  audit: AuditLogEvent.MemberKick,    key: "memberKick",    label: "kick thành viên hàng loạt" },
  { event: Events.GuildEmojiDelete,   audit: AuditLogEvent.EmojiDelete,   key: "emojiDelete",   label: "xóa emoji hàng loạt" },
  { event: Events.GuildStickerDelete, audit: AuditLogEvent.StickerDelete, key: "stickerDelete", label: "xóa sticker hàng loạt" },
];

for (const w of WATCHERS) {
  const th = config.thresholds[w.key];
  if (!th) continue;
  client.on(w.event, async (arg) => {
    const guild = arg.guild ?? arg;
    if (!guild || !guild.id || !isEnabled(guild.id)) return;
    const executor = await fetchExecutor(guild, w.audit);
    if (!executor) return;

    const self = executor.id === client.user.id;

    // Chế độ giả lập: hành động do chính bot tạo ra -> ghi nhận PHÁT HIỆN (dry-run),
    // không bao giờ tự trừng phạt bot.
    if (self && simActive.has(guild.id)) {
      if (registerHit("SIM", w.key, th.limit, th.windowMs)) {
        const rep = simRuns.get(guild.id);
        if (rep && !rep.detected[w.key]) {
          rep.detected[w.key] = Date.now() - rep.startedAt;
          await report(
            guild,
            "🧪 SIM — Đã phát hiện tấn công",
            `Watcher \`${w.key}\` kích hoạt sau **${rep.detected[w.key]}ms** ` +
              `(ngưỡng ${th.limit}/${th.windowMs / 1000}s). Ở chế độ thật, kẻ tấn công sẽ bị \`${config.punishment}\`.`,
            0x00aaff
          );
        }
      }
      return;
    }

    if (self || isWhitelisted(executor.id)) return;
    if (registerHit(executor.id, w.key, th.limit, th.windowMs)) {
      await punish(guild, executor, `Phát hiện ${w.label} (>${th.limit} lần / ${th.windowMs / 1000}s)`);
    }
  });
}

// Webhook create (spam @everyone kiểu "trol")
{
  const th = config.thresholds.webhookCreate;
  if (th) {
    client.on(Events.WebhooksUpdate, async (channel) => {
      const guild = channel.guild;
      if (!guild || !isEnabled(guild.id)) return;
      const executor = await fetchExecutor(guild, AuditLogEvent.WebhookCreate);
      if (!executor || executor.id === client.user.id || isWhitelisted(executor.id)) return;
      if (registerHit(executor.id, "webhookCreate", th.limit, th.windowMs)) {
        await punish(guild, executor, `Spam tạo webhook (>${th.limit} / ${th.windowMs / 1000}s)`);
      }
    });
  }
}

/* ------------------------------------------------------------------ *
 *  Chống raid tham gia hàng loạt                                     *
 * ------------------------------------------------------------------ */

const joinTracker = new Map();
const lockdowns = new Map();

async function enableLockdown(guild) {
  if (lockdowns.has(guild.id)) return;
  const original = guild.verificationLevel;
  await guild.setVerificationLevel(GuildVerificationLevel.Highest, "Anti-raid lockdown").catch(() => {});
  const timeout = setTimeout(() => disableLockdown(guild), config.antiRaid.lockdownDurationMs);
  lockdowns.set(guild.id, { originalLevel: original, timeout });
  await report(guild, "🚨 LOCKDOWN BẬT", "Phát hiện raid tham gia hàng loạt — đã nâng verification lên mức cao nhất.", 0xff0000);
}

async function disableLockdown(guild) {
  const s = lockdowns.get(guild.id);
  if (!s) return;
  clearTimeout(s.timeout);
  await guild.setVerificationLevel(s.originalLevel, "Kết thúc anti-raid lockdown").catch(() => {});
  lockdowns.delete(guild.id);
  await report(guild, "✅ LOCKDOWN TẮT", "Đã khôi phục mức verification ban đầu.", 0x00ff00);
}

if (config.antiRaid.enabled) {
  client.on(Events.GuildMemberAdd, async (member) => {
    const { guild } = member;
    if (!isEnabled(guild.id)) return;
    const ar = config.antiRaid;

    const accountAgeDays = (Date.now() - member.user.createdTimestamp) / 86400000;

    const now = Date.now();
    const arr = (joinTracker.get(guild.id) || []).filter((t) => now - t < ar.joinWindowMs);
    arr.push(now);
    joinTracker.set(guild.id, arr);

    const raiding = arr.length >= ar.joinLimit;
    if (raiding) await enableLockdown(guild);

    if ((raiding || lockdowns.has(guild.id)) && accountAgeDays < ar.minAccountAgeDays) {
      if (ar.raidAction === "ban") {
        await member.ban({ reason: "Anti-raid: acc mới tham gia trong lúc raid" }).catch(() => {});
      } else {
        await member.kick("Anti-raid: acc mới tham gia trong lúc raid").catch(() => {});
      }
    }
  });
}

/* ------------------------------------------------------------------ *
 *  Slash command:  /on  và  /off                                    *
 * ------------------------------------------------------------------ */

const SLASH_COMMANDS = [
  new SlashCommandBuilder()
    .setName("on")
    .setDescription("BẬT bảo vệ chống raid/nuke cho server này")
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .toJSON(),
  new SlashCommandBuilder()
    .setName("off")
    .setDescription("TẮT bảo vệ chống raid/nuke cho server này")
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .toJSON(),
  new SlashCommandBuilder()
    .setName("lockdown")
    .setDescription("Khóa chat TẤT CẢ kênh (chặn @everyone gửi tin) — chống bot spam")
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .toJSON(),
  new SlashCommandBuilder()
    .setName("unlock")
    .setDescription("Mở khóa chat tất cả kênh đã bị lockdown")
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .toJSON(),
  new SlashCommandBuilder()
    .setName("sim")
    .setDescription("Giả lập tấn công (dry-run) để kiểm tra khả năng phát hiện — chỉ trên server test")
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addStringOption((o) =>
      o
        .setName("scenario")
        .setDescription("Kịch bản giả lập")
        .addChoices(
          { name: "Spam tạo & xóa kênh", value: "channel" },
          { name: "Spam tạo & xóa role", value: "role" },
          { name: "Cả hai", value: "both" }
        )
    )
    .addIntegerOption((o) =>
      o
        .setName("count")
        .setDescription("Số lần thao tác (2–25, mặc định 8)")
        .setMinValue(2)
        .setMaxValue(25)
    )
    .addStringOption((o) =>
      o.setName("guild_id").setDescription("ID server test (mặc định: server hiện tại)")
    )
    .toJSON(),
];

/**
 * Khóa / mở chat toàn bộ kênh cho @everyone.
 * lock=true  -> chặn gửi tin (chống bot spam @everyone).
 * lock=false -> khôi phục (bỏ override SendMessages).
 * Trả về số kênh xử lý thành công.
 */
async function setChatLock(guild, lock) {
  const everyone = guild.roles.everyone;
  let count = 0;
  for (const channel of guild.channels.cache.values()) {
    if (!channel.permissionOverwrites) continue; // bỏ qua category ảo / kênh không hỗ trợ
    const ok = await channel.permissionOverwrites
      .edit(everyone, { SendMessages: lock ? false : null }, {
        reason: lock ? "Lockdown thủ công (chống spam)" : "Mở khóa lockdown",
      })
      .then(() => true)
      .catch(() => false);
    if (ok) count++;
  }
  return count;
}

/**
 * Chạy giả lập tấn công trên 1 guild test: tạo rồi xóa các kênh/role tên "sim-test-*".
 * Chỉ đụng đến thứ nó tự tạo; tự dọn sạch sau khi xong. KHÔNG ban/kick, KHÔNG xóa đồ thật.
 */
async function runSimulation(guild, scenario, count) {
  // Xóa bộ đếm SIM cũ để mỗi lần chạy đo lại từ đầu.
  for (const k of [...buckets.keys()]) if (k.startsWith("SIM:")) buckets.delete(k);

  const rep = { startedAt: Date.now(), actions: 0, cleaned: 0, detected: {} };
  simRuns.set(guild.id, rep);
  simActive.add(guild.id);

  try {
    if (scenario === "channel" || scenario === "both") {
      const created = [];
      for (let i = 0; i < count; i++) {
        const ch = await guild.channels
          .create({ name: `sim-test-${i}`, type: ChannelType.GuildText })
          .catch(() => null);
        if (ch) {
          created.push(ch);
          rep.actions++;
        }
      }
      for (const ch of created) {
        if (await ch.delete("sim cleanup").then(() => true).catch(() => false)) rep.cleaned++;
      }
    }

    if (scenario === "role" || scenario === "both") {
      const created = [];
      for (let i = 0; i < count; i++) {
        const r = await guild.roles.create({ name: `sim-test-${i}` }).catch(() => null);
        if (r) {
          created.push(r);
          rep.actions++;
        }
      }
      for (const r of created) {
        if (await r.delete("sim cleanup").then(() => true).catch(() => false)) rep.cleaned++;
      }
    }
  } finally {
    // Giữ simActive thêm vài giây để các audit event đến muộn vẫn được ghi nhận.
    await new Promise((res) => setTimeout(res, 3000));
    simActive.delete(guild.id);
  }
  return rep;
}

async function registerCommands(guild) {
  await guild.commands.set(SLASH_COMMANDS).catch((err) =>
    console.error(`Không đăng ký được lệnh cho ${guild.name}: ${err.message}`)
  );
}

client.on(Events.InteractionCreate, async (interaction) => {
  if (!interaction.isChatInputCommand() || !interaction.guild) return;
  const cmd = interaction.commandName;
  const known = ["on", "off", "sim", "lockdown", "unlock"];
  if (!known.includes(cmd)) return;

  // Chỉ chủ server hoặc admin tổng mới được chỉnh.
  if (!isSuperAdmin(interaction.user.id, interaction.guild)) {
    return interaction.reply({
      content: "❌ Chỉ **chủ server** hoặc **admin tổng** mới dùng được lệnh này.",
      flags: MessageFlags.Ephemeral,
    });
  }

  if (cmd === "on" || cmd === "off") {
    const turnOn = cmd === "on";
    setEnabled(interaction.guild.id, turnOn);
    return interaction.reply({
      content: turnOn
        ? "🛡️ Đã **BẬT** bảo vệ chống raid/nuke. Bot đang canh gác tự động."
        : "⚠️ Đã **TẮT** bảo vệ. Server hiện không được bot bảo vệ.",
      flags: MessageFlags.Ephemeral,
    });
  }

  if (cmd === "lockdown" || cmd === "unlock") {
    const lock = cmd === "lockdown";
    await interaction.reply({
      content: lock ? "🔒 Đang khóa chat tất cả kênh..." : "🔓 Đang mở khóa tất cả kênh...",
      flags: MessageFlags.Ephemeral,
    });
    const count = await setChatLock(interaction.guild, lock);
    if (!lock) await disableLockdown(interaction.guild); // gỡ luôn lockdown verification nếu có
    return interaction.editReply({
      content: lock
        ? `🔒 Đã **khóa chat** ${count} kênh. @everyone không gửi tin được nữa. Dùng \`/unlock\` để mở lại.`
        : `🔓 Đã **mở khóa** ${count} kênh.`,
    });
  }

  // ----- /sim -----
  const targetId = interaction.options.getString("guild_id") || interaction.guild.id;

  // Rào an toàn: chỉ chạy trên server nằm trong danh sách simGuilds.
  if (!isSimGuild(targetId)) {
    return interaction.reply({
      content:
        `❌ Không cho phép giả lập trên server \`${targetId}\`.\n` +
        "Chỉ chạy được trên server nằm trong `simGuilds` (server test của bạn).",
      flags: MessageFlags.Ephemeral,
    });
  }

  const targetGuild = client.guilds.cache.get(targetId);
  if (!targetGuild) {
    return interaction.reply({
      content: `❌ Bot không có trong server \`${targetId}\`. Hãy mời bot vào server test trước.`,
      flags: MessageFlags.Ephemeral,
    });
  }
  if (simActive.has(targetGuild.id)) {
    return interaction.reply({
      content: "⏳ Một phiên giả lập đang chạy trên server này. Chờ nó xong đã.",
      flags: MessageFlags.Ephemeral,
    });
  }
  if (!isEnabled(targetGuild.id)) {
    return interaction.reply({
      content: "⚠️ Bảo vệ đang TẮT trên server test. Dùng `/on` trước rồi mới `/sim`.",
      flags: MessageFlags.Ephemeral,
    });
  }

  const scenario = interaction.options.getString("scenario") || "both";
  const count = interaction.options.getInteger("count") || 8;

  await interaction.reply({
    content: `🧪 Bắt đầu giả lập \`${scenario}\` x${count} trên **${targetGuild.name}** (dry-run, chỉ tạo/xóa \`sim-test-*\`)...`,
    flags: MessageFlags.Ephemeral,
  });

  const rep = await runSimulation(targetGuild, scenario, count);

  const lines = Object.entries(rep.detected).map(([k, ms]) => `• \`${k}\`: phát hiện sau **${ms}ms**`);
  const summary =
    `✅ **Giả lập xong** trên **${targetGuild.name}**\n` +
    `Thao tác đã thực hiện: **${rep.actions}** • Đã tự dọn: **${rep.cleaned}**\n\n` +
    (lines.length
      ? `**Watcher đã phát hiện:**\n${lines.join("\n")}\n\n` +
        "→ Cơ chế phát hiện HOẠT ĐỘNG. Ở chế độ thật (kẻ tấn công là tài khoản khác), " +
        `bot sẽ \`${config.punishment}\` kẻ đó ngay khi vượt ngưỡng.`
      : "⚠️ Không watcher nào kích hoạt — có thể `count` thấp hơn ngưỡng, hoặc bot thiếu quyền **View Audit Log**. " +
        "Tăng `count` hoặc kiểm tra quyền rồi thử lại.");

  await interaction.editReply({ content: summary });
});

/* ------------------------------------------------------------------ */

client.once(Events.ClientReady, async (c) => {
  console.log(`🛡️  Anti-Raid Guardian online: ${c.user.tag}`);
  console.log(`    Đang bảo vệ ${c.guilds.cache.size} server (mặc định BẬT).`);
  c.user.setActivity("chống raid / nuke", { type: 3 }); // WATCHING
  for (const guild of c.guilds.cache.values()) {
    await registerCommands(guild);
  }
});

client.on(Events.GuildCreate, (guild) => registerCommands(guild));

process.on("unhandledRejection", (err) => console.error("unhandledRejection:", err));

client.login(config.token);
