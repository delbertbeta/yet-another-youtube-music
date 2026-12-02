# Yet Another YouTube Music

轻量级、前后端一体的自托管 YouTube Music Web 代理客户端，针对**车载浏览器与移动端**体验进行深度优化。

> **免责声明**：本项目仅用于个人技术学习、研究与自托管使用，与 YouTube / Google 无任何隶属或授权关系。请遵守当地法律法规及相关服务条款，切勿用于任何商业或侵权用途。

## 核心特性

- **极低资源占用（前后端一体）**：单进程 `Node.js 24 + Hono + Vite SPA + 原生 node:sqlite`，音频流纯透传不转码，零外部数据库与 Python/yt-dlp 依赖，常驻内存约 80–130 MB。
- **全链路服务端代理**：API、音频流（完整支持 `HTTP Range 206` 进度条拖拽）、专辑封面（防 SSRF 白名单 + LRU 缓存）与歌词全部经由你的服务器转发，浏览器仅访问单一域名。
- **双端认证与多账号隔离**：
  - **管理后台（`/admin`）**：在电脑/手机上导入并加密存储 Google Cookie（支持直接粘贴 Cookie、DevTools Request Headers 或 `curl` 命令），随时验证账号状态、配置音质与歌词源、测试音频流与 AI 注音。
  - **播放前台（`/`）**：支持大按键数字 PIN 或密码登录，Cookie 默认保持 90 天免重登；支持单设备自定义 Google Cookie 覆盖。
- **多源滚动歌词与 AI 日语注音**：内置 **网易云音乐（支持双语翻译合并）→ 酷狗 → LRCLIB → YM 原生** 优先级聚合，支持点击歌词跳转进度、全局时间轴微调与可选 OpenAI Responses API 日语振假名注音，并持久化缓存至 SQLite。
- **车载与移动端体验优化**：日间/夜间双主题、大触控热区、横屏分栏全屏播放、移动端适配、多设备状态同步与远程遥控、`Media Session API` 方向盘切歌支持、弱网断流自动重连、下一首流预热与无尽电台续播。

---

## 快速部署（海外 VPS 推荐）

### 方式一：Docker Compose（推荐）

```bash
git clone https://github.com/delbertbeta/yet-another-youtube-music.git
cd yet-another-youtube-music
mkdir -p data && chown -R 1000:1000 data
docker compose up -d --build
```

数据（SQLite 数据库与自动生成的加密密钥）将持久化在 `./data` 目录。容器默认以 `node`（UID `1000`）用户运行，如宿主机 `./data` 目录属主为 `root`，请执行 `chown -R 1000:1000 ./data`。

### 方式二：Node.js 直接运行（需 Node >= 22.13 / 24+）

```bash
pnpm install
pnpm run build
PORT=3000 DATA_DIR=./data pnpm start
```

> **强烈建议配合 HTTPS 反向代理（如 Caddy / Nginx）**  
> 车机浏览器的 `Media Session API`（方向盘切歌）与安全 `Secure` Cookie 在 HTTPS 下表现最稳定；同时请由反向代理覆写 `X-Real-IP` 以确保登录防爆破限流生效。示例 Caddyfile：
>
> ```caddy
> music.yourdomain.com {
>     reverse_proxy 127.0.0.1:3000 {
>         flush_interval -1
>         header_up X-Real-IP {remote_host}
>     }
> }
> ```
>
> 如使用 Nginx，请对 `/api/stream/` 关闭缓冲：`proxy_buffering off;`，并设置 `proxy_set_header X-Real-IP $remote_addr;`。

---

## 首次使用流程

1. 在**电脑或手机浏览器**打开 `https://你的域名/admin`。
2. 首次启动会进入初始化引导页，设置：
   - **管理员密码**（≥ 6 位，用于登录 `/admin`）
   - **访问 PIN / 密码**（≥ 4 位，用于在车机或手机登录 `/`）
3. 登录 `/admin` 后，在「Google 账号管理」中导入 YouTube Music Cookie：
   - 在电脑浏览器打开 `https://music.youtube.com` 并确保已登录你的 Google 账号；
   - 按 `F12` 打开开发者工具 → 切换到 **Network（网络）** → 刷新页面；
   - 找到任意 `music.youtube.com/youtubei/v1/browse` 请求 → 右键 **Copy as cURL**（或复制其中的 `Cookie` 请求头）；
   - 粘贴到 `/admin` 文本框并点击「保存并验证」，即可看到你的 Google 账号信息。
4. 在**车机或手机浏览器**打开 `https://你的域名/`，输入访问 PIN 码即可开始听歌。

---

## 环境变量说明

| 变量 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `PORT` | `3000` | 服务监听端口 |
| `HOST` | `0.0.0.0` | 监听地址 |
| `DATA_DIR` | `./data` | SQLite 与密钥持久化目录 |
| `ADMIN_PASSWORD` | *(空)* | 可选，预设后台密码（未设置时通过 `/admin` 页面首次初始化） |
| `CAR_PASSWORD` | *(空)* | 可选，预设访问密码 |
| `APP_SECRET` | *(自动生成)* | 会话签名与 Cookie 加密密钥（未设置时自动生成于 `DATA_DIR/.secret`） |
| `HTTP_PROXY` | *(空)* | 可选，出站代理（海外 VPS 直连留空即可） |

---

## 本地开发

```bash
pnpm install
pnpm run dev
# 后端运行在 http://127.0.0.1:3000
# 前端 Vite 开发服务器运行在 http://127.0.0.1:5173（自动代理 /api）
```

---

## License

本项目基于 [MIT License](./LICENSE) 开源，仅供学习与个人自托管使用。
