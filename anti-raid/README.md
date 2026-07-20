# Rice Anti-Raid / Anti-Nuke Bot — Guardian tự động

Bot phòng thủ **tự động**, phát hiện và chặn các công cụ nuker (như Rice Beamer)
hoạt động bằng cách lạm dụng một tài khoản admin để phá hoại server hàng loạt.

Bot **bảo vệ ngay khi vào server** — không cần thao tác. Chỉ có 2 lệnh để bật/tắt.

## Nó chống được gì?

| Tấn công của nuker              | Cách anti-raid phản ứng                                     |
| ------------------------------- | ---------------------------------------------------------- |
| `dc` xóa sạch kênh              | Đếm `ChannelDelete` trong audit log → tước role kẻ tấn công |
| `dr` / `de` / `ds` xóa role/emoji/sticker | Tương tự theo từng ngưỡng riêng                   |
| `cc` / `cr` spam tạo kênh/role  | Phát hiện tạo hàng loạt → chặn                              |
| `mb` / `mk` mass ban/kick       | Đếm `MemberBanAdd` / `MemberKick` → chặn                    |
| `trol` spam webhook @everyone   | Phát hiện spam tạo webhook → chặn                           |
| Raid tham gia hàng loạt         | Bật lockdown (nâng verification) + xử lý tài khoản mới      |

## Slash command

Chỉ **chủ server** hoặc **admin tổng** (`superAdmins` trong config) mới dùng được.

- `/on` — BẬT bảo vệ cho server hiện tại
- `/off` — TẮT bảo vệ

Trạng thái bật/tắt được lưu theo từng server vào `data/state.json`, không mất khi restart.
Mặc định BẬT (`defaultEnabled`) ngay khi bot vào server mới.

## Cài đặt

1. Tạo bot tại [Discord Developer Portal](https://discord.com/developers/applications),
   bật **Server Members Intent**.
2. Mời bot với quyền: **View Audit Log, Manage Roles, Ban Members, Kick Members,
   Manage Server, Manage Channels** (hoặc Administrator cho gọn).
3. **Kéo role của bot lên TRÊN CÙNG** (bot không xử lý được kẻ có role cao hơn nó).
4. Sửa `config/config.json`:
   - `token` — token bot
   - `superAdmins` — ID những người được phép `/on` `/off` (chủ server luôn được phép)
   - `whitelist` — ID được **miễn** trừng phạt (bạn + mod dọn dẹp hợp lệ + bot tin cậy)
   - `logChannelId` — ID kênh nhận cảnh báo (tùy chọn)
   - `punishment` — `removeRoles` (khuyên dùng) | `kick` | `ban`
5. Cài & chạy:
   ```
   npm install
   npm start
   ```

## Chỉnh độ nhạy

Sửa `thresholds`. Ví dụ `channelDelete: { limit: 3, windowMs: 10000 }` = xóa **3 kênh
trong 10 giây** thì kích hoạt. Ngưỡng thấp = nhạy hơn nhưng dễ báo nhầm khi bạn tự dọn
server; ngưỡng cao = ít nhầm nhưng phản ứng chậm hơn.

## Cách test bằng nuker gốc (trên server clone của bạn)

1. Tạo server test, mời **cả** bot anti-raid (role trên cùng) **và** một tài khoản/bot
   chạy nuker gốc (role thấp hơn anti-raid).
2. **KHÔNG** để tài khoản chạy nuker nằm trong `whitelist` / `superAdmins`.
3. Chạy `/on`, rồi thử `!dc`, `!cc 50`, `!mk`... từ nuker.
4. Kỳ vọng: sau khi vượt ngưỡng, tài khoản nuker bị tước role / kick / ban và có log.

## Lưu ý

- Bot **không** trừng phạt được **chủ server** — chỉ cảnh báo. Đừng để tài khoản chủ
  server bị chiếm.
- Luôn whitelist ID của chính bạn để không bị khóa khi dọn dẹp hợp lệ.
- Đây là công cụ **phòng thủ**; nuker gốc chỉ nên dùng để test trên server bạn sở hữu.
