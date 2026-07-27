---
name: no-hmr-use-rebuild
description: Capix 开发验证流程 —— 不用热重载，改完打包 exe 让用户重启
metadata:
  type: feedback
---

用户不使用 `pnpm tauri dev` 热重载来验证 Capix 的改动。改完代码后打包 debug exe（`pnpm tauri build --debug --no-bundle`，需先 `export PATH="$HOME/.cargo/bin:$PATH"`），让用户重新打开 `src-tauri/target/debug/capix.exe` 验证。

**Why:** Svelte 5 的 `$state` 单例 store 在反复 HMR（一次会话里 Canvas.svelte 热更新了 20+ 次）后会出现状态错乱——例如颜色选择器绑定的 store 实例和 Canvas 读取的不再是同一个，表现为"改了前景色但画出来还是旧色"。代码本身没 bug，重启即恢复。用户明确说过不介意每次重启。

**How to apply:** 每次改完前端代码，打包 exe 前先 `taskkill //IM capix.exe //F`（旧进程占文件锁会导致 "os error 5 拒绝访问"），再 build。不要建议用户跑 dev 热重载模式。
