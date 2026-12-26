# MyPencil

在浏览器中打开 `.fig`、看稿和协作编辑。所有标签页关闭后，AI 客户端仍可通过 MCP 读写同一个房间；重新打开画布就能看到修改。

## 在本机打开画布

准备 Node.js 24.12 或更高版本、pnpm 12.4.1。在项目根目录运行：

```sh
pnpm install --frozen-lockfile
pnpm dev
```

用浏览器打开项目下的 **`.mypencil/open.html`**。首次启动会生成两张可编辑的示例海报。点击「分享」，将只读链接在另一个标签页打开，再回到编辑页修改标题，即可看到两端同步。

默认服务只监听本机。启动页含编辑令牌，请勿公开。Windows x64 用户可在安装依赖后运行 `pnpm build:exe`，生成 `dist/MyPencil.exe`。

## 使用范围

- **看稿和编辑**：选层、测距、检查 CSS，编辑文字、形状、钢笔路径、布尔组合、组件和颜色变量。
- **实时协作**：Yjs 与 WebSocket 同步图层、选区和视口，SQLite 持久化房间。可分别分享看稿与编辑权限。
- **无头 MCP**：支持 stdio 和 Streamable HTTP。服务运行时即可读写图稿；PNG 导出需要在线编辑端渲染。

导入 `.fig` 会替换当前房间的图稿。建议先备份，再用副本尝试。当前可编辑首个可见画布，复杂矢量、富文本和多层填充可能与原稿有差异。

[使用指南与 MCP 配置](docs/project.md) · [术语表](CONTEXT.md)

## 许可

MyPencil 采用 [MIT + NO CLAUDE（MITNC-1.0）](LICENSE)。第 2 节明确排除 Anthropic, PBC 及条款所列的其他主体。

项目参考 [OpenPencil v0.19.0](https://github.com/open-pencil/open-pencil/tree/v0.19.0) 的架构；来自该项目的 Kiwi 格式定义沿用[原 MIT 许可](packages/fig/NOTICE.md)。
