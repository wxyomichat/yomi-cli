# yomi-cli

Yomi 的命令行工具：在终端里通过网页授权登录、按文件创建角色、和草稿角色试聊（流式显示回复），用 AI 生成角色图片、动态封面 / 介绍视频和聊天人设头像（花钻石，先显示价格），以及把你自己的 bot 私聊转给已发布的角色（实验；Telegram，以及仅限个人使用的 QQ 和微信 ClawBot）。调用的接口、字段规则和审核流程与 App / 网页端相同。

## 安装

需要 Node.js 22.4 或更高版本（`node --version` 查看）。

```bash
npm install -g @yomichat/cli
yomi --version
yomi login                 # 打开浏览器授权登录
```

- 升级：再运行一次 `npm install -g @yomichat/cli`。正在运行的 relay 不会自己换成新版本（服务端要求更高版本时，它会在聊天里提示并暂停）：在终端里运行的，停下再启动；装了后台服务的，用安装时的参数重新运行 `--install-service`，例如 `yomi relay --max-spend 50 --install-service`（原来带 `--no-drafts`、`--allow-file-store` 的也照样带上）。不带 `--max-spend` 重新安装会去掉上限，累计花费从头算。
- 卸载：用过 relay 的，先停掉在终端里运行的 relay，再运行 `yomi relay --forget --all`，删除这台电脑上所有 bot 的凭证（Telegram token、QQ AppSecret、微信 ClawBot 登录）、配对信息、花费记录和后台服务；`yomi logout` 和 `--uninstall-service` 都不删 bot 的凭证。然后 `yomi logout`（撤销 Yomi 会话并删除本机的 Yomi 凭证），最后 `npm uninstall -g @yomichat/cli`。这两条命令只管当前环境：用过测试环境（`--env test`）的，在同样的设置下对它再各运行一次。配置目录 `~/.config/yomi-cli`（设了 `YOMI_CONFIG_DIR` 或 `XDG_CONFIG_HOME` 时在那里）不会被删除，里面还有日志和本机的设备标识，不再需要可以手动删掉。

