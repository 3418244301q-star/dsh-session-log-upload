# dsh-session-log-upload

让非官方模型渠道的 DSH 会话日志，也能上传到 DeepSeek。

DSH 内置的会话日志上传功能只会随官方模型的请求发送日志。当会话走 ollama-local、pi-ai、OpenAI 兼容等渠道时，本插件会补发一份，并与内置上传器共用上传进度，避免同一条日志被两个插件各传一次。

> **免责声明（非官方插件）**
>
> - **与官方无关**：本项目是第三方项目，与 DSH / DeepSeek 官方没有隶属、合作或背书关系。
> - **会上传什么**：启用后，本插件使用你在 DSH 中配置的 DeepSeek API 凭据，将会话的规范日志发送到 `api.deepseek.com`。内容包括你的提问、模型回复、工具调用与返回、时间戳和会话标识。请求本身是一次最小的 chat 请求，日志放在顶层字段 `dsh_session_log` 里。官方渠道的会话由内置插件处理，但两者共用进度记录。
> - **不做脱敏**：本插件不提供脱敏、合规审查、数据授权管理或内容过滤。上传前是否脱敏、是否已获授权、是否允许转发，都由你自行负责。
> - **自动上传有账户风险**：插件默认关闭，只有你在设置页启用后才会联网。启用后它会按所选模式自动构造请求。技术效果等同于你用官方 API 自动发了一次消息，但可能被服务方视为自动化请求，带来限流、账户受限或服务条款方面的风险。
> - **不保证持续可用**：本插件依赖 DSH 目前未公开的内部行为，服务端或核心更新后可能随时失效。
> - **使用即表示你已确认**：已阅读并同意 DSH、模型提供商及中转服务的适用条款，已取得上传所需授权，并自行承担合规、数据与账户风险。作者不对直接或间接损失负责。本项目采用 MIT 许可证，按「原样」提供，不附带任何明示或暗示的担保。

## 安装与启用

