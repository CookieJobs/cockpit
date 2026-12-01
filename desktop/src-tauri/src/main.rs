//! Cockpit 桌面壳（Tauri 2）。
//!
//! 壳只做四件事，业务全部留在 FastAPI / Next 静态产物里：
//! 1. 启动前确认 `http://127.0.0.1:<port>/api/health`；没起就用 `<repo_root>/scripts/desktop-backend.sh`
//!    拉起单端口生产模式后端，并轮询到就绪后再 show 主窗口（避免白屏）。
//! 2. 托盘：打开 Cockpit / 待认领 N（每 30s 轮询）/ 随手记 / 退出。
//! 3. 全局热键 CmdOrCtrl+Shift+Space 切换随手记小窗。
//! 4. 随手记小窗失焦自动 hide、关闭只 hide；退出时只 kill 自己拉起的后端进程。

use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::Mutex,
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use serde::Deserialize;
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::TrayIconBuilder,
    AppHandle, Manager, RunEvent, Url, WindowEvent, Wry,
};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

/// 与 tauri.conf.json 里两个窗口的初始 URL 端口一致；backend.json 端口不同时由 Rust 侧 navigate 纠正。
const CONFIG_PORT: u16 = 7852;
const MAIN_LABEL: &str = "main";
const QUICK_LABEL: &str = "quick";
const TRAY_ID: &str = "cockpit-tray";
const HOTKEY: &str = "CmdOrCtrl+Shift+Space";

// ---------------------------------------------------------------------------
// backend.json
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, Deserialize)]
struct BackendConfig {
    repo_root: String,
    script: String,
    port: u16,
}

impl BackendConfig {
    fn base_url(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }

    fn script_path(&self) -> PathBuf {
        Path::new(&self.repo_root).join(&self.script)
    }

    fn log_path(&self) -> PathBuf {
        Path::new(&self.repo_root)
            .join(".workbuddy")
            .join("desktop-backend.log")
    }
}

/// 读取顺序：打包后的 Resources/backend.json → 源码旁的 src-tauri/backend.json → 编译期内嵌。
fn load_config(app: &AppHandle) -> BackendConfig {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(resource_dir) = app.path().resource_dir() {
        candidates.push(resource_dir.join("backend.json"));
    }
    candidates.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("backend.json"));

    for path in candidates {
        let Ok(raw) = fs::read_to_string(&path) else {
            continue;
        };
        match serde_json::from_str::<BackendConfig>(&raw) {
            Ok(cfg) => {
                println!("[cockpit-desktop] backend.json <- {}", path.display());
                return cfg;
            }
            Err(err) => eprintln!(
                "[cockpit-desktop] backend.json 解析失败 {}: {err}",
                path.display()
            ),
        }
    }

    eprintln!("[cockpit-desktop] backend.json 未找到，使用编译期内嵌配置");
    serde_json::from_str(include_str!("../backend.json")).expect("内嵌 backend.json 不合法")
}

// ---------------------------------------------------------------------------
// 管理的运行时状态
// ---------------------------------------------------------------------------

/// 壳自己拉起的后端子进程。为 None 表示后端原本就在跑（或尚未拉起），退出时绝不 kill 别人的进程。
struct BackendProcess(Mutex<Option<Child>>);

/// 托盘「待认领 N」菜单项，后台轮询线程需要更新它的文案。
struct PendingItem(MenuItem<Wry>);

// ---------------------------------------------------------------------------
// HTTP（ureq，同步实现，后台线程里跑，不阻塞 UI 事件循环）
// ---------------------------------------------------------------------------

fn health_ok(port: u16) -> bool {
    let agent = ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(1))
        .build();
    agent
        .get(&format!("http://127.0.0.1:{port}/api/health"))
        .call()
        .map(|resp| resp.status() == 200)
        .unwrap_or(false)
}

fn pending_count(port: u16) -> Option<usize> {
    let agent = ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(3))
        .build();
    let resp = agent
        .get(&format!(
            "http://127.0.0.1:{port}/api/candidates?status=pending"
        ))
        .call()
        .ok()?;
    let value: serde_json::Value = resp.into_json().ok()?;
    value.as_array().map(Vec::len)
}

// ---------------------------------------------------------------------------
// 后端进程
// ---------------------------------------------------------------------------

