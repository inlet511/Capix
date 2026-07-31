$env:PATH = "$env:USERPROFILE\.cargo\bin;$env:PATH"
pnpm tauri build --debug --no-bundle
