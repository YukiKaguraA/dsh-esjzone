# dsh-esjzone

ESJ Zone (esjzone.cc) 数据抓取插件，用于 DeepSeek Harness。

通过 Puppeteer 自动登录 ESJ Zone，持久化 Cookie，提供收藏、阅读记录、评论抓取工具。

## 安装

```powershell
git clone <仓库地址>
cd dsh-esjzone
pnpm install
```

然后在 DSH 中安装插件：

```
plugin_manager install_bundle target=link:D:/路径/dsh-esjzone
```

或者去 DSH 设置 → 插件管理 → 从本地安装，选择 `link:` 路径。

## 使用

1. 去 DSH 设置 → ESJ Zone，输入 ESJ 账号密码，点击登录
2. 登录成功后，即可通过 Agent 调用以下工具：
   - **esj_fetch_favorites** — 收藏列表（支持分页）
   - **esj_fetch_records** — 阅读记录
   - **esj_fetch_comments** — 小说评论区（需 novelId）
   - **esj_login** — 手动触发登录

## 前提

- Node.js ≥ 22.13
- Chrome 浏览器
- 如果 Chrome 路径不是 `C:\Program Files\Google\Chrome\Application\chrome.exe`，请在插件配置中修改 `chromePath`

## 开发

- `pnpm install` 安装依赖
- `pnpm link` 在 DSH 中以 link 模式加载

## License

MIT