fn timestamp() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn spawn_backend(cfg: &BackendConfig) -> std::io::Result<Child> {
    let log_path = cfg.log_path();
    if let Some(parent) = log_path.parent() {
        fs::create_dir_all(parent)?;
    }
    let mut log = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_path)?;
    writeln!(
        log,
        "\n===== ts={} launching backend: bash {} {} =====",
        timestamp(),
        cfg.script_path().display(),
        cfg.port
    )?;
    log.flush()?;

    let stdout = log.try_clone()?;
    let stderr = log.try_clone()?;

    // 显式用 bash 执行，避免脚本可执行位/文件系统 noexec 之类的问题。
    Command::new("bash")
        .arg(cfg.script_path())
        .arg(cfg.port.to_string())
        .current_dir(&cfg.repo_root)
        .stdin(Stdio::null())
        .stdout(Stdio::from(stdout))
        .stderr(Stdio::from(stderr))
        .spawn()
}

fn store_child(app: &AppHandle, child: Child) {
    if let Some(state) = app.try_state::<BackendProcess>() {
        if let Ok(mut guard) = state.0.lock() {
            *guard = Some(child);
        }
    }
}

fn kill_backend(app: &AppHandle) {
    let Some(state) = app.try_state::<BackendProcess>() else {
        return;
    };
    let Ok(mut guard) = state.0.lock() else {
        return;
    };
    if let Some(mut child) = guard.take() {
        println!(
            "[cockpit-desktop] killing backend child pid={} (only because we spawned it)",
            child.id()
        );
        let _ = child.kill();
        let _ = child.wait();
    }
}

// ---------------------------------------------------------------------------
// 窗口操作（统一走主线程，避免在后台线程直接碰窗口）
// ---------------------------------------------------------------------------

fn navigate(app: &AppHandle, label: &str, url: &str) {
    let handle = app.clone();
    let label = label.to_string();
    let url = url.to_string();
    let _ = app.run_on_main_thread(move || {
        let Some(window) = handle.get_webview_window(&label) else {
            eprintln!("[cockpit-desktop] window `{label}` not found for navigate");
            return;
        };
        match Url::parse(&url) {
            Ok(parsed) => {
                if let Err(err) = window.navigate(parsed) {
                    eprintln!("[cockpit-desktop] navigate `{label}` -> {url} failed: {err}");
                }
            }
            Err(err) => eprintln!("[cockpit-desktop] invalid url {url}: {err}"),
        }
    });
}

fn show_window(app: &AppHandle, label: &str) {
    let handle = app.clone();
    let label = label.to_string();
    let _ = app.run_on_main_thread(move || {
        let _ = handle.show(); // macOS：把 App 从后台/隐藏状态拉回来
        if let Some(window) = handle.get_webview_window(&label) {
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
        }
    });
}

fn toggle_quick(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let Some(window) = handle.get_webview_window(QUICK_LABEL) else {
            return;
        };
        if window.is_visible().unwrap_or(false) {
            let _ = window.hide();
        } else {
            let _ = handle.show();
            let _ = window.show();
            let _ = window.set_focus();
        }
    });
}

/// 启动失败时把错误写进本地 fallback 页并 show 主窗口（fallback 页无需后端即可渲染）。
fn report_error(app: &AppHandle, plain: &str, html: &str) {
    eprintln!("[cockpit-desktop] FATAL: {plain}");

    let app_handle = app.clone();
    let html = html.to_string();
    let _ = app.run_on_main_thread(move || {
        let _ = app_handle.show();
        if let Some(window) = app_handle.get_webview_window(MAIN_LABEL) {
            let message = serde_json::to_string(&html).unwrap_or_else(|_| "\"启动失败\"".into());
            // fallback 页可能还没 load 完，轮询等它挂上 __cockpitSetError。
            let js = format!(
                r#"(function() {{
                    var tries = 0;
                    var timer = setInterval(function() {{
                        if (window.__cockpitSetError) {{
                            clearInterval(timer);
                            window.__cockpitSetError({message});
                        }} else if (++tries > 60) {{
                            clearInterval(timer);
                        }}
                    }}, 50);
                }})();"#
            );
            let _ = window.eval(&js);
            let _ = window.show();
            let _ = window.set_focus();
        }
    });

    // 非阻塞系统通知：用户收起窗口也能看到。
    let _ = Command::new("osascript")
        .args([
            "-e",
            "display notification \"本地后端启动失败，详见 .workbuddy/desktop-backend.log\" with title \"Cockpit\"",
        ])
        .status();
}

