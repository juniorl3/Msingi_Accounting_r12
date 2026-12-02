mod backup;
mod fiscal;
mod fiscal_rules;
mod printer;
mod sqlitedb;
mod txgate;

use std::path::PathBuf;
use tauri::Manager;

fn backups_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let docs = app.path().document_dir().map_err(|e| e.to_string())?;
    Ok(docs.join("Msingi Backups"))
}

/// Creates (if needed) and returns the folder where backups are saved.
#[tauri::command]
fn prepare_backup_dir(app: tauri::AppHandle) -> Result<String, String> {
    backup::ensure_dir(&backups_dir(&app)?)
}

/// Lists saved backups as (file name, size in bytes, modified unix seconds), newest first.
#[tauri::command]
fn list_backups(app: tauri::AppHandle) -> Result<Vec<(String, u64, u64)>, String> {
    backup::list_backups(&backups_dir(&app)?)
}

/// Validates a backup and stages it; it is applied the next time the app starts.
#[tauri::command]
fn stage_restore(app: tauri::AppHandle, name: String, db_dir: String) -> Result<(), String> {
    backup::stage_restore(&backups_dir(&app)?, &name, &PathBuf::from(db_dir))
}

/// Sends raw ESC/POS bytes (receipt, slip or cash-drawer pulse) to a printer.
/// `mode` is "network" (target = IP address or name, port = usually 9100) or "queue" (target = print queue name).
/// These are async so a slow or switched-off printer never freezes the till screen.
#[tauri::command]
async fn print_raw(mode: String, target: String, port: u16, data: Vec<u8>) -> Result<(), String> {
    match mode.as_str() {
        "network" => printer::send_network(&target, port, &data, 4000),
        "queue" => printer::send_queue(&target, &data),
        _ => Err("Choose how to reach the printer in the printer settings.".to_string()),
    }
}

/// Is the printer reachable right now? `mode` is "network" or "queue". Sends nothing to the printer.
#[tauri::command]
async fn check_printer(mode: String, target: String, port: u16) -> Result<(), String> {
    match mode.as_str() {
        "network" => printer::check_network(&target, port, 2500),
        "queue" => printer::check_queue(&target),
        _ => Err("Choose how to reach the printer in the printer settings.".to_string()),
    }
}

/// Print queues installed on this computer (Mac/Linux), for the printer settings drop-down.
#[tauri::command]
async fn list_print_queues() -> Result<Vec<String>, String> {
    printer::list_queues()
}

/// Keeps only the newest `keep` automatic backups. Returns how many were deleted.
#[tauri::command]
fn prune_auto_backups(app: tauri::AppHandle, keep: usize) -> Result<usize, String> {
    backup::prune_auto(&backups_dir(&app)?, keep.clamp(3, 365))
}

/// Opens the backup folder in Finder.
#[tauri::command]
fn open_backup_folder(app: tauri::AppHandle) -> Result<(), String> {
    let dir = backups_dir(&app)?;
    backup::ensure_dir(&dir)?;
    #[cfg(target_os = "macos")]
    let opener = "open";
    #[cfg(target_os = "windows")]
    let opener = "explorer";
    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    let opener = "xdg-open";
    std::process::Command::new(opener)
        .arg(&dir)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Could not open the folder: {e}"))
}

#[tauri::command]
fn quit_app(app: tauri::AppHandle) {
    app.exit(0);
}

// ---- the database: one connection owned by Rust (see txgate.rs and sqlitedb.rs) ----

/// Runs blocking database work off the UI thread.
async fn blocking<T: Send + 'static>(job: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(job).await.map_err(|e| format!("The database task stopped unexpectedly: {e}"))?
}

#[tauri::command]
async fn db_execute(db: tauri::State<'_, sqlitedb::Db>, sql: String, params: Vec<serde_json::Value>, tx: Option<u64>) -> Result<serde_json::Value, String> {
    let db = db.inner().clone();
    blocking(move || {
        let (changed, id) = db.with(tx, |b| sqlitedb::execute(b, &sql, &params))?;
        Ok(sqlitedb::exec_json(changed, id))
    })
    .await
}

#[tauri::command]
async fn db_select(db: tauri::State<'_, sqlitedb::Db>, sql: String, params: Vec<serde_json::Value>, tx: Option<u64>) -> Result<serde_json::Value, String> {
    let db = db.inner().clone();
    blocking(move || db.with(tx, |b| sqlitedb::select(b, &sql, &params))).await
}