本插件要求 DSH 为 0.4 线且版本不低于 `0.4.0-rc.1`（`engines.dsh`: `>=0.4.0-rc.1 <0.5.0-0`），本次在 `0.4.0-rc.1` 上验证；低于 rc.1 的 0.4.0 预发布（alpha / beta / rc.0 等）、`0.3.x` 与 `0.5.0` 起的版本不会加载。运行在 DSH 要求的 Node 上（`^24.22.3` 或 `>=26.13.1`）。依赖细节见「[兼容性](#兼容性)」。

npm 包名和 GitHub 仓库名都是 `dsh-session-log-upload`。

```bash
# 从 npm 安装到名为 web 的 profile（把 web 换成你的目标 profile）
dsh plugin --profile web add dsh-session-log-upload

# 或直接从 GitHub 安装
dsh plugin --profile web add git+https://github.com/3418244301q-star/dsh-session-log-upload.git

# 离线安装：先下载 Release 附件里的 .tgz，再安装到同一 profile
dsh plugin --profile web add ./dsh-session-log-upload-X.Y.Z.tgz
```

`--profile` 必填，`dsh plugin` 会把参数转发给 pnpm。桌面 profile 由桌面端的插件管理入口管理，不要用这里的 `web` 示例代替。

安装后按以下步骤启用：

1. 准备 DeepSeek API Key。插件默认读取名为 `DEEPSEEK_API_KEY` 的凭据（`apiKeyRef`），取不到时再读同名环境变量。
2. 打开「设置 → 通用设置 → 数据管理」，找到「跨渠道会话日志上传」这一行。它位于内置的日志上传行下方。
3. 选择上传模式，打开右侧开关。
4. 每次从关闭切到开启时，行内会先展开风险确认面板。勾选「我已了解风险，并愿意继续」并点击「启用上传」后才会生效；关闭不需要确认。插件会先尝试检查有没有配置非空凭据：只有成功读到没有时才取消启用并提示补配（配置后可点「重新检测」）；状态检查失败或超时则仍会继续启用。

`enabled` 与 `mode` 修改后立即生效，不需要重启。每次保存都会检查宿主是否真的写入成功，失败时会在行内提示。

插件加载满 5 秒时，**只有那一刻已经启用**才会扫描一次仍存活的会话，用来补上因崩溃或强杀而漏掉的收尾。默认关闭，之后才启用不会因为启用本身补跑这次扫描。扫描只处理仍存活且有待传内容的会话：`deferred` 模式会把它们排到最多约 5 秒后上传（若 `idleDelayMs` 更短则按该值），`realtime` 立即排队；`manual` 只在宿主诊断日志里记一条待传提示，不写会话日志，也不会自动发送。

## 上传模式

| 模式 | 配置值 | 行为 |
|---|---|---|
| 仅手动 | `manual` | 只有点击「立即上传」才上传；任何事件都不会自动触发请求。 |
| 收尾与空闲（默认） | `deferred` | 每轮结束时开始等待，空闲达到 `idleDelayMs` 后上传。等待期间有新事件会重新计时。 |
| 每轮实时 | `realtime` | 每轮结束后立即排队上传。 |

### 立即上传

- 按钮只在「仅手动」模式且插件已开启时可用；其它模式下为灰色，并提示切换到该模式。
- 点击后插件会检查：是否已开启、模式是否正确、是否已有手动任务在跑、是否处于 30 秒冷却期、是否存在待传内容、是否检测到已配置凭据。
- 手动上传与自动上传共用同一条全局串行队列，同一时间只发一个请求。
- 客户端不会在固定时间后放弃等待，而是一直等宿主返回结果。连接中途断开时，界面会提示服务端可能仍在后台继续。
- 结果在行内显示约 6 秒：包含上传的会话数、数据量，以及是否还有剩余。若只完成一部分，会同时列出失败、分段内事件放不下（阻塞）、配额不足、损坏水位、跳过、缺少 key 和待传条数。
- 关闭插件或自动模式切到手动后，不再发起新请求、续段或重试。已经发出的 HTTP 请求不会被配置切换中止；若它随后返回 2xx，仍会记录本段进度，之后停止。插件卸载时会中止在途请求，且不写进度。

## 配置项

`cordis.patch.yml` 列出了全部默认值。日常使用通常只需在设置页调整模式和开关，其余配置按需修改。

| 配置 | 默认值 | 说明 |
|---|---|---|
| `enabled` | `false` | 总开关。关闭时不发送任何上传请求，也不会把待传内容写进日志。 |
| `mode` | `deferred` | 上传模式：`manual` / `deferred` / `realtime`。 |
| `apiKeyRef` | `DEEPSEEK_API_KEY` | 凭据名。先从 DSH 的凭据存储读取，找不到再读同名环境变量。 |
| `model` | `deepseek-flash` | 承载最小请求的模型名。 |
| `maxBytes` | `8388608`（8 MiB） | 单个 `dsh_session_log` 分段序列化后的字节上限（含会话头、`environment` 和事件包装），与内置插件一致。放不下的事件不会上传，之前能装下的前缀仍可上传。 |
| `idleDelayMs` | `600000`（10 分钟） | 「收尾与空闲」模式等待会话空闲多久后上传。 |
| `includeSeeded` | `false` | 是否处理 seeded 子会话。开启后也只上传继承段之后新增的内容。 |
| `budget.maxRequestsPerHour` | `60` | 全局限流：滑动一小时窗口内最多发多少个请求，超限会排队而不是丢弃。 |
| `retry.maxAttempts` | `3` | 网络错误、429、5xx 的最大尝试次数。401 / 403 及其它非 429 的 4xx 不重试。 |
| `retry.baseDelayMs` | `2000` | 指数退避的初始等待时间（毫秒）。只有 429 会读取 `Retry-After`，且最长等待 10 分钟；5xx 忽略该头。 |

## 工作方式

### 一次上传做了什么

本插件向 `https://api.deepseek.com/chat/completions` 发一个最小 chat 请求（`max_tokens: 1`），把当前分段的日志放在顶层字段 `dsh_session_log` 中。字段格式和顺序与 DSH 内置的日志上传器一致。

请求返回任意 HTTP 2xx（`response.ok`）才算上传成功，与核心内置上传器一致。只有成功后，插件才会向会话追加与内置插件相同的进度事件 `session-log-deepseek/delivery-accepted`，记录已上传到哪个事件（`throughSeq`）。其它状态不会推进进度。读取进度时按核心规则校验；损坏的记录只跳过对应会话并计入 `corrupt`，不会阻塞其它会话。

每个请求都会带上 `environment`：必带 `appVersion`、`osName`、`osVersion` 和 `appArch`；平台探测得到的 `osVersionFull`、`osBuild`、`osArch`，以及会话 `otel` 执行环境提供的 shell 与沙箱字段，在可取到时一并带上，取不到则省略相应可选字段。取不到 `appVersion` 时不发请求，并报告失败。

### 哪些内容会上传

从上次成功上传的位置往后看，第一条 `request/header` 记录的渠道决定这段日志归谁；如果区间里没有新的请求头，就沿用之前最近的渠道。渠道来自 `data.header.config.provider`。

- **非官方渠道**：本插件按分段上传窗口内的内容，直到遇到下一条官方 `request/header` 为止。
- **官方渠道**（`deepseek-official`）：交给内置插件，本插件不插手。

判断前只看当前窗口里有没有实际内容，不把 `delivery-accepted` 进度事件当成待传内容。因此：

- 如果只剩下旧的进度事件，且后面没有官方边界，返回 `up-to-date`，不会单独为它发请求。
- 如果只有官方窗口待处理、没有本插件可上传的候选，手动结果返回 `official-owned` 并提示检查内置开关。若同一轮还有本插件可上传的其它会话，它们照常上传，但当前界面只显示已上传或部分完成，不会单独提示被留下的官方窗口。
- 窗口里存在真实内容时，夹在其中的旧进度事件会随该段一起发送，以保持日志连续。

### 分段、重试与停止

- 手动模式一次点击、每个会话最多连续发送 8 段；仍有剩余时界面显示未完成项和待传条数（不会显示“再点一次”提示），可再次点击继续（受 30 秒冷却等限制）。
- 自动模式在段数用完后会自动续传，但有轮次上限，达到上限后等下一次触发。
- `maxBytes` 限制整个序列化后的 `dsh_session_log`，不是单条事件的原始大小。某个事件放不下时停止向该分段追加，该事件不会上传；它之前放得下的前缀仍会作为一段上传并写进度。首条事件就放不下时，本插件不会为该会话发请求；已有成功前缀后又遇到阻塞事件时，手动结果顶层是 `partial` 并带 `blocked` 和 `blockedSeq`。
- 网络错误、429 与 5xx 会按配置重试；401 / 403 及其它非 429 的 4xx 直接失败，不重试。成功一次后连续失败计数清零。
- 自动上传遇到可重试的失败（网络错误、429 或 5xx）后，连续第 1–3 次失败仍会继续自动重排；第 4 次连续失败后停止自动重排，等下一次 `turn/end` 重新触发，或手动模式下再次点击。其他失败不自动重排。
- 每个分段、每次重试前都会重新读取配置。关闭插件或自动模式切到手动后，不再发起新请求、续段或重试；已在途的请求不会因配置切换中止，若返回 2xx 仍记录本段进度（卸载才会中止在途请求）。

## 已知限制与排查

| 情况 | 表现 | 处理 |
|---|---|---|
| 服务端不再解析 `dsh_session_log` | 请求仍可能返回 2xx，但日志不会入库；插件无法察觉 | 无解，内置插件有同样的盲区 |
| 官方窗口需要内置插件先推进 | 从当前进度往后第一条请求属于官方渠道，但内置插件没有成功推进进度（例如开关关闭，或进度写入失败）。若这一轮只有这类会话，本插件返回 `official-owned`；该会话之后的内容也不会由本插件上传 | 打开并修复内置上传器，让它成功推进一次进度 |
| 分段内某个事件放不下（序列化包络超过 `maxBytes`） | 该事件不会上传，进度不会越过它；之前的可装前缀仍会上传。已有成功前缀时手动结果为 `partial`（带 `blocked`、`blockedSeq`），没有成功前缀时可为 `blocked` | 调大 `maxBytes`，或处理这条事件 |
| API Key 缺失、失效或无权限 | 不会上传；401 / 403 不重试 | 配置或更换 `apiKeyRef` 对应的 key |
| 会话已不活跃 | 启动扫描只覆盖仍存活的会话；不活跃会话没有 `Session` 对象，无法写进度 | 重新打开该会话，或等它恢复 |
| 超大历史会话 | 手动模式每个会话一次点击最多发送 8 段；自动模式也有续传轮次上限 | 稍后再次点击「立即上传」（受 30 秒冷却和配额限制），或等下一次触发 |
| 取不到 `appVersion` | 失败关闭：不发请求，并报告失败 | 使用标准 profile 启动，并检查核心安装路径里的 `package.json` |
| 启用 `includeSeeded` 且 seeded 会话缺少合法的 `inheritedEventCount` | 跳过并告警，不会退回到从头上传整段继承历史；默认不启用时直接跳过 seeded 会话，不检查也不告警 | 检查这个 seeded 会话的日志 |
| 宿主提供的 `@deepseek-ai/schemastery` 不满足 `^3.18.4` | 插件整个不加载，不是降级 | 使用兼容的 DSH 核心和依赖；升级核心后重跑自检 |

补充说明：

- fork 时生成的合成 `turn/end` 不会触发上传。如果它正好是最后一条事件，可能要到启动扫描（需启动时已启用）、下一次触发，或在手动模式下点击上传时才处理。
- 插件和内置插件一样，**无法证明服务端真的入库**：2xx 是唯一信号。
- 失败不推进进度，重试与崩溃恢复带来的是「至少一次」语义，极端情况下可能重复上传同一段。
- 「立即上传」一次会处理所有符合条件的候选会话，不能只选其中一个。

## 与同类插件的区别

已知的同类插件是 [`yihefeikong-rgb/dsh-session-log-universal`](https://github.com/yihefeikong-rgb/dsh-session-log-universal)。它选择直连官方 OTLP 收集端、全量重传（含子会话），并与内置插件各记一份进度。如果你需要官方会话也保留一份完整台账，并接受重复上传，可以选它。

本插件的取舍不同：

- **只补非官方渠道**，官方窗口仍交给内置插件。
- 通过一次最小 chat 请求承载服务端已经认识的 `dsh_session_log` 字段。
- 写入与内置插件完全相同的进度事件，两条上传路径看到同一份进度，避免重复。

## 兼容性

| 依赖 | 要求 | 说明 |
|---|---|---|
| DSH 核心 | 顶层 `engines.dsh`: `>=0.4.0-rc.1 <0.5.0-0` | 只支持 0.4 线且不低于 `0.4.0-rc.1`：接受 `0.4.0-rc.1`、后续 `0.4.0` 预发布（如 rc.2）、`0.4.0` 正式版及 `0.4.x`；本次只在 `0.4.0-rc.1` 上实测。低于 rc.1 的 `0.4.0` 预发布（alpha / beta / rc.0 等）、`0.3.x`、`0.5.0` 的预发布与正式版以及更高版本都不匹配 |
| Node.js | `engines.node`: `^24.22.3` 或 `>=26.13.1` | 与 DSH `0.4.0-rc.1` 的运行时要求一致，本包在 `package.json` 里声明同一范围；本次在 Node `v24.22.3` 上验证 |
| `@deepseek-ai/schemastery` | `peerDependencies: ^3.18.4`（也列在 `devDependencies`） | 配置使用 `.volatile()`，该 API 从 3.18.3 起提供。`index.js` 顶部是静态导入，依赖不满足时插件整个不加载，不会降级 |
| 设置页客户端服务 | `dsh-client-locale`、`dsh-client-ui-settings` | 宿主缺少时设置行不会出现，且不会报错 |

DSH 核心和插件市场只读取 `package.json` 顶层的 `engines.dsh`，并按 `semver.satisfies(version, range, { includePrerelease: true })` 判断。写在 `dsh.engines.dsh` 里不会被读取。这个模式下 `>=0.4.0` 不匹配 `0.4.0-rc.1`（预发布低于同版本正式版），所以下界写作 `>=0.4.0-rc.1`；上界写作 `<0.5.0-0`，把兼容承诺限制在 0.4 线。当前接受 `0.4.0-rc.1`、后续 `0.4.0` 预发布、`0.4.0` 正式版与 `0.4.x`；拒绝所有低于 rc.1 的 `0.4.0` 预发布（alpha / beta / rc.0 等）、`0.3.x`，以及 `0.5.0` 的任何预发布与正式版及更高版本（如 `1.0.0`、`2.0.0`、`99.0.0`）。上界是必要的：插件固定保存已知事件表与线格式，不能对未验证的未来核心作兼容承诺。除 `0.4.0-rc.1` 外尚未逐一实测。

`dsh.verifiedCoreVersion` 与 `dsh.verifiedCoreVersions` 只列本次实测的 `0.4.0-rc.1`，检查脚本也固定用它做逐字节对账。升级到新的 DSH 核心时，按需调整顶层 `engines.dsh`，更新这两个字段并重跑全部验证；不要把未验证版本写进已验证字段。

## 本地接口与安全

设置页使用两条本地 HTTP 路由：

- `GET /__dsh-session-log-upload/status`：返回 `ok`、`enabled`、`mode`、`hasKey`、`keyRef`。`hasKey` 只表示检测到非空凭据（凭据存储或同名环境变量），不验证是否有效、有权限或有余额；不返回 key 或任何片段。
- `POST /__dsh-session-log-upload/upload`：触发一次手动上传。只在手动模式接受任务。

设置页在启用前读取该状态：只有成功读到 2xx JSON 且 `hasKey: false` 时才取消启用并提示补配；状态请求失败、非 2xx、解析失败或 8 秒超时都会放行启用。

两条路由都声明 `auth: 'required'`，由 DSH WebServer 的认证机制保护。正常请求在进入处理函数前已完成认证，并以已认证的非空 `peer` 对象传入；只有在 handler 没有提供 `peer` 时，才调用 `connection.admit(req)` 自证身份。handler 的 `peer` 和 `admit()` 的返回值都要经过严格校验：`admit()` 只接受 `{ peer: 非空对象 }` 或 `{ rejection: 401 | 403 | 503 }`；值缺失、`null`、空对象/数组、非法 rejection、双键并存、其它形状或抛错一律失败关闭（500）。此外还检查 `x-dsh-sync: 1` 请求头和 `Origin` / `Host` 是否一致。这套检查防的是浏览器跨源请求，不能防同机进程伪造请求头。

路由在 `webServer` 与 `connection` 都就绪后注册，并随插件或服务卸载而注销。`OPTIONS` 返回无响应体的 204。

## 开发与验证

仓库没有构建步骤。`index.js` 是 Host 插件；`client.js` 直接通过 `window.__ModuleLoader__.load(...)` 注册设置页，不需要打包器。设置行只注册到 `settings.general.group.data.item`（order 91，紧跟内置上传行的 order 90）。控件全部自绘，语义色使用 `--dsw-alias-*` 主题变量；阴影和滑块等少量兜底仍使用固定 `rgba` / `#fff` 值。客户端不加载任何 Harness Client 包。

以下检查中，`DSH_CORE_DIR` 指向隔离安装的 `0.4.0-rc.1` 核心根目录（其下应有 `node_modules/@deepseek-ai/dsh`）。请使用 DSH `0.4.0-rc.1` 支持的 Node（`^24.22.3` 或 `>=26.13.1`；本次实测 `v24.22.3`）。

```bash
# 一次运行全部套件，并核对 CHANGELOG 中的验证数字
DSH_CORE_DIR=<0.4.0-rc.1-core-root> node tools/check-docs.mjs

# 单独运行
node tools/check-runtime.mjs
node tools/check-client.mjs
node tools/check-envelope.mjs
node tools/check-package.mjs
node tools/check-version.mjs
DSH_CORE_DIR=<0.4.0-rc.1-core-root> node tools/check-core-parity.mjs
DSH_CORE_DIR=<0.4.0-rc.1-core-root> node tools/check-compat.mjs
```

- `check-docs` 会跑完七个套件、检查内部文件没有被跟踪，并把实测数字与 CHANGELOG 的「验证工具一览」对照（分子、分母都要一致；表里若写死了 parity 的会话数或比对组数，也必须等于实测）；`DSH_CORE_DIR` 会传给子进程。
- `check-core-parity` 是证明线格式与核心等价的检查：它从核心取出内置上传器的实现，运行核心自己的 `prepare()`，再与本插件的 `segment()` 比对同一批会话、进度、`maxBytes` 和显式 `environment`。差异数必须为 0。它支持 `--limit N`；空语料或核心不是 `0.4.0-rc.1` 时退出码为 2。使用 `DSH_CORE_DIR` 时还会用核心真实的 `collectEnvironment` 对账插件生成的环境信息。
- `check-compat` 用真实的 semver 检查顶层 `engines.dsh` 的范围声明（字面 `>=0.4.0-rc.1 <0.5.0-0`）、23 条范围边界、已验证核心字段和客户端契约串；`verifiedCoreVersion` 与 `verifiedCoreVersions` 都必须只等于当前核心。找不到 semver 时退出码为 2，不会静默通过；当前核心不在支持范围或已验证字段不符时检查判为失败。可用 `DSH_SEMVER` 指定 semver 包目录。
- `check-envelope` 与本仓库的参考实现比对，只能防回归，不能证明与核心一致。它也支持 `--limit N`，零个会话时退出码为 2。
- `check-package` 检查 `npm pack --dry-run` 的内容，确保该带的文件都带上、内部文件没有混进去。
- `check-version` 检查 `package.json`、CHANGELOG 抬头与总表、当前提交上的 git 标签是否一致。
- `tools/reference/` 只用于测试比对，不参与运行；`tools/asar.mjs` 负责按偏移读取 `app.asar`。

各套检查的当前通过数量见 [CHANGELOG.md](./CHANGELOG.md) 的「验证工具一览」。

## 版本与发布

版本号遵循 SemVer，带 `v` 前缀的 annotated tag 是发布标记。推送形如 `vX.Y.Z` 的标签后，`.github/workflows/publish.yml` 会：

1. 校验 `package.json`、CHANGELOG 与标签版本一致，并检查 npm 包内容；
2. 通过 npm Trusted Publishing 发布包，附带 provenance；
3. 从 CHANGELOG 的当前版本段落生成 GitHub Release，并附上 `.tgz` 包和 `SHA256SUMS` 文件。

发布前需要同步 `package.json` 与 CHANGELOG（抬头、版本总表、当前版本段落），并在对应核心和受支持的 Node 上跑通 `check-docs`。发布工作流使用 Node `24.22.3`。若 HEAD 仍带上一版已发布的标签，提交前 `check-version` 会是 4/5；创建新提交后未打标签即通过，打上本版标签后继续通过。标签说明应写明验证过的核心版本。历史版本中早期未打标签的提交不补标签。

## License

MIT，见 [LICENSE](./LICENSE)。