// ---------------------------------------------------------------------------
// 启动引导：确认 / 拉起后端 → navigate → show 主窗口
// ---------------------------------------------------------------------------

fn boot(app: AppHandle, cfg: BackendConfig) {
    println!(
        "[cockpit-desktop] boot: repo_root={} script={} port={}",
        cfg.repo_root,
        cfg.script_path().display(),
        cfg.port
    );

    let already_up = health_ok(cfg.port);
    let mut owned = false;

    if already_up {
        println!(
            "[cockpit-desktop] backend already healthy on {}, not spawning (and will not kill it)",
            cfg.port
        );
    } else {
        println!("[cockpit-desktop] backend down, spawning desktop-backend.sh ...");
        match spawn_backend(&cfg) {
            Ok(child) => {
                owned = true;
                println!("[cockpit-desktop] spawned backend pid={}", child.id());
                store_child(&app, child);
            }
            Err(err) => {
                report_error(
                    &app,
                    &format!("无法启动 {}: {err}", cfg.script_path().display()),
                    &format!(
                        "无法执行本地后端脚本：<br/><code>{}</code><br/>错误：{}<br/>详见 <code>.workbuddy/desktop-backend.log</code>",
                        cfg.script_path().display(),
                        html_escape(&err.to_string())
                    ),
                );
                return;
            }
        }

        println!("[cockpit-desktop] waiting for /api/health (up to 30s, every 500ms) ...");
        let deadline = Instant::now() + Duration::from_secs(30);
        let mut ready = false;
        while Instant::now() < deadline {
            if health_ok(cfg.port) {
                ready = true;
                break;
            }
            thread::sleep(Duration::from_millis(500));
        }

        if !ready {
            kill_backend(&app);
            report_error(
                &app,
                "backend did not become healthy within 30s",
                "本地后端在 30 秒内没有就绪。<br/>若这是第一次从「程序坞 / 访达」启动，请先在弹窗里允许 Cockpit 访问「文稿」文件夹<br/>（系统设置 → 隐私与安全性 → 文件与文件夹 → Cockpit）。<br/>仍失败请检查 <code>.workbuddy/desktop-backend.log</code> 后重启 Cockpit。",
            );
            return;
        }
        println!("[cockpit-desktop] backend ready after polling");
    }

    // 后端已就绪：把两个窗口导航到真实页面（初始加载的是本地 fallback 页）。
    let base = cfg.base_url();
    navigate(&app, MAIN_LABEL, &format!("{base}/"));
    navigate(&app, QUICK_LABEL, &format!("{base}/quick"));

    // 等页面 load 完再 show，避免白屏；我们拉起的后端通常首屏还需编译/挂载，多等一点。
    thread::sleep(Duration::from_millis(if owned { 900 } else { 400 }));
    show_window(&app, MAIN_LABEL);
    println!("[cockpit-desktop] main window shown: {base}/");

    start_pending_poller(app.clone(), cfg.clone());

    #[cfg(debug_assertions)]
    maybe_selftest(&app);
}

/// 仅 debug 构建的自检：验证「切换随手记窗口 / 失焦收起 / 退出清理」三条交互路径。
/// 用法：`COCKPIT_DESKTOP_SELFTEST=1`（加 `exit` 则自检完直接走退出清理）。
/// release 构建里这段代码不存在，热键行为本身不变（调用的就是同一个 toggle_quick）。
#[cfg(debug_assertions)]
fn selftest_log(msg: &str) {
    println!("[cockpit-desktop][selftest] {msg}");
    if let Ok(mut file) = OpenOptions::new()
        .create(true)
        .append(true)
        .open("/tmp/cockpit-desktop-selftest.log")
    {
        let _ = writeln!(file, "{msg}");
    }
}

