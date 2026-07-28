# Capix

一个开源的简易版 Photoshop，操作贴近 Photoshop，注重编辑效率与流畅度。只提供基础图像编辑功能，追求好用的界面与顺手的操作。

## 特性

- **GPU 加速渲染**：基于 WebGL2 的图层合成，脏矩形按需重绘，大图不卡顿
- **图层系统**：增删、排序、显隐、锁定、不透明度、混合模式
- **画笔工具**：可调直径与硬度，边缘抗锯齿，线性光空间混合（软笔刷边缘不发黑）
- **文字工具**：点击即输入，自动撑大输入框，多文字块同时 pending，字体/字号实时预览，确认后烧入图层
- **选区工具**：矩形/椭圆框选、套索、魔棒、油漆桶，选区可羽化、反选、移动
- **移动/裁剪**：整层移动或选区内移动，画布裁剪
- **系统字体**：自动读取系统已安装字体，工具栏直接选用
- **文件支持**：打开 PNG/JPEG/WebP 作为图层，合成导出
- **AI 友好接口**：程序运行时开放本地 HTTP 控制服务，任何第三方程序或 AI 都能通过命令直接操控编辑器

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

# 打包 debug 可执行文件
pnpm tauri build --debug --no-bundle
# 产物：src-tauri/target/debug/capix.exe
```

## AI 控制接口

程序运行时监听 `http://127.0.0.1:8787`（仅本机回环，环境变量 `CAPIX_PORT` 可改端口）。

```bash
# 健康检查
curl http://127.0.0.1:8787/

# 列出所有可用命令及参数 schema（供 AI 自省）
curl -X POST http://127.0.0.1:8787/command \
  -H “Content-Type: application/json” \
  -d '{“command”:”list_commands”}'

# 画一条红色笔迹
curl -X POST http://127.0.0.1:8787/command \
  -H “Content-Type: application/json” \
  -d '{“command”:”brush_stroke”,”args”:{“points”:[{“x”:200,”y”:200},{“x”:600,”y”:500}],”color”:”#ff0000”,”size”:40}}'

# 文字工具：在 (300, 200) 处输入文字并确认
curl -X POST http://127.0.0.1:8787/command \
  -H “Content-Type: application/json” \
  -d '{“command”:”text_begin”,”args”:{“x”:300,”y”:200}}'
curl -X POST http://127.0.0.1:8787/command \
  -H “Content-Type: application/json” \
  -d '{“command”:”text_set”,”args”:{“value”:”Hello”}}'
curl -X POST http://127.0.0.1:8787/command \
  -H “Content-Type: application/json” \
  -d '{“command”:”text_confirm”}'
```

所有 UI 操作与 AI 命令共用同一套底层实现——界面能做的，AI 都能做，且效果一致。

> 安全提示：控制服务仅绑定 `127.0.0.1`，外部机器无法访问；但本机任何进程均可无认证调用并操作/导出图像。这是为”让 AI 控制”刻意开放的设计。

## 许可

MIT
