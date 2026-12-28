# macOS 本地签名与正式分发

日常开发使用 `npm run app`、`npm run dmg` 或 `npm run qa`。这些命令只做本地临时签名，即使设置了下方环境变量，也不会提交公证。只有 `npm run release` 或等价的 `bash scripts/build.sh --release` 才会进入正式流程。正式流程会把应用 ZIP 和 DMG 分别上传给 Apple 公证服务。它不会向 GitHub 上传安装包，也不会发布新版本。

## 本地使用

`npm run dmg` 用 `codesign --sign -` 对应用和磁盘镜像分别做 ad hoc 签名。应用启用 Hardened Runtime。脚本不使用证书、私钥或时间戳服务。产物为 `build/MikuFlux.app`、`build/MikuFlux.dmg` 和 `build/MikuFlux.dmg.sha256`。

[本地校验脚本](../scripts/verify-local.sh)在替换已有产物前检查版本、签名类型、标识符、运行时选项、SHA-256 与镜像完整性。它还会以只读方式挂载镜像，复查其中应用的签名、逐文件对比两个应用并检查 Applications 链接，完成后卸载。重新核验可执行 `npm run verify:local`。若单独运行过 `npm run app`，应用可能已与上次打包的内容不同，需要重新生成配套的 DMG。

本地签名可用于检查内容是否发生变化，无法证明发布者身份。这些产物没有 Developer ID 签名或 Apple 公证票据。仅将校验和与镜像一起转发也不能验证来源。

## 正式分发的构建机准备

- 在 Mac 上准备项目依赖、Swift 工具链、`notarytool` 和 `stapler`。首次从仓库构建可运行 `npm ci`。发布前建议先通过 `npm run verify` 和 `npm run qa`。
- 在钥匙串中准备有效的 Developer ID Application 证书及其私钥。用 `security find-identity -v -p codesigning` 检查签名身份，取双引号内的完整名称。同名有效身份多于一个时脚本会停止。
- 使用同一团队的现有 `notarytool` 钥匙串配置。新配置可通过 `xcrun notarytool store-credentials` 的交互流程创建。密码、私钥和 API 密钥都不应写入仓库或命令行历史。

将示例中的名称换成本机真实配置，确认希望向 Apple 提交这两个产物后运行。

```bash
export MIKUFLUX_SIGN_IDENTITY='Developer ID Application: Example Organization (TEAMID1234)'
export MIKUFLUX_NOTARY_PROFILE='MikuFlux-Notary'
npm run release
```

## 检查与产物

1. [构建脚本](../scripts/build.sh) 先调用[分发脚本](../scripts/release.sh)检查参数、工具、版本、证书和私钥。它通过 `notarytool history` 联网核验公证凭据，丢弃返回的历史列表。核验失败时会在构建和提交前停止。
2. 正式构建使用独立临时目录。应用启用 Hardened Runtime 和安全时间戳，通过签名检查后封装为 ZIP 并提交公证。脚本检查服务返回的状态，只有 `Accepted` 才会把票据附加到应用并执行 `stapler validate`、`codesign` 和 Gatekeeper 检查。
3. 通过检查的应用被复制到磁盘镜像。DMG 单独签名、提交公证、附加和验证票据，并通过镜像、签名和 Gatekeeper 检查。
4. 两个文件都通过后，终端会给出 `build/MikuFlux-版本-架构-随机后缀/` 路径。目录内为 `MikuFlux.app` 和 `MikuFlux.dmg`，架构取自当前构建进程。已有的 `build/MikuFlux.app`、`build/MikuFlux.dmg`、QA 应用及 `dist/` 保持原样。

两次提交各自最多等待一小时。若连接中断或超时，Apple 可能仍在处理已提交的文件。重试前先检查状态。下方第二条命令中的提交编号取自构建输出或第一条命令。

```bash
xcrun notarytool history --keychain-profile "$MIKUFLUX_NOTARY_PROFILE"
xcrun notarytool log '<提交编号>' --keychain-profile "$MIKUFLUX_NOTARY_PROFILE"
```

仓库中的脚本支持此流程。具体构建的签名和公证状态以本次执行结果和文件上的票据为准。