#[cfg(debug_assertions)]
fn maybe_selftest(app: &AppHandle) {
    let Ok(mode) = std::env::var("COCKPIT_DESKTOP_SELFTEST") else {
        return;
    };
    selftest_log(&format!("enabled, mode={mode}"));
    let app = app.clone();
    thread::spawn(move || {
        let state = |a: &AppHandle| -> String {
            let q = a.get_webview_window(QUICK_LABEL);
            let m = a.get_webview_window(MAIN_LABEL);
            format!(
                "quick(visible={:?}, focused={:?}) main(visible={:?}, focused={:?})",
                q.as_ref().and_then(|w| w.is_visible().ok()),
                q.as_ref().and_then(|w| w.is_focused().ok()),
                m.as_ref().and_then(|w| w.is_visible().ok()),
                m.as_ref().and_then(|w| w.is_focused().ok()),
            )
        };
        thread::sleep(Duration::from_millis(1200));
        selftest_log(&format!("before toggle: {}", state(&app)));

        toggle_quick(&app); // 与全局热键回调完全相同的函数
        thread::sleep(Duration::from_millis(1200));
        selftest_log(&format!("after toggle: {}", state(&app)));

        show_window(&app, MAIN_LABEL); // 主窗口拿回焦点 -> quick 失焦自动隐藏
        thread::sleep(Duration::from_millis(1200));
        selftest_log(&format!("after focusing main: {}", state(&app)));

        if mode.contains("exit") {
            selftest_log("invoking the exact tray-quit path");
            quit_app(&app);
        }
    });
}

fn owns_live_child(app: &AppHandle) -> bool {
    let Some(state) = app.try_state::<BackendProcess>() else {
        return false;
    };
    let Ok(mut guard) = state.0.lock() else {
        return false;
    };
    match guard.as_mut() {
        Some(child) => match child.try_wait() {
            Ok(None) => true,
            _ => {
                // 自己拉起的进程已经退出：清掉句柄，允许重新拉起
                *guard = None;
                false
            }
        },
        None => false,
    }
}

/// 2026-12-01: 后端掉线自愈。
///
/// 场景：启动时 7852 上已经有一个后端（比如用户自己 `make app` 起的，或者上一个
/// 实例还没退干净），壳会"借用"它、不 spawn 也不负责 kill。随后那个进程退出，
/// 壳就永久指向一个死端口 —— 窗口白屏，托盘 count 也不再更新。
/// 这里在轮询发现后端不可达时补拉一次，并把两个窗口重新导航过去。
fn recover_backend(app: &AppHandle, cfg: &BackendConfig) -> bool {
    if health_ok(cfg.port) {
        return true;
    }
    if owns_live_child(app) {
        return false; // 是我们拉起的、还在启动中，别重复 spawn
    }
    println!("[cockpit-desktop] backend unreachable, restarting ...");
    match spawn_backend(cfg) {
        Ok(child) => {
            println!("[cockpit-desktop] respawned backend pid={}", child.id());
            store_child(app, child);
        }
        Err(err) => {
            eprintln!("[cockpit-desktop] respawn failed: {err}");
            return false;
        }
    }
    let deadline = Instant::now() + Duration::from_secs(20);
    while Instant::now() < deadline {
        if health_ok(cfg.port) {
            return true;
        }
        thread::sleep(Duration::from_millis(500));
    }
    false
}

fn start_pending_poller(app: AppHandle, cfg: BackendConfig) {
    thread::spawn(move || {
        let mut first = true;
        loop {
            thread::sleep(if first {
                Duration::from_secs(3)
            } else {
                Duration::from_secs(30)
            });
            first = false;

            let Some(count) = pending_count(cfg.port) else {
                if recover_backend(&app, &cfg) {
                    let base = cfg.base_url();
                    navigate(&app, MAIN_LABEL, &format!("{base}/"));
                    navigate(&app, QUICK_LABEL, &format!("{base}/quick"));
                    println!("[cockpit-desktop] backend recovered, windows reloaded");
                }
                continue;
            };
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || {
                if let Some(state) = handle.try_state::<PendingItem>() {
                    let _ = state.0.set_text(format!("待认领 {count}"));
                    println!("[cockpit-desktop] tray pending count updated -> {count}");
                }
            });
        }
    });
}

