# Capix

开源简易版 Photoshop。Tauri 2 + Svelte 5 + WebGL2 + Rust。

## 项目记忆

本项目的开发记忆同步在 `.claude/memory/` 目录下，随 git 提交，方便在多台电脑间延续工作。
开始工作前请先阅读 `.claude/memory/MEMORY.md` 索引及其指向的记忆文件（项目总览、AI 接口架构、开发验证流程等）。
产生新的、值得长期保留的项目结论时，写入该目录并更新 `MEMORY.md` 索引。

## 常用命令

- 安装依赖：`pnpm install`
- 前端构建：`pnpm build`
- 打包 debug exe：`export PATH="$HOME/.cargo/bin:$PATH" && pnpm tauri build --debug --no-bundle`
  产物在 `src-tauri/target/debug/capix.exe`
- 不使用 `pnpm tauri dev` 热重载验证（原因见 memory）

## AI 控制接口

程序运行时在 `http://127.0.0.1:8787` 开本地 HTTP 服务。
`POST /command` body `{command, args}`，先调 `list_commands` 获取全部能力。详见 memory。
