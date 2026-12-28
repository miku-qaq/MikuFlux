# MikuFlux 官网

[GitHub Pages](https://miku-qaq.github.io/MikuFlux/) · [ChatGPT Sites](https://mikuflux.mirena125194847.chatgpt.site/) · [桌面版发布记录](https://github.com/miku-qaq/MikuFlux/releases)

官网和桌面端在同一仓库维护。网站源码在 `website/public/`，独立于桌面应用的 `public/`。两者共用 MikuFlux 标志。官网的「在线体验」按需加载应用前端，使用浏览器自带的模拟模式，没有桌面端的 SSH 桥接。两套主题的截图来自离线模拟场景和内置训练样例，首屏芯片为概念插图。

官网首次访问使用日间模式，右上角的太阳和月亮按钮可切换日间与夜间。选择保存在当前站点的浏览器本地存储中。官网构建只在 `website/dist/demo/` 中替换演示页的外观初始化脚本，使其打开时跟随官网主题。桌面应用仍保留自己的外观偏好。

## 本地预览

在仓库根目录用 Node.js 24 运行以下命令。首次安装依赖用 `npm ci`。

```sh
npm run website
python3 -m http.server 8080 --bind 127.0.0.1 --directory website/dist
```

打开 [本地预览](http://127.0.0.1:8080/)。只改官网静态文件时，可以直接运行 `node website/build.mjs` 并刷新浏览器。更改了软件前端时，重新运行 `npm run website`。

## 更新桌面版下载

1. 核对应用版本、支持架构、签名和公证状态。将相应的软件提交标记为 `v<版本号>`，在该 GitHub Release 上传 `MikuFlux.dmg` 和 `MikuFlux.dmg.sha256`。
2. 更新 [release.json](release.json) 的版本、SHA-256 和字节数。按本次构建的实际情况更新安装说明。更新下载前先确认新附件可公开访问，避免预览中的软件版本超前于已发布版本。
3. 执行 `npm run website`。构建优先读取 `build/releases/<版本号>/MikuFlux.dmg`，本机没有该文件时读取指定版本的公开 Release。字节数或 SHA-256 不匹配时构建会失败。通过后在 `website/dist/` 生成官网、演示和同域下载文件。
4. 推送到 `main` 的 `website/` 或 [Pages 工作流](../.github/workflows/pages.yml) 变更会触发 GitHub Pages 发布。也可在 Actions 手动运行 MikuFlux website。桌面端单独提交不会自动更新官网下载版本。
5. ChatGPT Sites 使用同一份 `website/dist/`。从已有 MikuFlux 站点更新发布目录 `dist/` 并部署，保留原站点的身份和公开访问设置。GitHub Actions 不会同步更新 ChatGPT Sites。
6. 从两个公开地址分别下载 DMG，核对 SHA-256 后，再检查演示模式和安装说明。不要把真实主机记录、构建缓存或签名材料放进静态目录。

两个站点直接提供已核对的安装包。GitHub Releases 也保留相同附件，供用户备用下载。