fn html_escape(input: &str) -> String {
    input
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

// ---------------------------------------------------------------------------
// 托盘
// ---------------------------------------------------------------------------

fn quit_app(app: &AppHandle) {
    println!("[cockpit-desktop] quit requested -> kill owned backend + exit");
    kill_backend(app);
    app.exit(0);
}

fn setup_tray(app: &mut tauri::App) -> tauri::Result<()> {
    let show_item = MenuItem::with_id(app, "show", "打开 Cockpit", true, None::<&str>)?;
    let pending_item = MenuItem::with_id(app, "pending", "待认领 0", false, None::<&str>)?;
    let quick_item = MenuItem::with_id(app, "quick", "随手记", true, Some(HOTKEY))?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[&show_item, &pending_item, &quick_item, &separator, &quit_item],
    )?;

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("Cockpit")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => show_window(app, MAIN_LABEL),
            "quick" => show_window(app, QUICK_LABEL),
            "quit" => quit_app(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let tauri::tray::TrayIconEvent::Click {
                button: tauri::tray::MouseButton::Left,
                button_state: tauri::tray::MouseButtonState::Up,
                ..
            } = event
            {
                show_window(tray.app_handle(), MAIN_LABEL);
            }
        });

    // 2026-12-01: 托盘用**模板图标**（纯黑 + alpha）。之前直接复用 App 图标，
    // 在浅色菜单栏下会变成一个黑块，很不原生。模板图由系统自动按明暗反色。
    let tray_icon = tauri::image::Image::from_bytes(include_bytes!("../icons/tray-template@2x.png"))?;
    builder = builder.icon(tray_icon).icon_as_template(true);

    let tray = builder.build(app)?;
    // 用状态持有托盘句柄，确保它跟 App 生命周期一致。
    app.manage(tray);
    println!("[cockpit-desktop] tray ready (id={TRAY_ID}, tooltip=Cockpit)");
    app.manage(PendingItem(pending_item));
    Ok(())
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------

fn main() {
    let builder = tauri::Builder::default()
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        toggle_quick(app);
                    }
                })
                .build(),
        )
        .setup(|app| {
            let handle = app.handle().clone();
            let cfg = load_config(&handle);
            app.manage(BackendProcess(Mutex::new(None)));
            setup_tray(app)?;

            // 端口若被 backend.json 改过，把两个窗口先挪到正确端口（随后 boot 还会再 navigate 一次到真实路径）。
            if cfg.port != CONFIG_PORT {
                navigate(&handle, MAIN_LABEL, &format!("{}/", cfg.base_url()));
                navigate(&handle, QUICK_LABEL, &format!("{}/quick", cfg.base_url()));
            }

            match app.global_shortcut().register(HOTKEY) {
                Ok(()) => println!("[cockpit-desktop] global shortcut registered: {HOTKEY}"),
                Err(err) => eprintln!(
                    "[cockpit-desktop] WARN: global shortcut {HOTKEY} register failed: {err} \
                     (可能被其他 App 占用；托盘「随手记」仍可用)"
                ),
            }

            let app_handle = app.handle().clone();
            thread::spawn(move || boot(app_handle, cfg));
            Ok(())
        })
        .on_window_event(|window, event| match event {
            // 主窗口 / 随手记关闭 = 隐藏，进程继续驻留托盘；真正退出走托盘「退出」或 Cmd+Q。
            WindowEvent::CloseRequested { api, .. }
                if window.label() == MAIN_LABEL || window.label() == QUICK_LABEL =>
            {
                println!(
                    "[cockpit-desktop] window `{}` close requested -> hide",
                    window.label()
                );
                api.prevent_close();
                let _ = window.hide();
            }
            // 随手记失焦自动收起。
            WindowEvent::Focused(false) if window.label() == QUICK_LABEL => {
                println!("[cockpit-desktop] quick window lost focus -> hide");
                let _ = window.hide();
            }
            _ => {}
        });

    let app = builder
        .build(tauri::generate_context!())
        .expect("failed to build Cockpit desktop app");

    app.run(|app_handle, event| match event {
        // 退出时只 kill 我们自己拉起的后端；启动时 health 已通的进程绝不碰。
        RunEvent::Exit => {
            println!("[cockpit-desktop] exiting (RunEvent::Exit)");
            kill_backend(app_handle);
        }
        // 点 Dock 图标 / 重新激活时，恢复主窗口。
        RunEvent::Reopen { .. } => show_window(app_handle, MAIN_LABEL),
        _ => {}
    });
}