# Capix

一个开源的简易版 Photoshop，操作贴近 Photoshop，注重编辑效率与流畅度。只提供基础图像编辑功能，追求好用的界面与顺手的操作。

## 特性

- **GPU 加速渲染**：基于 WebGL2 的图层合成，脏矩形按需重绘，大图不卡顿
- **图层系统**：增删、排序、显隐、锁定、不透明度、混合模式；缩略图预览、右键重命名、Ctrl+点击载入图层像素为选区（半透明为部分选择）
- **图层样式**：投影、外发光、描边、颜色叠加，非破坏、可编辑、随存档保留
- **画笔工具**：可调直径、硬度与平滑度，线性光空间混合（软笔刷边缘不发黑），长笔画不卡顿
- **笔触平滑**：SAI 风格的 EMA 路径平滑，0–100% 可调，让手绘曲线更顺滑
- **笔触动态**：间距、位置/大小/角度/颜色/透明度抖动；可视化笔形选择器、笔触预设
- **文字工具**：点击即输入，多文字块同时 pending，字体/字号实时预览，确认后烧入图层
- **选区工具**：矩形/椭圆框选、套索、魔棒，选区可羽化、反选、移动
- **移动/裁剪**：整层移动或选区内移动，画布裁剪
- **颜色面板**：HSV 拾色、竖向 alpha 条、HEX/RGBA 格式切换（RGB 模式含 Alpha 通道输入）
- **面板停靠**：面板可自由拖拽停靠、分栏、浮动，布局持久化
- **系统字体**：自动读取系统已安装字体
- **文件支持**：打开 PNG/JPEG/WebP，导出合成图，存为保留图层的 `.capix`
- **AI 友好接口**：程序运行时开放本地 HTTP 控制服务，任何 AI 或第三方程序均可通过命令直接操控编辑器

## 技术栈

| 层 | 选型 |
|---|---|
| 桌面壳 | Tauri 2 |
| UI | Svelte 5 (runes) |
| 构建 | Vite 6 |
| 渲染 | WebGL2 |
| 后端 | Rust（image 编解码、文件 I/O、HTTP 控制服务、系统字体枚举） |

## 开发

前置：Node.js、pnpm、Rust（rustup）。

```bash
pnpm install

# 打包 debug 可执行文件（快速迭代用）
.\build-debug.ps1
# 产物：src-tauri/target/debug/capix.exe

# 打包 release 可执行文件
.\build-release.ps1
# 产物：src-tauri/target/release/capix.exe
```

## AI 控制接口

程序运行时监听 `http://127.0.0.1:8787`（仅本机回环，环境变量 `CAPIX_PORT` 可改端口）。

```bash
# 列出所有可用命令及参数 schema（供 AI 自省）
curl -X POST http://127.0.0.1:8787/command \
  -H “Content-Type: application/json” \
  -d '{“command”:”list_commands”}'

# 新建 1920×1080 文档
curl -X POST http://127.0.0.1:8787/command \
  -H “Content-Type: application/json” \
  -d '{“command”:”new_document”,”args”:{“width”:1920,”height”:1080}}'

# 画一条红色笔迹
curl -X POST http://127.0.0.1:8787/command \
  -H “Content-Type: application/json” \
  -d '{“command”:”brush_stroke”,”args”:{“points”:[{“x”:200,”y”:200},{“x”:600,”y”:500}],”color”:”#ff0000”,”size”:40}}'
```

所有 UI 操作与 AI 命令共用同一套底层实现——界面能做的，AI 都能做，且效果一致。

> 安全提示：控制服务仅绑定 `127.0.0.1`，外部机器无法访问；但本机任何进程均可无认证调用。这是为”让 AI 控制”刻意开放的设计。

## 许可

MIT
