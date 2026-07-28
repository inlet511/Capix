---
name: build-gotchas
description: Capix 构建的两个坑 —— pnpm 非交互 CI 标志、Tauri 目录改名后的陈旧缓存
metadata:
  type: project
---

打包时踩过两个坑，都与我的代码无关，属于环境/缓存问题：

**1. pnpm 在无 TTY 下拒绝重建 node_modules**：`pnpm build` / `pnpm tauri build` 会触发依赖检查，若要重建 `node_modules` 会因 `ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY` 中止。解决：命令前加 `CI=true`（如 `CI=true pnpm tauri build --debug --no-bundle`）。

**2. Tauri codegen 缓存里烙着旧绝对路径**：项目本地目录曾是 `C:\Dev\SimplePS`，现为 `C:\Dev\Capix`。`src-tauri/target/debug/build` 里的 tauri codegen 缓存仍指向旧路径，报 `failed to read plugin permissions: ...\SimplePS\...app_hide.toml (os error 3)`。解决：`rm -rf src-tauri/target/debug/build` 后重新编译即可（只清 build 脚本产物，不必全量 clean）。

验证流程仍见 [[no-hmr-use-rebuild]]。运行时用 AI HTTP 接口（[[ai-control-api]]）驱动命令 + 导出 PNG 用 PIL 抽样像素，是验证像素级功能（如选区限制、羽化渐变）最省事的方式。
