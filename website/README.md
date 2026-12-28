# MikuFlux 官网

[GitHub Pages](https://miku-qaq.github.io/MikuFlux/) · [ChatGPT Sites](https://mikuflux.mirena125194847.chatgpt.site/) · [桌面版发布记录](https://github.com/miku-qaq/MikuFlux/releases)

官网和桌面端在同一仓库维护。网站源码在 `website/public/`，独立于桌面应用的 `public/`。两者共用 MikuFlux 标志。官网的「在线体验」按需加载应用前端，使用浏览器自带的模拟模式，没有桌面端的 SSH 桥接。两套主题的截图来自离线模拟场景和内置训练样例。

首屏的 GPU 分解图由 [processor.mjs](processor.mjs) 在构建时生成内联 SVG。六组显存和 16×16 计算阵列沿用桌面端的显示方式，图中明暗只作示意。日夜配色、分层动效和沿芯片边缘移动的流光由 `website/public/style.css` 控制。滚出首屏时暂停流光，开启「减少动态效果」时显示静态分解图。

官网首次访问使用日间模式，右上角的太阳和月亮按钮可切换日间与夜间。选择保存在当前站点的浏览器本地存储中。官网构建只在 `website/dist/demo/` 中替换演示页的外观初始化脚本，使其打开时跟随官网主题。桌面应用仍保留自己的外观偏好。

菜单栏预览使用原生状态面板的中英文截图，四台主机均为模拟数据。小屏可左右滑动切换截图，点按放大后可拖动查看细节。在线演示放大后默认移动视野，选「操作界面」即可控制模型和时间线。

安装说明里的「选择文件」只在本机读取用户选中的安装包，先核对字节数，再用浏览器的 Web Crypto API 计算 SHA-256。文件不会上传。页面上的校验值和下载文件由同一站点提供，核对结果不能替代开发者签名或 Apple 公证。

## 本地预览

在仓库根目录用 Node.js 24 运行以下命令。首次安装依赖用 `npm ci`。

```sh
npm run website
python3 -m http.server 8080 --bind 127.0.0.1 --directory website/dist
```

打开 [本地预览](http://127.0.0.1:8080/)。只改官网静态文件时，可以直接运行 `node website/build.mjs` 并刷新浏览器。更改了软件前端时，重新运行 `npm run website`。

本机装有 Chrome 时，可在预览服务运行期间从仓库根目录执行 `node website/check.mjs`。脚本用两个独立的浏览器环境检查中英文、默认日间与主题记忆、触屏看图、菜单栏预览、在线演示和安装包校验。检查期间会在内存中修改安装包副本的一个字节，确认页面能识别同样大小的错误文件。

## 更新桌面版下载

1. 核对应用版本、支持架构、签名和公证状态。将相应的软件提交标记为 `v<版本号>`，在该 GitHub Release 上传 `MikuFlux.dmg` 和 `MikuFlux.dmg.sha256`。
2. 更新 [release.json](release.json) 的版本、SHA-256 和字节数。按本次构建的实际情况更新安装说明。更新下载前先确认新附件可公开访问，避免预览中的软件版本超前于已发布版本。
3. 执行 `npm run website`。构建优先读取 `build/releases/<版本号>/MikuFlux.dmg`，本机没有该文件时读取指定版本的公开 Release。字节数或 SHA-256 不匹配时构建会失败。通过后在 `website/dist/` 生成官网、演示和同域下载文件。
4. 推送到 `main` 的 `website/` 或 [Pages 工作流](../.github/workflows/pages.yml) 变更会触发 GitHub Pages 发布。也可在 Actions 手动运行 MikuFlux website。桌面端单独提交不会自动更新官网下载版本。
5. ChatGPT Sites 使用同一份 `website/dist/`。从已有 MikuFlux 站点更新发布目录 `dist/` 并部署，保留原站点的身份和公开访问设置。GitHub Actions 不会同步更新 ChatGPT Sites。
6. 从两个公开地址分别下载 DMG，核对 SHA-256 后，再检查演示模式和安装说明。不要把真实主机记录、构建缓存或签名材料放进静态目录。

两个站点直接提供已核对的安装包。GitHub Releases 也保留相同附件，供用户备用下载。
