// 发布版在 Windows 上不弹控制台窗口
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::{webview::NewWindowResponse, Manager, Url, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_opener::OpenerExt;

/// 主窗口只允许停留在应用自己的页面，任何外部网址都交给系统浏览器。
fn is_app_url(url: &Url) -> bool {
    url.scheme() == "tauri"
        || url.host_str() == Some("tauri.localhost")
        || (cfg!(debug_assertions) && url.host_str() == Some("localhost"))
}

fn open_external(app: &tauri::AppHandle, url: &Url) {
    if matches!(url.scheme(), "http" | "https") {
        let _ = app.opener().open_url(url.as_str(), None::<&str>);
    }
}

fn main() {
    tauri::Builder::default()
        // 只开一个实例，避免两个窗口同时写同一份数据
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .setup(|app| {
            let (nav, popup) = (app.handle().clone(), app.handle().clone());
            WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
                .title("钥谱")
                .inner_size(1180.0, 780.0)
                .min_inner_size(400.0, 560.0)
                // 截屏、录屏和远程会议共享时，这个窗口显示为空白
                .content_protected(true)
                .on_navigation(move |url| {
                    let ok = is_app_url(url) || url.scheme() == "blob";
                    if !ok {
                        open_external(&nav, url);
                    }
                    ok
                })
                .on_new_window(move |url, _| {
                    open_external(&popup, &url);
                    NewWindowResponse::Deny
                })
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("启动失败");
}
