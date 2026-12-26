# MyPencil：打开共享画布

## Windows x64 单文件

从源码构建时，先按下节准备 Node.js 和 pnpm，安装依赖后运行 `pnpm build:exe`。首次构建需要联网获取 Node.js 26.15.1 打包运行时。

双击 **`dist/MyPencil.exe`**，本机服务会启动并调用系统打开画布。无需安装 Node.js 或 pnpm。使用时保留服务窗口，按 Ctrl+C 停止。若浏览器没有自动打开，在浏览器中打开 `%LOCALAPPDATA%\MyPencil\open.html`。

EXE 默认监听 `127.0.0.1:4311`，数据保存在 `%LOCALAPPDATA%\MyPencil`，与源码版隔离。只复制 EXE 不会带走图稿。迁移设计可在原服务中导出 .fig，再导入新房间。

## 从源码运行

需要 Node.js 24.12 以上与 pnpm 12.4.1。在工作区根目录执行：

```sh
pnpm install --frozen-lockfile
pnpm dev
```

用本机浏览器打开根目录下的 **`.mypencil/open.html`**。主房间会在首次打开时生成两张可编辑的海报。已有构建时直接 `pnpm start`；修改前端或被前端引用的包后执行 `pnpm build`，刷新浏览器。修改服务端后重启进程。默认只监听 `127.0.0.1:4310`。

## 编辑、看稿和共享

- 滚轮缩放，空格拖动画布，Shift+1 适应全部，Shift+2 适应选区。选中左画板后按 Alt 指向右画板空白处，可见 48 px 间距。右栏「代码」可复制 CSS。
- 双击文字编辑。R 画矩形，O 画椭圆，P 点击落点、拖出曲线手柄、点首点闭合或 Enter 结束。Shift 多选同级形状进行布尔运算。属性面板可改旋转角、圆角、填充、描边、阴影或启用水平/垂直自动布局。
- 将画板转为组件，再创建实例。实例面板可覆盖直接子层的文字和填充。变量面板管理颜色。Ctrl+Z / Ctrl+Shift+Z 撤销、重做当前连接自己的编辑。
- 点击「分享」复制只读或编辑链接，另开一页即可协作；点头像选择跟随。看稿人可读、导出、发送临时状态，不可修改设计。链接授予对应房间的访问权，勿公开编辑链接或本地启动文件。
- 点击顶部文件名可导入 .fig、导出 .fig 或导出画布 PNG。**导入会替换当前房间全员的图稿并清空撤销历史**，请先导出备份。导入后编辑首个可见画布，原文件其他页面及资源随 .fig 回写保留，分享给看稿人前也应检查其中的内容。

## 不开浏览器使用 MCP

保持服务运行。将分享链接中 `#token=` 后的房间令牌放入客户端的私密配置。启动服务会自动生成本机入口，不需要浏览器保持在线。需要完全无人值守时，启动服务前由进程环境注入 `MYPENCIL_TOKEN`；这是跨房间密钥，不要给普通协作者使用。通过带管理员 Bearer 的 `GET /api/session?room=名称` 可以取得仅用于该房间的 editToken 和 viewToken。

| 入口 | 客户端配置 |
|---|---|
| Streamable HTTP | EXE 用 `http://127.0.0.1:4311/mcp`，源码版用 `http://127.0.0.1:4310/mcp`。请求头 `Authorization: Bearer <房间令牌>`、`X-Room: main`，Accept 支持 application/json 和 text/event-stream。POST 返回 JSON，不需要单独的 SSE 长连接。 |
| stdio | EXE 用 `MyPencil.exe` 的绝对路径，参数 `--stdio`；源码版用 `node`，参数为本项目 `packages/mcp/src/stdio.ts` 的绝对路径。客户端环境变量 `MYPENCIL_TOKEN` 设为房间令牌，`MYPENCIL_ROOM` 默认 main，`MYPENCIL_URL` 默认对应 HTTP 地址。标准输出只发协议消息。 |

若只需后台服务，运行 `MyPencil.exe --no-open`。另一个进程用 `--stdio` 连接它，不会再开数据库。

用 `get_document` 确认权限，再用 `create_node` 传入以下参数。工具会返回图层 ID，打开同一房间可见新图层，`get_nodes` 可按 ID 读回：

```json
{"node":{"type":"rect","name":"强调色","x":820,"y":20,"width":120,"height":80,"fill":"#FF6437","radius":12}}
```

18 个工具的参数以 `tools/list` 为准。跨节点操作用 `batch_edit`，批内引用新图层时明确提供 id。坐标相对父级；`measure` 按持久几何测量，自动布局后的视觉位置由 Web 的 Taffy 计算。除 `export_png` 外，工具均不需要浏览器。没有在线编辑端、渲染超时或图片缺失时，导图会报错而不返回空白图。

## 房间与存储

- 服务和 stdio 的 `MYPENCIL_ROOM` 均默认 main。服务端该值决定启动文件打开的房间，并不限制服务只能持有一个房间。名称为 1–64 位字母、数字、下划线或短横线；新名称对应空稿。令牌覆盖值要求 16–128 位相同字符集，使用随机值。
- `PORT` 修改端口，`MYPENCIL_DATA` 修改本地数据目录，源码版默认 `.mypencil`，EXE 默认 `%LOCALAPPDATA%\MyPencil`。这里含本机密钥、启动页和 SQLite 数据文件。停服后整体备份。更换密钥会使旧分享链接失效。不要启动多个进程同时写同一目录。
- 回环链接仅本机可用。跨设备需自行提供 HTTPS 反向代理，设置 `MYPENCIL_ORIGIN` 为该 HTTPS 源，保留 Host、Origin、WebSocket 升级与子协议头，并通过该域名打开后再分享。没有配置外部部署。
- 每个房间以 Yjs V2 差量同步。通过 SQLite WAL 写入压缩增量，累积 64 条后下次写入合并为快照。长期空闲且无连接的房间从内存释放。重连补差量并重发当前标签内未确认的操作；关闭标签不保留本地未确认队列。

## 代码入口与验证

| 工作区 | 主要入口与职责 |
|---|---|
| [scene-graph](../packages/scene-graph/src/index.ts) | 纯 TS 场景、批量校验、层级、矩阵、变量与实例解析、路径 |
| [fig](../packages/fig/src/index.ts) | Kiwi 解释器、.fig 与保留原件的双向投影；[定义来源](../packages/fig/NOTICE.md) |
| [collab](../packages/collab/src/index.ts) | 字段合并、树移动、V2、临时状态、每连接撤销与图片请求 |
| [renderer](../packages/renderer/src/index.ts) | CanvasKit 绘制、Taffy 布局、文字及图片缓存、PNG |
| [mcp](../packages/mcp/src/index.ts) | 两种传输与同一套工具，基于鉴权后的房间直接操作 |
| [server](../apps/server/src/server.ts) | Hono、WS、房间鉴权、原件和压缩增量存储 |
| [web](../apps/web/src/App.vue) | Vue 3 工作区、画布手势、图层与属性、跟随和分享 |

依次运行 `pnpm check`、`pnpm test`、`pnpm build`。在 Windows x64 上构建单文件后，运行 `pnpm test:exe` 验证独立启动、协作、MCP、文件读写和重启恢复。