想从源码运行或参与开发，见下文[从源码构建](#从源码构建)。

## 用法

```bash
yomi login                                   # 打开网页授权（像 gh auth login）
yomi init lin-xia.yaml                       # 生成角色文件模板
yomi voices                                  # 查可选声音 ID
yomi check -f lin-xia.yaml                   # 按 App 规则检查（不联网）
yomi preview -f lin-xia.yaml                 # 和草稿角色试聊，不创建角色
yomi image -p "雨夜书店的店主" --pick 1 --into lin-xia.yaml --as both
                                             # AI 生成角色图片，裁好封面和头像写进角色文件（扣钻石）
yomi video -f lin-xia.yaml                   # AI 生成动态封面视频，create 时随角色提交（扣钻石）
yomi create -f lin-xia.yaml                  # 创建角色（提交即进入审核）
yomi persona list                            # 你的聊天人设（主控）
yomi persona avatar -p "短发，戴眼镜"        # AI 生成人设头像，选一张写进人设（扣钻石）
yomi relay --channel telegram --set-token --character <角色ID>
                                             # 添加自己的 Telegram bot，固定和这个角色聊（实验；--telegram 同义）
yomi relay --bot <名字> --pair                # 配对后，Telegram 私聊 ⇄ 角色，流式回复；QQ、微信见 docs/relay.md
yomi relay --setup                           # 在终端里按步骤设置自己的 QQ bot：创建、扫码（或手动输入）AppID 和 AppSecret、加好友、配对
yomi relay --list                            # 这台电脑上的 bot；yomi relay 在一个进程里运行全部 bot
yomi whoami / yomi logout
```

默认连**生产环境**（API `https://api.yomichat.io`，网页 `https://www.yomichat.io`），这也是唯一内置的环境。`create`、`preview`、`relay` 以及花钻石的 `image`、`video`、`persona avatar` 在生产环境开始前会要求输入 `prod` 确认（非交互时加 `--confirm-prod`）。

测试环境由运行它的人提供，CLI 不内置它的地址：加 `--env test`（或设 `YOMI_ENV=test`），并用 `YOMI_TEST_API_ORIGIN` / `YOMI_TEST_WEB_ORIGIN` 设好它的 API 与网页地址。测试环境如有泳道，用 `--lane <名称>` 指定（加 `Lane` 请求头）。

## 从源码构建

给参与开发的人。需要 Node 22.4 或更高版本（自带 `fetch` 和 `WebSocket`；开发用的版本见 `.nvmrc`）与 pnpm 10。

```bash
pnpm install
pnpm build                 # 产出 dist/，入口 dist/cli.js
node dist/cli.js --help    # 或 pnpm link --global 后直接用 yomi
pnpm verify                # 格式检查 + 类型检查 + 单元测试 + 构建
```

npm 包 `@yomichat/cli` 只含 `dist/`（不含 mock 和 source map）、`docs/`、`examples/`、README 和 LICENSE；`npm pack` / `npm publish` 前 `prepack` 会清空并重新构建 `dist/`。发布步骤见 [docs/release.md](docs/release.md)。

### 不依赖真实服务的测试路径

`src/mock/server.ts` 是一个本地 mock 网关兼授权页：校验请求签名、`X-Token`、i64 ID、幂等请求号、预演入口的递增序号和免费条数，并通过真实 WebSocket 用真实的 packet + Thrift 编码推送流式回复。

- `pnpm test` 里的 `test/e2e.test.ts` 用它完整跑通 login（模拟浏览器提交授权表单）→ whoami → voices / tags → create → preview（流式回复、免费条数、付费确认）→ logout。凭证写到临时目录的文件里，不碰系统钥匙串。
- 手动体验：

  ```bash
  pnpm mock                  # 打印 mock 地址和要设的环境变量
  # 另开终端，按提示 export YOMI_API_ORIGIN / YOMI_WEB_ORIGIN / YOMI_CONFIG_DIR / YOMI_CREDENTIAL_STORE
  node dist/cli.js login     # 浏览器里会打开 mock 授权页，点「授权」，再回到终端输入 y 确认账号
  node dist/cli.js preview -f examples/character.yaml
  node dist/cli.js image --options   # mock 也回答生图、视频、人设头像接口，花的是 mock 账号里的钻石
  ```

- `test/gen-*.test.ts`、`test/relay-image.test.ts` 用同一个 mock 跑生图、视频、人设头像和 relay 的 `/image`：价格与余额确认、余额不足、明确拒绝、结果未知后用同一个请求 ID 重发、按张退款与「退款中 / 已退回」，下载都写到临时目录。

## 命令

| 命令                                                                        | 说明                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `login [--no-browser] [--timeout 秒]`                                       | 网页授权登录。终端和网页显示同一个确认码，一致再点「授权」，然后在终端输入 y 确认显示的账号（非交互运行直接采用第一次回调）。CLI 用网页签发的一次性授权码（加 PKCE）建立自己的会话，不影响 App 和网页的登录，网页重新登录也不会让它失效                                                                                                                                                                                                                                                                                                                                                                              |
| `logout`                                                                    | 撤销服务端会话并删除本机凭证                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `whoami`                                                                    | 当前账号（名字、user_id、UID）、钻石、凭证存放位置（服务端给了邮箱时也显示邮箱）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `init [文件] [--force]`                                                     | 写角色文件模板                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `check -f 文件`                                                             | 本地检查（必填、长度、声音配比、标签数），不联网                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `voices [--json]`                                                           | 声音目录（`ugc/voice/catalog`）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `tags [--query 词] [--json]`                                                | 标签目录（`npc/list_ugc_tags`，自动翻页）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `create -f 文件`                                                            | 创建角色。`--dry-run` 只打印请求体；`--new` 同一内容再建一个；`--accept-declaration` 非交互确认声明                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `preview -f 文件`                                                           | 预演。`-m 消息`（可重复）非交互发送；`--allow-paid` 非交互允许付费；`--reply-timeout 秒`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `image -p 描述`                                                             | AI 生成角色图片，按张扣钻石。下载原图并裁好封面（1:2，1024×2048）和头像（1:1，512×512）JPEG，默认存到 `./yomi-media`（`--out`）；`--pick N --into 文件 --as cover\|avatar\|both` 写进角色文件；`--options` 看模型和单价；`--resume` 继续或重发，`--resume ID --forget` 放弃跟踪。见 [docs/generation.md](docs/generation.md)                                                                                                                                                                                                                                                                                         |
| `video -f 文件`                                                             | AI 生成动态封面或介绍视频（`--as`），按报价扣钻石。结果记在这个角色文件下，只随第一次 `create` 的角色提交（`preview` 不带）；`--options`、`--list`、`--resume`                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `world [list\|limits\|show\|export\|init\|check\|create\|edit\|visibility]` | 世界观（Lorebook）：核心设定、条目、数值、可见性。`init` 写模板、`check -f` 本地检查、`create -f` 创建（需要 1:2 封面）、`list`（`--public` / `--favorited` / `--query`）、`limits` 看数量上限（免费或 Premium）、`show ID`、`export ID -o 文件`、`edit ID -f 文件`（按版本号提交，保留条目和数值 ID）、`visibility ID public\|private`。公开世界观改为私密（`visibility` 或 `edit`）时，服务端会说明影响多少公开角色，需输入 y 或加 `--confirm-private`。见下文「世界观」                                                                                                                                           |
| `persona list`                                                              | 聊天人设（主控）列表：ID、名字、头像、当前 / 默认                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `persona avatar -p 描述`                                                    | AI 生成人设头像，按成功的张数扣钻石。选一张写进人设：`--persona ID`、`--new --name --gender --age`，或默认当前使用的人设；`--pick N`、`--resume`、`--create-again`                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `relay [--channel 通道] [--bot 名字]`                                       | 自己的 bot 私聊 ⇄ 已发布角色（实验）：`telegram`（或 `--telegram`）、`qq`（仅限个人使用）、`wechat`（微信 ClawBot，实验功能，仅限个人使用，需加 `--experimental`）。可以登记多个 bot、混用通道，每个 bot 固定一个角色，一个进程运行全部 bot：凭证参数加 `--character` 添加，`--list` 列出，`--bot 名字 --character ID` 换绑，`--forget --bot 名字` 删除。只服务配对过的本人，默认不设花费上限，按 Yomi 的正常规则扣费，钻石不足时在聊天里提示；可选 `--max-spend`（所有 bot 共用的本机累计上限）和聊天里的 `/budget`（要确认）；`--install-service` 装一个运行全部 bot 的后台服务。见 [docs/relay.md](docs/relay.md) |

全局：`--lang zh|en|es|pt`（输出语言，见下）、`--env prod|test`（默认 prod）、`--lane 名称`（仅测试环境）、`--debug`（请求日志，凭证脱敏）。环境变量：`YOMI_ENV`、`YOMI_LANE`、`YOMI_TEST_API_ORIGIN` / `YOMI_TEST_WEB_ORIGIN`（测试环境地址）、`YOMI_API_ORIGIN` / `YOMI_WEB_ORIGIN`（指向 mock 或本地网页构建；这样的运行不算生产）、`YOMI_CONFIG_DIR`、`YOMI_CREDENTIAL_STORE=auto|keychain|file`、`YOMI_LANG`、`NO_COLOR`。

输出语言：中文、英文、西班牙语或葡萄牙语（巴西），包括提示、进度、错误、帮助、登录时的确认，以及 relay 发到聊天平台的消息。按顺序取 `--lang zh|en|es|pt`、`YOMI_LANG`、系统语言（`LC_ALL` → `LC_MESSAGES` → `LANG` → 运行时报告的区域设置）：以 `zh` 开头为中文，`es` 开头为西班牙语，`pt` 开头为葡萄牙语，其余（包括没有设置）为英文。服务端只有中文和英文，所以 `sys_language` 在中文时是 `zh-Hans`，其余都是 `en`。服务端返回的文字（模型和风格名、声音名、错误信息、服务端注入的合规提示）按服务端给的原样显示。

字段选项可覆盖文件中的值：`--name --gender --description --opening --background --visibility --voice --tag（可重复）--cover --avatar --world`。`--world <ID>` 换一个世界观（换了 ID 时丢掉文件里的 `stat_overrides`），`--world none` 不绑定。

## 角色文件

YAML 或 JSON，见 [examples/character.yaml](examples/character.yaml)（英文示例：[examples/character.en.yaml](examples/character.en.yaml)）。规则与 App 和网页的创建页相同，长度按 Unicode 码点计。

| 字段                               | 规则                                                                                                                                                                                                                                                                                                                                                               |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `name`                             | 必填，≤ 50                                                                                                                                                                                                                                                                                                                                                         |
| `gender`                           | 必填：`male` / `female` / `non-binary`（也认 男 / 女 / 非二元）                                                                                                                                                                                                                                                                                                    |
| `description`                      | 必填，≤ 10000；`description_format: html` 时是 HTML 源码，当前接口同样 ≤ 10000                                                                                                                                                                                                                                                                                     |
| `opening`                          | 必填，≤ 10000。引号里的对白会配音，引号外是旁白                                                                                                                                                                                                                                                                                                                    |
| `background` / `background_public` | 选填，≤ 10000；是否对他人可见，默认否                                                                                                                                                                                                                                                                                                                              |
| `example_dialogue`                 | 选填，≤ 10000                                                                                                                                                                                                                                                                                                                                                      |
| `author_note`                      | 选填，作者寄语，≤ 20000                                                                                                                                                                                                                                                                                                                                            |
| `visibility`                       | `public`（默认）/ `private`                                                                                                                                                                                                                                                                                                                                        |
| `tags`                             | ≤ 10，写名称或 ID（以 `yomi tags` 为准）                                                                                                                                                                                                                                                                                                                           |
| `voice`                            | 必填。一个声音 ID，或 `{ voices: [{ id, weight }], pitch, speed }`：最多 4 个，权重 0–100 至少一个 > 0，音调/语速 0.5–1.5                                                                                                                                                                                                                                          |
| `cover`                            | 必填，形象图 1:2（App 为 1024×2048），JPEG / PNG / WebP ≤ 20 MB。也可写 `{ upload_id }`（已审核通过）或 `{ asset_id }`                                                                                                                                                                                                                                             |
| `avatar`                           | 必填，头像 1:1（App 为 512×512）                                                                                                                                                                                                                                                                                                                                   |
| `world`                            | 选填，绑定的世界观：一个 ID，或 `{ id, stat_overrides: { 数值key: 初始值 }, personas: [{ identity, name, description, relationship, default }], allow_own_persona }`。玩家身份 ≤ 3，最多一个默认；`allow_own_persona: false` 时至少要一个预设身份。`create` / `preview` 前用 `lorebook/get_for_reference` 检查世界观可用、覆盖的数值存在且属于每角色数值、在范围内 |

`create` / `preview` 不裁剪、不转码，按比例检查后原样上传（误差 2%），请先裁好；`yomi image` 生成的图会裁成符合这两项的 JPEG。18+ 与版权声明不写在文件里，每次 `create` / `preview` 时确认。

## 创建与预演的流程（与 App 相同）

**create**：本地检查 → 确认声明（生产再确认一次）→ 声音目录核对声音 ID → 标签目录把名称换成 ID → 图片 `npc/create_ugc_image_upload` → 预签名 PUT（不带业务凭证、不跟随重定向）→ `npc/review_ugc_image`，两张都 PASSED 才继续 → 冻结整个请求及其 `client_request_id` 后调用 `npc/create_ugc_character`。

- 创建即生成审核中的版本，无需再提交；审核通过后才公开。
- 服务端同步做文本审核：`42201` 未通过（改文本再试）、`50301` 暂不可用（稍后再试）。
- 网络错误时结果未知，再次运行会重发**当时冻结的请求**（同一请求号，服务端去重，不会重复创建）。同一文件内容创建成功后再运行会提示已创建，`--new` 才会再建一个。
- 这个角色文件用 `yomi video` 生成过视频时，一起提交（动态封面 / 介绍视频，选用最新一条）；预演不带视频。见 [docs/generation.md](docs/generation.md#视频怎样挂到角色上)。

**preview**：同样先检查、确认声明、上传审核图片 → `ugc/begin_ugc_draft`（每个角色文件一次，本地草稿号 `draft_<32 hex>`）→ `ugc/prepare_ugc_preview`（递增的入口号 `pv2_…`，每次进入新 CID，免费额度属于草稿不重置）→ 显示免费条数和开场白 → `conversation/send_message`（`preview_cid`）发送，回复经长连接（业务类型 5、purpose UgcPreview）流式显示；长连接不可用时改读 `ugc/list_ugc_preview_messages` → 退出时 `ugc/close_ugc_preview`。预演不会出现在正式聊天里。

交互命令：`/quota` 免费条数，`/history` 本次记录，`/stats` 世界观数值（绑定了世界观时），`/quit` 退出（Ctrl+C / Ctrl+D 亦可）。

免费条数用完后：CLI 显示提示和钻石余额，输入 `yes` 才按标准费率付费发送（同一会话只问一次，与 App 一致）；非交互需 `--allow-paid`。钻石不足会提示去 App 或网页充值。

## 世界观

世界观文件是 YAML 或 JSON，见 [examples/world.yaml](examples/world.yaml)（`yomi world init` 生成）。规则与 App 2.3.0 的世界观编辑器相同：名称 ≤ 50，简介 ≤ 500，核心设定 ≤ 6000（中日韩字符按 4 计），条目标题 ≤ 80、内容 ≤ 1000、关键词 ≤ 10 个，常驻条目合计 ≤ 4000，数值名 ≤ 12、单位 ≤ 4、变化规则 ≤ 200、阈值 ≤ 4。条目和数值个数上限取决于免费或 Premium（`yomi world limits`），世界观个数满了在本地就提示，服务端的额度错误（101 / 102 / 103 / 104）用 CLI 自己的话说明，不显示服务端的弹窗（`quota_dialog`）；免费用户世界观个数满了时提示在 App 或网页开通 Premium。

- 封面必填，1:2（App 为 1024×2048），按 `cover` 用途上传审核；`edit` 不写 `cover` 时保留原封面。
- `export` 导出的文件带条目和数值的 ID，改完用 `edit` 提交就会保留它们；从文件里删掉的数值会先提示。
- 公开角色只能绑定公开世界观。

角色文件里写 `world:` 绑定世界观，`create` 和 `preview` 每次都带上完整绑定；没绑定时不发 `lorebook_id`（服务端把 0 当作「保持原绑定」）。`preview` 开场显示绑定的世界观、玩家身份和起始数值；聊天中经长连接（业务类型 8）收到数值变化时显示 `◆ 名称 旧值 → 新值（原因）`，`/stats` 查看当前数值。数值是否在预演中结算由服务端决定。

## AI 生成（花钻石）

`yomi image`（角色封面和头像）、`yomi video`（动态封面、介绍视频）、`yomi persona avatar`（聊天人设头像）和 relay 的 `/image` 都可能花钻石，规则相同（relay 的 `/image` 用 relay 的规则代替输入 `yes`：默认按 Yomi 的正常规则扣费，设了上限时在上限之内）：

- 先显示价格和钻石余额；读不到余额或余额不够就不发请求（relay 的 `/image` 不设上限时，读不到余额也会发起，按任务的扣费状态计入）。
- 输入 `yes` 才扣费，非交互加 `--accept-price`；生产环境还要输入 `prod`（或 `--confirm-prod`）。
- 每个命令只有一个请求扣费，发出前连同请求 ID 存到本机。按张（视频按条）计费，失败或没通过内容检查的那份单独退款（人设头像只按成功的张数计费）；只有退款完成才说「已退回」，处理中说「退款中」。
- 结果未知（网络中断、超时、看不懂的回答）时不自动重发：用 `--resume <请求 ID>` 以同一个请求 ID 和请求体重发，服务端去重，最多扣一次。CLI 不会自己重试付费请求；停止查看也不会取消或退款。

每个命令的流程、结果文件、视频怎样随角色提交，见 [docs/generation.md](docs/generation.md)。

## 登录与安全

见 [docs/auth-protocol.md](docs/auth-protocol.md)（与网页授权页的约定）和 [docs/security.md](docs/security.md)（回环回调、每次登录独立的 state、确认账号、凭证不进 URL 和日志、超时、存储）。协议 v2：网页用自己的会话申请一枚绑定本次登录的一次性授权码，CLI 用它和只留在内存里的 PKCE verifier 换出自己的会话；过渡期内仍接受旧版授权页交来的 Firebase token（终端会提示）。

授权页 `/cli/auth` 由网页端提供。所连环境的网页还没有这个页面时，可以用 `YOMI_WEB_ORIGIN` 指向一个带有它的本地网页构建：`YOMI_WEB_ORIGIN=http://127.0.0.1:<端口> yomi login`。

## relay（实验）

用法、配对、多个 bot、命令、预算、后台服务见 [docs/relay.md](docs/relay.md)（其中有 Telegram 的准备与配对）；QQ 见 [docs/relay-qq.md](docs/relay-qq.md)，微信 ClawBot 见 [docs/relay-wechat.md](docs/relay-wechat.md)。QQ 和微信仅限个人使用，微信是实验功能，要加 `--experimental` 才会启动。

一台电脑可以登记多个 bot（Telegram、QQ、微信混用），每个 bot 固定和一个角色聊天，一个角色只能绑一个 bot：

- 添加：`--set-token`（QQ `--set-app`，微信 `--login`，一个微信号只有一个 ClawBot）加上 `--character <ID>`，可以用 `--bot <名字>` 起名；Telegram 和 QQ 再用 `yomi relay --bot <名字> --pair` 配对。QQ 也可以用 `yomi relay --setup` 在终端里一步步设置到配对完成。
- QQ 扫码：`--setup` 的第 3 步默认在终端里画一个二维码，用手机 QQ 扫码、选择机器人，就拿到它的 AppID 和 AppSecret。扫码页会把接入方显示为「第三方机器人」，那就是 yomi。二维码来自腾讯的扫码 SDK `@tencent-connect/qqbot-connector`（npm 上的许可证字段是 `UNLICENSED`，闭源），它是 yomi 唯一不开源的依赖，只在一个单独的子进程里运行：yomi 不把 Yomi 的设置和登录信息交给它，它的输出也不接终端，扫码一结束就被结束。这不是沙箱，子进程仍以你的系统用户身份运行；不想运行它的话，用 `--set-app` 手动保存。手动输入一直可用：按 `m`，或者扫码失败、超时时自动改为手动输入。见 [docs/relay-qq.md](docs/relay-qq.md)。
- 查看：`yomi relay --list` 列出每个 bot 的通道、角色、主人和状态，以及后台服务是否在运行。
- 换绑：`yomi relay --bot <名字> --character <ID>`；重新设置凭证或重新登录：`yomi relay --bot <名字> --set-token`（QQ `--set-app`，微信 `--login`）。
- 删除：`yomi relay --forget --bot <名字>`；全部：`yomi relay --forget --all`。
- 运行：`yomi relay` 在一个进程里运行全部 bot，共用一次 Yomi 登录、一条长连接和一份花费记录（`--max-spend` 是共用的上限）；`--channel` 或 `--bot a,b` 只运行一部分。
- 后台服务：`yomi relay --install-service` 每个 Yomi 账号和环境只装一个，运行全部 bot，并替换旧版按通道分开的服务；`--service-status` 显示它和每个 bot 的状态，`--uninstall-service` 删除它。服务运行时添加、重新登录、换绑、删除或配对 bot，命令会先停止服务，在终端里完成改动（包括扫码和配对），再重新启动服务，这期间所有 bot 都离线，通常一分钟左右。
- 微信：一个微信号只有一个 ClawBot，它的 bot 固定一个角色；想和别的角色聊天，用 `yomi relay --bot <名字> --character <ID>` 换绑（后台服务会先停止，换绑后再重新启动）。一台电脑上的几个微信 bot 要用不同的微信号扫码，这一点还没有在真实的微信账号上验证，见 [docs/relay-wechat.md](docs/relay-wechat.md)。

合规提示、扣费上限、年龄与分级拦截、限流这些规则应由服务端对所有渠道统一执行，relay 只做适配。服务端通过 `relay/get_policy` 声明它已经支持哪些能力；没有声明的能力 relay 不会假定支持（只用免费额度时不发送、AI 提示由 relay 自己显示），默认不设上限的转发不受影响。

## 代码结构

| 路径            | 内容                                                                                                                                                                                                                                                                 |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/cli.ts`    | 参数解析、帮助、错误输出                                                                                                                                                                                                                                             |
| `src/commands/` | 各命令（login/logout/whoami、create、preview、voices/tags/init/check、image、video、persona、relay）                                                                                                                                                                 |
| `src/core/`     | 环境、签名请求客户端 `api.ts`（签名方式与 Yomi 网页端相同）、i64 JSON、凭证存储、本地状态（多个进程共用，加锁写入）、脱敏、终端交互                                                                                                                                  |
| `src/auth/`     | 回环回调、浏览器授权与 PKCE、授权码换会话（旧版授权页的 Firebase token 兜底）                                                                                                                                                                                        |
| `src/ugc/`      | 角色文件解析与规则、图片检查与上传审核、声音/标签目录、创建、预演                                                                                                                                                                                                    |
| `src/im/`       | 长连接：packet / Thrift 编解码（与 Yomi 客户端的长连接编码一致），预演与 relay 共用的连接（重连、补偿、去重）                                                                                                                                                        |
| `src/chat/`     | 正式聊天接口（发消息、历史、补偿拉取、角色资料、价格、举报）                                                                                                                                                                                                         |
| `src/gen/`      | AI 生成：共用的价格与余额确认、拒绝与结果未知的判断、轮询和下载（`common.ts`）；角色图片（`ugcImage.ts`）、角色视频（`ugcVideo.ts`）、人设头像（`persona.ts`）、对话配图（`chatImage.ts`，relay 的 `/image`）；纯 JavaScript 的 JPEG / PNG 裁剪与编码（`raster.ts`） |
| `src/relay/`    | relay：与通道无关的核心（预算、策略、状态、配对、后台服务、`/image`），Telegram 的 Bot API 客户端与流式呈现；`channels/` 里是通道接口、注册表和各通道（Telegram、QQ、微信）                                                                                          |
| `src/mock/`     | mock 网关与授权页、mock Telegram Bot API、mock QQ 开放平台（含 WebSocket 网关）、mock 微信 iLink（含扫码登录）                                                                                                                                                       |
| `src/mock/gen/` | 生成接口的 mock：角色图片、角色视频、对话配图、人设头像（价格、扣费与退款、请求 ID 去重、结果未知的情形）                                                                                                                                                            |
| `test/`         | 单元测试与 mock 端到端测试                                                                                                                                                                                                                                           |

照 Yomi 客户端协议实现的文件（请求签名、长连接编解码）在文件头注明；服务端协议变动时需要同步。

## 暂不支持

- 群聊（Multi characters）创建与预演：第二步，接口为 `group_chat/*`；群聊绑定世界观也随之暂不支持。
- 给已有角色解绑世界观（服务端有单独的解绑接口，CLI 暂不支持）。
- 草稿箱、编辑已有角色（`update_ugc_character`）：已创建的角色不能在 CLI 里换封面、头像或视频，`yomi video` 的结果只在创建时提交。
- 上传自己的视频作为动态封面或介绍视频（只能用 `yomi video` 生成）。
- 预演语音播放。
