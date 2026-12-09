# dsh-esjzone

ESJ Zone (esjzone.cc) 数据抓取插件，用于 DeepSeek Harness。

通过 Chrome 登录 ESJ Zone，保存会话供 Agent 读取个人收藏、观看记录、我的回复和小说评论。

## 安装

### 手动安装

```powershell
git clone https://github.com/YukiKaguraA/dsh-esjzone.git
cd dsh-esjzone
pnpm install
```

然后在 DSH 中调用插件管理工具安装。

```
plugin_manager action=install_bundle target=link:D:/路径/dsh-esjzone
```

或者去 DSH 设置 → 插件管理 → 从本地安装，选择 `link:` 路径。

### 交给 DSH Agent 安装

在启用了 `plugin_manager` 工具的 DSH 会话中，发送下面这段话。可把示例路径换成你希望长期存放插件的本地目录。

> 请帮我安装 dsh-esjzone。把 `https://github.com/YukiKaguraA/dsh-esjzone.git` 克隆到 `D:/Plugins/dsh-esjzone`。如果这个目录已有该仓库的克隆，直接使用它。在仓库目录运行 `pnpm install`，然后调用 `plugin_manager`，使用 `action=install_bundle`、`target=link:D:/Plugins/dsh-esjzone` 和 `enabled=true`。安装后检查插件是否已启用。如果 DSH 提示需要重启，告诉我。

安装后，在 DSH 设置的 ESJ Zone 面板登录自己的账号。

## 使用

1. 去 DSH 设置 → ESJ Zone，输入 ESJ 账号密码，点击登录
2. 登录成功后，即可通过 Agent 调用以下工具：
   - **esj_fetch_favorites** — 收藏列表（支持分页）
   - **esj_fetch_records** — 个人中心的「觀看記錄」
   - **esj_fetch_my_replies** — 当前账号的「我的回覆」，包含所属作品或帖子、回复内容、时间和原链接。可传 `page`，默认第 1 页。
   - **esj_fetch_comments** — 指定小说详情页的评论，包含评论者、楼层、时间、正文、引用和原链接。传 `novelId`（如 `12345` 或 `12345.html`）及可选的 `page`。
   - **esj_login** — 手动触发登录

「我的回复」和小说评论按站点的实际分页分组读取，页码从 1 开始。返回的 `count` 是本页条数，`totalPages` 是站点页数。登录失效、站点验证、页面结构异常和超出页码范围都会返回具体原因。

收藏同样按站点页码读取。「我的回复」遇到个别无法解析的条目时仍会返回本页可读的回复，并通过 `skippedCount` 提示跳过条数。ESJ 登录成功并写入配置后，设置面板下次打开会回填已保存的邮箱。

## 浏览器模式

抓取默认使用「屏外 headful」Chrome：窗口会真实渲染，但被移到屏幕外，用于通过 ESJ 的站点验证。Chrome profile 持久化在 `~/.dsh/plugins-data/esjzone/chrome-profile`，用于复用站点验证状态和登录 Cookie。

可在插件配置中调整：

- `browserMode: headless` — 改回无头模式；速度更快，但 ESJ 可能返回验证页。
- `profileDir` — 自定义 Chrome profile 目录；同一个目录不能同时被两个 Chrome 实例使用，插件内部已串行抓取。
- `chromePath` — Chrome 可执行文件路径。
- `loginTimeoutMs` — 登录时等待登录表单或站点验证的上限，默认 120000 毫秒。

登录时会打开一个可见的 Chrome 窗口。窗口会等待站点验证完成后再找表单；超时和找不到表单会返回不同的提示。登录会先清除旧的 `ews_key` / `ews_token` 会话（保留站点验证 Cookie），只有拿到新会话并在个人资料页确认已登录后才写入配置，失败时不会把旧会话保存成新账号。

## 前提

- Node.js ≥ 22.13
- Chrome 浏览器
- 如果 Chrome 路径不是 `C:\Program Files\Google\Chrome\Application\chrome.exe`，请在插件配置中修改 `chromePath`

## 开发

- `pnpm install` 安装依赖
- `pnpm test` 运行离线回归测试

## License

MIT
