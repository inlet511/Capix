fn main() {
    tauri_build::build();

    // Copy icon.ico next to the debug exe so set_window_icon_large can load it
    // at runtime via LoadImageW(LR_LOADFROMFILE).
    #[cfg(target_os = "windows")]
    {
        let manifest_dir = std::env::var("CARGO_MANIFEST_DIR").unwrap();
        let src = std::path::Path::new(&manifest_dir).join("icons").join("icon.ico");
        println!("cargo:rerun-if-changed=icons/icon.ico");

        // Target dir is three levels above OUT_DIR:
        //   OUT_DIR = <target>/<profile>/build/<pkg>-<hash>/out
        let out_dir  = std::env::var("OUT_DIR").unwrap();
        let target_dir = std::path::Path::new(&out_dir)
            .parent().unwrap()   // <pkg>-<hash>
            .parent().unwrap()   // build
            .parent().unwrap();  // <profile>  (e.g. target/debug)

        let dst_dir = target_dir.join("icons");
        let _ = std::fs::create_dir_all(&dst_dir);
        if src.exists() {
            let _ = std::fs::copy(&src, dst_dir.join("icon.ico"));
        }
    }
}