/// Starts a write transaction (BEGIN IMMEDIATE) and returns its number. Every statement of the transaction carries that number.
#[tauri::command]
async fn db_begin(db: tauri::State<'_, sqlitedb::Db>) -> Result<u64, String> {
    let db = db.inner().clone();
    blocking(move || db.begin()).await
}

#[tauri::command]
async fn db_commit(db: tauri::State<'_, sqlitedb::Db>, tx: u64) -> Result<(), String> {
    let db = db.inner().clone();
    blocking(move || db.commit(tx)).await
}

/// Always succeeds in leaving the transaction closed: if SQLite cannot roll back, the connection is discarded, which rolls back too.
#[tauri::command]
async fn db_rollback(db: tauri::State<'_, sqlitedb::Db>, tx: u64) -> Result<(), String> {
    let db = db.inner().clone();
    blocking(move || {
        db.rollback(tx);
        Ok(())
    })
    .await
}

/// For the health page. Reports what the gate knows without waiting; looks inside SQLite only when the connection is free.
#[tauri::command]
async fn db_status(db: tauri::State<'_, sqlitedb::Db>) -> Result<serde_json::Value, String> {
    let db = db.inner().clone();
    blocking(move || {
        let st = db.status();
        let mut m = serde_json::Map::new();
        let num = |n: u64| serde_json::Value::Number(serde_json::Number::from(n));
        m.insert("connections".into(), num(1));
        m.insert("inspected".into(), serde_json::Value::Bool(st.inspected));
        m.insert("openTransaction".into(), serde_json::Value::Bool(st.open_tx.is_some()));
        m.insert("openTransactionAgeMs".into(), st.open_tx_age_ms.map(|v| num(v as u64)).unwrap_or(serde_json::Value::Null));
        m.insert("forcedRollbacks".into(), num(st.forced_rollbacks));
        m.insert("rollbackFailures".into(), num(st.rollback_failures));
        m.insert("commitFailures".into(), num(st.commit_failures));
        // Only look inside SQLite when nothing is running or open: the health check must never queue behind a stuck save.
        if st.inspected && st.open_tx.is_none() {
            let (mode, checks, opened) = db.with(None, sqlitedb::deep_status)?;
            m.insert("journalMode".into(), serde_json::Value::String(mode));
            m.insert("quickCheck".into(), serde_json::Value::Array(checks.into_iter().map(serde_json::Value::String).collect()));
            m.insert("opened".into(), num(opened));
        }
        Ok(serde_json::Value::Object(m))
    })
    .await
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    // Only one Msingi may run at a time: two copies fight over the same database file and one of them
    // gets "database is busy". A second launch just brings the first window to the front.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
        }
    }));
    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .setup(|app| {
            // Apply a staged restore before the database is opened. The pending file sits beside
            // the live database, so check the folders the SQL plugin could be using.
            let mut dirs: Vec<PathBuf> = Vec::new();
            for found in [
                app.path().app_config_dir(),
                app.path().app_data_dir(),
                app.path().app_local_data_dir(),
            ] {
                if let Ok(d) = found {
                    if !dirs.contains(&d) {
                        dirs.push(d);
                    }
                }
            }
            for dir in &dirs {
                match backup::apply_pending_restore(dir) {
                    Ok(Some(message)) => eprintln!("{message}"),
                    Ok(None) => {}
                    Err(error) => eprintln!("Restore problem: {error}"),
                }
            }
            // The one database connection. It opens lazily on the first statement, after any pending restore above.
            let db_dir = backup::choose_db_dir(&dirs).ok_or("Could not find a folder for the Msingi database.")?;
            app.manage(sqlitedb::new_db(db_dir.join(backup::DB_FILE)));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            prepare_backup_dir,
            list_backups,
            stage_restore,
            open_backup_folder,
            quit_app,
            prune_auto_backups,
            print_raw,
            list_print_queues,
            check_printer,
            db_execute,
            db_select,
            db_begin,
            db_commit,
            db_rollback,
            db_status,
            fiscal::fiscal_key_status,
            fiscal::fiscal_key_save,
            fiscal::fiscal_key_clear,
            fiscal::fiscal_http
        ])
        .run(tauri::generate_context!())
        .expect("error while running Msingi Accounting");
}
