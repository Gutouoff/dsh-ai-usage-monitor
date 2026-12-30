# AI 用量监控（`@local/ai-usage-monitor`）

[![test](https://github.com/Gutouoff/dsh-ai-usage-monitor/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/Gutouoff/dsh-ai-usage-monitor/actions/workflows/test.yml)

DeepSeek Harness 本地插件：在输入框下方的统计行里查看当前供应商的真实余额、密钥用量或套餐额度。

- **套餐额度**：OpenCode Go（5 小时 / 每周 / 每月）、Xiaomi Token Plan CN（周期 Credits）、MiniMax / MiniMax CN（M Plan 的 5 小时 / 每周窗口）、Z.AI / Z.AI Coding CN（GLM Coding Plan 的 5 小时 / 每周积分窗口）。
- **余额 / 密钥用量**：DeepSeek（人民币 / 美元余额与充值、赠送明细）、Moonshot AI / CN（可用、代金券、现金余额）、Xiaomi MiMo 按量（现金、赠金、冻结、授信）、Hugging Face Credits、OpenRouter 密钥限额与已用。
- **Vercel AI Gateway**：优先显示 Token Pass 的 **5 小时已用 / 月度已用百分比**（取 API 返回的 `granted`、`remaining`、`window.limit`、`window.used` 计算，不是从余额猜的），卡片里同时列出重置时间、网关余额、累计已用与 Pass 余额；没有 Token Pass 时回退到美元余额。
- **界面**：统计项采用与原生 ContextMeter 一致的细圆环；悬停只弹原生风格的小气泡，点击才展开一张 **272px 宽的紧凑卡片**。百分比套餐每项只占两行（标签 + 重置时间 + 加粗百分比 / 4px 进度条）；纯金额供应商只显示一条圆角钱包摘要带，不伪造进度条或百分比。被动轮询/悬停不会让统计项闪一下变暗，只有手动刷新才显示忙碌态。同一供应商刷新失败时保留上次成功读数并在卡片里明确标注。
- 原来的 `localStorage` 偏好和设置项原样沿用，新版本保存在 `ai-usage-monitor.prefs`；从旧键 `opencode-go-quota.prefs` 首次读取时会自动沿用原有选择，下次修改设置时写入新键。OpenCode Go 与 Vercel AI 继续分别保存行内指标（`inlineByKind`）；新增供应商首期使用默认主指标（主余额或首个窗口），不增加额外选择行。

插件的包名、组件 id、API 路由和样式标记统一使用中性的 `ai-usage-monitor` / `@local/ai-usage-monitor`，不再把某个厂商名当作插件名；界面名称仍为 **AI 用量 / AI 用量监控**。

## 当前状态

- 版本：`1.6.1`（中性插件命名 + 可切换的绝对时间 / 实时倒计时重置显示；设置项通过 DSH 0.4 的 `plugins.bundle.settings` 注册到插件页「设置」页签）
- 仓库：<https://github.com/Gutouoff/dsh-ai-usage-monitor>
- 运行环境：DeepSeek Harness `0.4.1-alpha.1`（`engines.dsh: ^0.4.1-alpha.1`），安装的 pi-ai 为 `1.11.0`
- 已在 `desktop` profile 中安装并启用，profile 的依赖通过 `link:` 指向本目录。
- 运行测试：`npm test`（**105 项，全部通过**）。
- 开发验证用的 profile 只配置了 OpenCode Go 与 Vercel AI Gateway；新增适配器按官方文档与响应样例做协议/边界测试，**没有用不存在的凭据伪造“实测通过”**，也未对新增供应商做登录态端到端调用。

## 使用

1. 打开任意会话；输入框下方统计行右侧出现当前供应商的主指标。例如 `OpenCode Go 4%`、`Vercel AI 27%`、`MiniMax 8%`（带 14px 进度环），或 `DeepSeek ¥110.00`、`OpenRouter $7.50`（纯金额不画环）。
2. 鼠标悬停或键盘聚焦：只显示一条原生风格摘要气泡。百分比套餐形如 `5 小时 1% · 每周 71% · 每月 77%`；钱包只显示主余额（DeepSeek 多币种时每个币种的主余额各一项，如 `CNY 总余额 ¥110.00 · USD 总余额 $5.50`）。查询失败（缺凭据、权限不足、HTTP 错误等）时显示具体原因，并通过 `aria-describedby` 关联到触发按钮。
3. 单击：打开/收起紧凑详情卡片（宽 272px，内边距 12/14/9px，头部图标 24px）。
   - 百分比套餐：顶部是供应商名与 `额度窗口` / `Token Plan` / `M Plan` / `Coding Plan` 徽章；每个窗口只占两行：首行是标签 + 重置时间 + 右对齐的加粗百分比，次行是 4px 细进度条。**重置时间可在设置页切换**：默认是具体时刻（当天显示到秒，如 `重置于 23:38:49`；跨日带日期、跨年带年份），或实时倒计时（如 `还有 11:45:14 重置`，每秒更新一次）。**所有时间窗口（5 小时 / 每周 / 每月 / 周期 Token Plan 等）只显示已用百分比，不在窗口行里显示金额**；金额只出现在独立的钱包余额区。警示/耗尽状态只改变进度填充色，不把数字染成低对比度颜色。
   - 钱包：顶部是 `账户余额` / `密钥用量` / `Credits 余额` 徽章；下方一条圆角摘要带按 2–3 栏自动排布真实条目（如总余额、充值余额、赠送余额；可用余额、代金券余额、现金余额；密钥剩余、限额、累计已用）。条目多于三栏时自动换行。
   - 页脚是更新时间 + 紧凑刷新按钮。小号重置/更新时间使用 secondary 文字 token。按 Esc 或点击外部收起。若想更少信息，可直接用悬停摘要。
4. 卡片页脚的 **刷新** 按钮（键盘、触屏可用），或右键统计项：跳过宿主 30 秒缓存，立即重新查询上游。刷新中按钮禁用、图标旋转并显示“刷新中…”，旧数据保持可读；普通悬停/定时轮询不会让控件变暗闪烁。**到达任意窗口的 `resetsAt` 时（精确到秒），插件会自动绕过宿主缓存发起一次安静的后台刷新**：5 小时后窗口重置后几秒内就会从旧百分比切换到新窗口（新窗口等待首次请求时显示 0%）；Vercel Token Pass 的两个重置时间、MiniMax / Z.AI / OpenCode Go 的窗口均适用。若刷新失败且仍是同一供应商：继续显示上次成功读数，触发项加一个安静的状态小点，悬停显示失败原因，卡片顶部出现“刷新失败，显示上次数据：…”提示；再次刷新成功后自动清除。已知供应商失败时仍保留它的名字和口径徽章；完全未知的方言不猜徽章。
5. 设置页（**设置 → 插件 → AI 用量 → 设置** 页签，通过 DSH 0.4 的 `plugins.bundle.settings` 插槽注册）可调整：
   - 跟随当前会话选中的模型对应的供应商（会话尚未记录选择时回退 profile 默认模型），或固定到某个已支持查询的供应商；候选项较多时这一组会在标签下方自动换行，不挤压设置说明；
   - 显示 / 隐藏统计项；
   - 行内显示哪一项（仅 OpenCode Go 与 Vercel AI 提供选择）：按方言分别保存，互不覆盖。OpenCode Go 可选 5 小时 / 每周 / 每月；Vercel AI 可选 5 小时 / 每月 / 余额 / 累计已用 / Token Pass 余额。设置页不依赖当前会话选了什么；
   - **重置时间显示**：可选 `重置于 21:01:22`（具体时刻）或 `还有 11:45:14 重置`（实时倒计时，每秒刷新；超过 24 小时按总小时数显示）。默认具体时刻；选择保存在 `resetDisplay` 偏好里，所有供应商的窗口行统一生效；
   - 刷新间隔 30 秒 / 1 分钟 / 5 分钟（宿主另有 30 秒缓存与并发合并）。此外，悬停/聚焦控件、窗口重新聚焦、网络恢复、页面重新可见时会主动重新读取供应商发现与用量。
   - 所选指标在当前响应里不可用时自动回退：Vercel 金额类指标缺失先回退余额；使用量指标缺失时按 5 小时 → 月度 → 余额取可用项。新增供应商首期固定主指标为首个可用行。

**“跟随当前会话”的口径**：统计项挂在 `conversation.composer.dock`，读取 DSH 给会话槽位的标准 `useProjection('modelSelection')`。只要当前会话已有选择（`next` / `lastUsed`），就按该会话正在用的供应商查询；只有会话没有任何选择记录（例如全新空会话）才回退到 profile 的默认模型。设置页固定到某个供应商时仍以固定值为准。

## 支持的供应商（DSH 官方内置列表）

官方列表口径：安装的 DSH `dsh-llm-pi-ai` 中 `provider-data.generated.ts` 由当前 pi-ai 目录生成，共 **44 个内置 provider ID**（另有本地自定义 `vercelai` 作为 Vercel 兼容别名）。首期真实接入其中 **13 个官方 ID**，其余 31 个不伪造读数。

### 已接入（13）

| Provider ID | 卡型 / 主指标 | 上游端点（除注明外为 `Authorization: Bearer`） | 关键限制与官方依据 |
| --- | --- | --- | --- |
| `opencode-go` | 套餐 / 首个已用百分比窗口 | `GET https://opencode.ai/inference/go/v1/usage` | 需要 Go / Go Plus / Go Teams 权益；返回 `rolling/weekly/monthly.percent`（已用 0–100）与 `resetsAt`。显式配置旧 `/zen/go` 基址仍兼容。[官方 Usage](https://opencode.ai/docs/console/go/#usage) |
| `vercel-ai-gateway` | 额度 + 钱包 | `GET https://ai-gateway.vercel.sh/v1/credits` | 兼容本地别名 `vercelai`；Token Pass 字段语义见下。[AI Gateway REST](https://vercel.com/docs/ai-gateway/sdks-and-apis/rest-api) |
| `deepseek` | 钱包 / 总余额 | `GET https://api.deepseek.com/user/balance` | `balance_infos[]` 按币种（CNY/USD）分开，不跨币种相加；总余额为主指标，充值/赠送为明细。[Get User Balance](https://api-docs.deepseek.com/api/get-user-balance) |
| `moonshotai` | 钱包 / 可用余额（USD） | `GET https://api.moonshot.ai/v1/users/me/balance` | 返回 `available_balance`（可用）/ `voucher_balance`（代金券）/ `cash_balance`（现金）；HTTP 200 内 `code != 0` 或 `status:false` 也按失败处理。[Check Balance](https://platform.kimi.ai/docs/api/balance) |
| `moonshotai-cn` | 钱包 / 可用余额（CNY） | `GET https://api.moonshot.cn/v1/users/me/balance` | 与上同字段；国际平台与国内平台 Key 不互通。[查询余额](https://platform.kimi.com/docs/api/balance) |
| `openrouter` | 钱包 / 密钥限额剩余或累计已用 | `GET https://openrouter.ai/api/v1/key` | 标准推理 key 可查**本密钥**：有 `limit` 时显示 `limit_remaining`（当前 `limit_reset` 窗口的密钥额度剩余）/ `limit` / 累计已用；无限额时显示累计 / 本月 / 今日已用。`limit - limit_remaining` 不一定等于 all-time `usage`；实际阻止请求的还可能是更严格的 `budgets`/`effective_budget`，首期未解析。不是账户总余额；`/credits` 需管理级 Key，首期不调用。[Limits 文档](https://openrouter.ai/docs/api-reference/limits) |
| `huggingface` | 钱包 / Credits 余额 | `GET https://huggingface.co/api/settings/billing/credits` | 使用 `HF_TOKEN`，要求对应 token 有 **billing read / `read-billing`** 权限；无权限时如实显示 HTTP 403。`balanceUsd` 为 Credits 余额，不当作当月消费；postpaid 账号余额为 0 不代表未产生账单。[Billing 文档](https://huggingface.co/docs/hub/billing) |
| `xiaomi` | 钱包 / 可用余额 | `GET https://api.xiaomimimo.com/v1/platform/balance` | 普通按量 `sk-` Key；主指标按官方 `is_available` 口径显示 `total_available - frozen_balance`（总可用额减冻结），另显示现金、赠金、非零冻结与可用授信。[查询余额](https://mimo.mi.com/docs/zh-CN/api/asset/balance-get) |
| `xiaomi-token-plan-cn` | 套餐 / Credits 已用百分比 | `GET https://token-plan-cn.xiaomimimo.com/v1/platform/token_plan` | 需要 Token Plan CN 专属 `tp-` Key；`used_credits / total_credits` 算百分比，`period.end_at` 为 UTC 重置时间。官方文档仅确认 CN 主机，SGP/AMS 暂不接。[查询套餐余量](https://mimo.mi.com/docs/zh-CN/api/asset/credits-get) |
| `minimax` | 套餐 / 5 小时或每周 | `GET https://api.minimax.io/backend/account/token_plan/remains_percent` | 需要 M Plan/Token Plan **订阅 Key**（不是普通按量 key，也不是 Admin 余额 API）；接口给出已用百分比与窗口结束时间，不显示绝对 token/金额。只取 `general` 池；`status=3` 的无限制窗口省略，`status=2` 的耗尽窗口记为 100%。[M Plan 用量](https://platform.minimax.io/docs/m-plan/usage-rules) |
| `minimax-cn` | 套餐 / 5 小时或每周 | `GET https://api.minimax.cn/backend/account/token_plan/remains_percent` | 同上；国内文档明确使用 `api.minimax.cn`。DSH/pi-ai 默认推理基址是 `api.minimaxi.com/anthropic`，适配器会把它映射到官方文档的配额主机。[用量说明](https://platform.minimax.cn/docs/m-plan/usage-rules) |
| `zai` | 套餐 / 5 小时与每周 | `GET https://api.z.ai/api/monitor/usage/quota/limit` | **鉴权头是裸 Key，不加 `Bearer`**。使用个人 GLM Coding Plan 专属 Key；支持新 `CREDIT_LIMIT` 与旧 `TOKENS_LIMIT`，忽略 `TIME_LIMIT`（月 MCP 次数）。该端点是 z.ai 官方插件在用的监控接口，未列入公开 OpenAPI，字段可能漂移。[官方插件文档](https://docs.z.ai/devpack/extension/usage-query-plugin) · [实际脚本](https://github.com/zai-org/zai-coding-plugins/blob/main/plugins/glm-plan-usage/skills/usage-query-skill/scripts/query-usage.mjs) |
| `zai-coding-cn` | 套餐 / 5 小时与每周 | `GET https://open.bigmodel.cn/api/monitor/usage/quota/limit` | 同上，面向大陆 Coding Plan；HTTP 200 内 `success:false` 或非 200 业务码按失败处理。[智谱用量查询插件](https://docs.bigmodel.cn/cn/coding-plan/extension/usage-query-plugin) |

Z.AI 的窗口标签按 `unit`/`number` 映射：小时配额（`unit=3`）显示为 `N 小时`（通常 5 小时），周配额（`unit=6`，`number=1/7`）显示为“每周”；旧 `TOKENS_LIMIT` 无单位字段时按官方插件口径显示“5 小时”。未知/无法归类的限额行被忽略，一行都识别不出时报告“仅支持个人 Coding Plan 配额”，不会填 0。

### 首期未接入（31）

| 原因 | 官方内置 Provider ID |
| --- | --- |
| 需要额外权限/云账号/组织或账单 scope，普通推理 key 不够 | `amazon-bedrock`、`anthropic`、`azure`、`baseten`、`cloudflare-ai-gateway`、`cloudflare-workers-ai`、`fireworks`、`github-copilot`、`google-vertex`、`mistral`、`openai`、`openai-codex`、`radius`、`together`、`xai` |
| 未发现普通 key 可查的公开余额/用量 REST | `ant-ling`、`cerebras`、`google`、`google-ai-ultra`、`groq`、`meta`、`nvidia`、`opencode`、`typesafe` |
| 仅控制台或登录态 CLI 查询，拿不到 plan key REST | `qwen-token-plan`、`qwen-token-plan-cn`、`qwen-token-plan-individual`、`qwen-token-plan-individual-cn` |
| 官方客户端内部接口、schema 不稳定，首期不纳入 | `kimi-coding`（CLI `/usage` 使用 `/coding/v1/usages`；上游存在两套互相矛盾的字段与已知错误读数，未公开 OpenAPI） |
| 配额路径只在 CN 主机获官方确认，区域集群暂不猜 | `xiaomi-token-plan-ams`、`xiaomi-token-plan-sgp` |

说明：OpenAI / Anthropic / xAI / Mistral 等确实有官方 usage/cost API，但分别需要 Admin key、Management key 或 Enterprise 权限，不能拿 DSH 的普通推理 key 直接查余额；Fireworks、Together、Baseten、Cloudflare AI Gateway、Radius 等需要组织/账单权限或额外 account ID，且多数只提供历史花费而不是余额，故不纳入首期。OpenCode Zen（`opencode`）已不再被误当作 OpenCode Go；它有管理员 `usage:read` 权限的 CSV 导出，但没有普通 key 可用的余额端点。

## 供应商识别

宿主从 `settings.describe()` 中所有带 `providers` 对象的配置里收集供应商（当前是 `llm-pi-ai`），并结合 `llm.listProviders()` 的显示名。

- 先按官方 provider ID（及本地 `vercelai` 别名）匹配具体适配器；
- 再按官方主机识别自定义路由别名（如指向 `api.deepseek.com`、`api.moonshot.cn`、`api.z.ai` 的 route）；
- OpenCode Go 继续兼容 id 含 `opencode` 的自定义路由；但精确 id `opencode` 是按量 Zen，只有基址明确指向 `/inference/go` 或 `/zen/go` 时才按 Go 查询，否则保持不支持；
- Vercel 继续兼容 id 含 `vercel` 或网关主机；
- `unsupported` 不发出任何网络请求，统计行不显示，只能在设置页的已配置供应商列表中看到“不支持用量查询”。

各适配器支持官方基址及显式的自定义基址路径推导；自定义镜像的凭据边界见下。

## 凭据

密钥只在 Host 进程内读取，永远不会进入浏览器，也不会发往另一家供应商的上游。候选顺序：

| 请求目标 | 候选凭据（依次尝试） |
| --- | --- |
| 任意路由自身的显式 `apiKeyEnv` | 最先尝试 |
| 官方主机上的新适配器 | 路由 `apiKeyEnv` → 官方 pi-ai env（见下表）→ 路由常规 `<ROUTE>_API_KEY`（仅官方主机） |
| OpenCode 官方主机（`opencode.ai` / 子域） | 路由键 → `OPENCODE_GO_API_KEY` → `OPENCODE_API_KEY` |
| Vercel 官方网关（`ai-gateway.vercel.sh` / 子域 / `gateway.ai.vercel.ai`） | 路由键 → `AI_GATEWAY_API_KEY` → `VERCEL_OIDC_TOKEN` |
| 旧适配器（OpenCode/Vercel）的自定义镜像 | 路由 `apiKeyEnv` → 路由常规 `<ROUTE>_API_KEY`（旧行为兼容） |
| 新适配器的非官方镜像主机 | **只允许显式 `apiKeyEnv`**；不会把厂商级 env 或仅凭 canonical id 推导的全局键发给镜像 |
| 不支持 | 不解析凭据、不发起请求 |

新适配器官方 env 对应：DeepSeek `DEEPSEEK_API_KEY`；Moonshot 两区 `MOONSHOT_API_KEY`；OpenRouter `OPENROUTER_API_KEY`；Hugging Face `HF_TOKEN`；Xiaomi 按量 `XIAOMI_API_KEY`；Xiaomi Token Plan CN `XIAOMI_TOKEN_PLAN_CN_API_KEY`；MiniMax / CN `MINIMAX_API_KEY` / `MINIMAX_CN_API_KEY`；Z.AI / CN `ZAI_API_KEY` / `ZAI_CODING_CN_API_KEY`。MiniMax 与 Z.AI 的厂商级回退还会按最终官方主机区分区域，避免把国内 key 发给国际主机或反向。

各路由的 `apiKeyEnv` 就是它实际使用的凭据名；开发 profile 中 `vercelai.apiKeyEnv` 是 `VERCELAI_API_KEY`，`opencode-go.apiKeyEnv` 是 `OPENCODE_GO_API_KEY`。要换 key，在 DSH 的凭据/模型设置里更新对应条目即可，不需要改插件。新增供应商只有你配置/启用了对应 provider 后才会进入跟随或固定选项；未配置不会发请求。

## Host 接口

- `GET /api/ai-usage-monitor/providers`：返回配置中每个 provider 的 `{ id, displayName, kind, credentialRef, models }` 以及 `current`。新 `kind`：`deepseek`、`moonshot`、`openrouter`、`huggingface`、`xiaomi`、`xiaomi-token-plan`、`minimax-plan`、`zai-plan`。
- `GET /api/ai-usage-monitor/usage[?provider=<id>&refresh=1]`
  - OpenCode Go（`kind: 'quota'`）：`periods: [{ id: 'rolling'|'weekly'|'monthly', percent, status, resetsAt }]`（原契约不变）。
  - Vercel AI（`kind: 'credits'`）：`credits: { balance, totalUsed, currency: 'USD', tokenPass }`（原契约不变）。
  - 新增钱包（`kind: 'wallet'`）：`{ ok:true, kind:'wallet', provider, providerName, product, wallet:{ items:[{ id, label, amount, currency, primary? }] }, fetchedAt }`。`amount` 为数字，`currency` 为 `USD`/`CNY` 等 ISO 代码；只有 `primary:true` 的行进入悬停摘要与默认行内值（若 API 没有主余额，前端回退第一行）。
  - 新增配额（`kind: 'quota'`）：`{ ok:true, kind:'quota', provider, providerName, product?, periods:[{ id, label, percent, resetsAt? }], fetchedAt }`。`percent` 是**已用**百分比（0–100）；`resetsAt` 为 ISO 时间或 `null`。前端兼容没有 `label` 的旧 OpenCode 窗口，也会保留来自新适配器的任意窗口 id/label。
  - 失败统一为 `{ ok:false, error, message }`，HTTP 状态仍为 200，方便浏览器展示具体原因。新错误码包括 `no-balance`、`no-quota`、`upstream-error`（HTTP 200 内的业务错误/权限错误）、`bad-response`（解析异常）；通用错误仍为 `credentials-missing`、`timeout`、`network`、`http-<status>`、`not-json`。失败不写入缓存。
- 缓存仍是每个 provider 30 秒，并发请求合并；`refresh=1` 绕过缓存。新适配器失败/上游字段变动不会把旧数据替换成 0 或假百分比。

### 各适配器容错

- **DeepSeek**：`balance_infos` 至少有一个带币种且 `total_balance`/`topped_up_balance`/`granted_balance` 中至少一个合法数字才返回成功；缺某个明细只省略该行。多币种分别显示并加币种前缀，不合并。
- **Moonshot**：`status:false` 或 `code != 0` 判失败；`data` 缺字段时只显示存在的余额，全部缺失则 `no-balance`。币种不由响应提供：官方 `.ai` 为 USD，`.cn` 为 CNY（自定义镜像按 provider id 的 `-cn` 约定）。
- **OpenRouter `/key`**：只读取文档列出的 `limit`、`limit_remaining`、`usage`、`usage_monthly`、`usage_daily`（兼容旧别名）及 `data` 包装，不把 per-key 数据当账户余额；没有任何可识别金额时 `no-balance`。`limit_remaining` 是当前 `limit_reset` 窗口的密钥上限剩余，不能与 all-time `usage` 混算；`budgets`/`effective_budget` 未解析，因此界面上的“密钥剩余”不等于账户余额或绝对可继续消费额。
- **Hugging Face**：必须有合法 `balanceUsd`；`balances[]` 是附加明细，`included/purchased/granted` 映射为中文标签，未知类型退回 API 的 `name` 或“其他额度”。接口不保证 all-or-nothing，明细缺失不影响主余额。HTTP 403 等权限错误原样以 `http-403` 呈现。
- **Xiaomi 按量**：主余额为 `total_available - frozen_balance`（官方 `is_available` 定义为该差大于 0；`frozen_balance` 缺失时退回 `total_available`）；`cash_balance`、`gift_balance` 合法则显示；`frozen_balance`、`credit_available` 仅在非零时显示；`credit_limit` 未单列（`total_available`/`credit_available` 已反映它）；无合法金额则 `no-balance`。
- **Xiaomi Token Plan CN**：`used_credits / total_credits` 计算已用百分比（若 `used_credits` 缺失但 `remaining_credits` 存在，用 `total - remaining`），`period.end_at`（无时区的 UTC 文本）规范化为 ISO；总额缺失/为 0 时 `no-quota`，不显示假 0%。
- **MiniMax M Plan**：必须 `base_resp.status_code == 0`（若该字段存在）且有 `general` 池；百分比支持 `"8%"` 或数字；`status=3` 跳过该窗口，`status=2` 记为 100%；`end_time` / `weekly_end_time` 为 Unix 毫秒并转为 ISO；重置时间缺失只隐藏日期。非订阅 key / 无效 key 的 HTTP 200 业务错误会透传为 `upstream-error`。
- **Z.AI Coding Plan**：HTTP 200 内 `success:false` 或非 `200/0` 业务码判 `upstream-error`；`percentage` 取真实已用值并限幅 0–100；`nextResetTime` 毫秒转 ISO；只接受 `TOKENS_LIMIT`/`CREDIT_LIMIT`，`TIME_LIMIT` 与未知类型忽略；没有可识别额度时 `no-quota` 并说明仅支持个人 Coding Plan。
- **OpenCode Go URL**：默认已切到当前官方 `/inference/go/v1/usage`；显式配置旧 `/zen/go/v1`、`/zen/go`、`/inference/go/v1` 或自定义 `/v1` 镜像仍按原路径推导。2026-12-21 不带凭据请求新旧两个官方端点均返回 401（路由存在）；本版本未再次读取你的真实 key 做认证探针。

### Vercel 响应容错

- `balance` / `total_used` 接受字符串数字或数字；`balance` 缺失或不是有效数字时返回 `no-credits`。
- `token_pass` 可以是 `null`、缺省，或包含 `remaining`、`resets_at` 的对象；`remaining` 不是有效数字时忽略该可选字段，不影响余额展示。
- **实测 2026-12-19 的真实响应**还包含 `token_pass.granted`、`token_pass.window.{limit,used,started_at,resets_at}`（公开文档样例未列全）。插件规范化如下：
  - `monthlyPercent = clamp((granted - remaining) / granted × 100, 0, 100)`；`monthlyUsed = max(granted - remaining, 0)`。月度已用只从这一周期的授予额与剩余额计算，不拿 AI Gateway 的 `balance` 硬凑。
  - `window.percent = clamp(window.used / window.limit × 100, 0, 100)`，并保留 `window.used`、`window.limit`、`window.startedAt`、`window.resetsAt`。5 小时是滚动固定窗口，窗口内上限是月度 allowance 的 20%，所以百分比用 `used / limit`，不是 `used / granted`。
  - 这些字段缺失、为零/非法或套餐没有 5 小时窗口时，对应字段省略，不推算也不显示假百分比。旧版只有 `balance/total_used/token_pass.remaining` 的响应仍然兼容。
- **2026-12-25 的实测差异（已知边界）**：同一时刻只读请求 `/v1/credits` 与 `/coding-agent/v1/credits` 都返回 `granted = "5"`、`remaining = "4.8466348496"`、`window.limit = "1"`、`window.used = "0.1533651504"`，两个重置时间也与 Vercel Token Pass 面板一致。按 API 计算：5 小时已用 `0.1533651504 / 1 = 15.34%`（面板显示 15% used），月度已用 `(5 - 4.8466348496) / 5 = 3.07%`（面板同屏却显示 `30% used`，约为 API 口径的 10 倍，恰好与 DeepSeek V4.1 Flash 在 Token Pass 上的 10× 额度倍率相同）；面板的 Pass 余额 `$4.85` 也与 API 的 `remaining` 吻合。Vercel 官方 CLI `fx` 的 [`token_pass.zig`](https://github.com/vercel-labs/fx/blob/main/src/usage/token_pass.zig) 注释明确将 `granted` 定义为“This month's grant: the plan price（或首月按比例）”、`remaining` 为本月剩余额度，CLI 显示的是 `$X left of $5` 而不是月度百分比。插件以 API 的 `granted`/`remaining` 为准，因此显示约 3% 而不是面板的 30%；这是 Vercel 面板月度条与自身 API 的口径不一致，不是插件读错余额。若 Vercel 后续修正 API 字段或明确新的口径，再更新解析与测试。
- **2026-12-25 23:38 的 5 小时窗口重置实测**：API 在 23:38:49 结束旧窗口；23:38:53 的首次新请求开启了新窗口，23:39:50 只读结果为 `window.used = "0.0117082734"`、`window.limit = "1"`（1.17%）、`started_at = 2026-12-25T15:38:53.382Z`、`resets_at = 2026-12-25T20:38:53.382Z`（北京时间次日 04:38:53），`remaining` 从 `4.8350590886` 降为 `4.7542338128`。所以旧卡片在 23:38:00 仍显示 15.1% 是正常的：窗口到 23:38:49 才真正重置，而旧界面把秒截掉了、也没有在边界主动刷新；v1.5.1 已修复为显示秒并自动刷新。**月度额度没有在今天清零**：同一时刻 API 的 `remaining` 仍是 `$4.7542`（不是 `$5.00`）、`resets_at` 仍是 `2027-01-19T08:00:00Z`（北京时间 16:00）。Vercel 官方 12 月 24 日 changelog 只宣布 GLM 5.4 加入 Token Pass，并未宣布本账号的月度已用额度被恢复；若在别处看到“本周期额度已重置”的宣传，以 API 的 `remaining` / `granted` 与月度重置时间为准。
- `totalUsed` 缺失时详情卡片仅省略“累计已用”；不改变 `balance` 仍可用的结论。
- 金额按币种符号显示：常规金额保留两位小数；小于 `0.01` 的非零金额保留 4–6 位小数；小于 `0.000001` 的非零金额用紧凑科学计数法（如 `$4e-7`），零显示为 `$0.00` / `¥0.00`，不会把非零消费显示成零或出现负零。
- 上游依据：Vercel 官方文档 [AI Gateway REST API Reference](https://vercel.com/docs/ai-gateway/sdks-and-apis/rest-api)、[Usage & Billing](https://vercel.com/docs/ai-gateway/observability-and-spend/usage) 与 [Token Pass](https://vercel.com/docs/ai-gateway/token-pass)；额度字段语义同时用当前账号的只读实测响应核对。

## 开发与测试

```powershell
git clone https://github.com/Gutouoff/dsh-ai-usage-monitor.git
cd dsh-ai-usage-monitor
npm test
```

测试不依赖 DSH 运行时，使用系统 Node 即可：

仓库的 GitHub Actions（`.github/workflows/test.yml`）会在每次 push、Pull Request 或手动触发时，在 Ubuntu（Node 22 / 24）与 Windows（Node 22）上运行同样的语法检查和 `npm test`，不需要配置任何 Secrets。测试全部是离线的协议/UI 驱动测试，不调用供应商的真实接口。

- `test/providers.test.mjs`：供应商发现、方言识别、显示名与凭据引用（7 项）
- `test/usage.test.mjs`：OpenCode Go 的解析、URL（含旧路径兼容与当前 `/inference/go` 路径）、缓存、并发合并与错误（24 项）
- `test/credits.test.mjs`：Vercel 余额解析、Token Pass granted/window 百分比、2026-12-25 真实响应样例（`granted=5 / remaining=4.8466348496 → 3.07%`，窗口 `15.34%`）回归、缺失/非法字段容错、错误契约、凭据隔离与镜像主机边界、URL、缓存与并发（22 项）
- `test/balances.test.mjs`：官方目录 13 个 ID 的 kind/名称/凭据映射；DeepSeek 单/多币种、Moonshot 两区币种与内嵌失败、OpenRouter 限额/无限额、Hugging Face Credits、Xiaomi 按量与 Token Plan、MiniMax 两区与 Scale 单窗口/业务错误、Z.AI 两区 CREDIT_LIMIT/TOKENS_LIMIT/忽略 TIME_LIMIT、无 baseURL 的默认端点、畸形响应不入缓存、官方主机厂商键回退与 off-host 显式 `apiKeyEnv` 边界（16 项）
- `test/client.test.mjs`：用轻量 React hook 驱动器执行真实 `client.js`，覆盖原有两个供应商的全部交互（简洁悬停、272px 紧凑卡、两行式指标、手动刷新/失败保留旧数据/恢复、候选与凭据、跟随会话等），并新增：通用钱包 CNY/USD/EUR、负向极小金额、primary 缺失回退首行、无假进度条；通用套餐自定义 id/label、默认首个窗口、警示只作用进度条；设置页新供应商徽章/跟随选项/仅两种旧方言有行内选择器；样式表无色值硬编码、文字不使用警示色、次级辅助文字用 secondary、272px 宽度与单条金额摘要带约束；当日窗口重置时间显示到秒、到达重置边界自动绕过缓存刷新且不闪忙碌态、所有时间窗口指标不含 `$`；重置时间格式设置持久化、倒计时每秒刷新、中性包名/组件 id/请求路由与旧偏好键迁移；`plugins.bundle.settings` 仅对 `@local/ai-usage-monitor` 的 bundle subject 渲染（36 项）

### 安装 / 更新

在已开启本地插件管理的 DSH 会话里：

1. 先取得源码：私有仓库需要已登录的 Git 凭据，可用 `gh repo clone Gutouoff/dsh-ai-usage-monitor`；仓库公开后也可直接 `git clone https://github.com/Gutouoff/dsh-ai-usage-monitor.git`。
2. 若旧的同名包仍指向别处，先 `plugin_manager remove_bundle target="@local/ai-usage-monitor"`。
3. `plugin_manager install_bundle target="<克隆下来的 dsh-ai-usage-monitor 本地目录>"`。
4. 用 `plugin_manager list_plugins` 或运行时 `cordis_inspect` 确认 `include:ai-usage-monitor` 的 `fiberPhase` 为 `active`。

也可以在 **插件 → 添加插件** 中选择本目录（需先移除同名旧包）。包内 `files` 只包含运行所需文件。

## 已知边界

- 新增 11 个供应商 ID 均为**按官方文档/官方工具实际使用的响应结构实现**的适配器；截至 v1.5.0，开发验证用的 profile 只有 OpenCode Go 与 Vercel 的凭据，其他供应商没有真实认证调用记录。若某个上游改了字段、权限模型或主机，插件会返回 `no-balance`/`no-quota`/`upstream-error`/`http-*`，不会猜数据；你在 Issue 里附上脱敏后的响应样例即可补解析。
- **OpenRouter** 首期只查 `/api/v1/key`，所以显示的是本密钥限额/已用，不是账户总余额；管理 API key 或组织管理员个人 key 才能调 `/api/v1/credits` 查账户级 `total_credits - total_usage`，未实现。`limit_remaining` 只对应当前 `limit_reset` 窗口的 per-key cap（例如周限额的剩余）；`usage` 是历史累计，不能直接算 `limit - usage`。响应里的 `budgets`/`effective_budget` 可能更严格并先触发拦截，首期未解析也不宣称它是全部可用余额。
- **Hugging Face** 需要 `HF_TOKEN` 带 billing read 权限；普通仅推理权限会 403。`balanceUsd` 是 Credits 余额，不是消费账单；postpaid 账号余额为 0 但可能仍在后付费使用。
- **MiniMax** 只支持 M Plan / Token Plan 订阅 key 的百分比窗口；普通按量 API key 查不了该接口，按量钱包 `/v1/admin/balance` 需邀请制 Admin key，未纳入。`token_plan/remains_percent` 是官方文档明确列出的 M Plan 用量 API，但如套餐/区域变化仍可能调整。
- **Z.AI / 智谱** 的配额端点是官方插件实际使用的监控接口，不在公开 OpenAPI 中，可能随版本漂移；只支持个人 Coding Plan，不适用于标准按量 API key，也不把 MCP `TIME_LIMIT` 当模型额度。鉴权是裸 `Authorization: <key>`，与推理 API 的 Bearer 形式不同。
- **Xiaomi Token Plan** 只接官方文档确认的 CN 主机；SGP/AMS 虽在 pi-ai 目录中有推理 provider，配额路径未单独确认；按量 `sk-` key 与套餐 `tp-` key 不互通，按量接口不能查套餐，套餐接口也不能查余额。
- **Moonshot / Kimi**：只接开放平台按量余额（`moonshotai` / `moonshotai-cn`）；`kimi-coding` 是会员订阅，额度只在 Kimi CLI `/usage` 或控制台，内部 `/coding/v1/usages` 存在两套冲突字段和已知错误读数，首期不接。
- **Qwen Token Plan** 仅控制台/登录态 CLI 查询，`sk-sp-...` plan key 没有官方公开余额/配额 REST，首期不接。
- **OpenAI / Anthropic / xAI / Mistral / Together 等**需要 Admin/Management/Organization 权限的专用 key，不能把 DSH 推理 key 当管理员 key 用；如以后要支持，应单独设计独立凭据 ref 与权限提示，而不是自动把管理 key 存进模型 provider。
- Vercel 兼容的是 **AI Gateway** 的 `/v1/credits` 数据：余额、累计已用、Token Pass 月度与 5 小时用量。不是逐请求 token 统计，也不是所有叫 “Vercel AI” 的代理服务都提供同一接口；只有配置了 Vercel 方言的供应商才会走该端点。
- Token Pass 是独立于 `balance` 的周期额度，界面分开展示，不会把两者相加或用 AI Gateway 余额计算 Token Pass 百分比。月度/5 小时的百分比与重置时间取自 Token Pass 字段；`totalUsed` 单独按 API 返回展示。
- `token_pass.granted` / `window` 目前是账号实测响应里的字段，公开文档样例未完整列出；若 Vercel 改字段，插件会退回只显示能识别的余额/剩余额，不会报假数据。
- 统计项通过 `conversation.composer.dock` 挂载；DSH 若更改 slot 名或主题 token，需要随版本适配。
