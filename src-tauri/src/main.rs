// Prevents an extra console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod apps;
mod commands;
mod state;
mod suite;

use simple_budget_core::paths::AppPaths;

fn fatal(what: &str, e: impl std::fmt::Display) -> ! {
    eprintln!("simple-budget: {what}: {e}");
    std::process::exit(1);
}

fn main() {
    let paths =
        AppPaths::from_env().and_then(|p| p.ensure().map(|()| p)).unwrap_or_else(|e| fatal("cannot prepare application directories", e));
    let context = tauri::generate_context!();
    // Only release builds signed by release.yml carry `plugins.updater` (with the public key).
    let updater = context.config().plugins.0.contains_key("updater");
    // One Simple Budget at a time (one database, one link endpoint): opening a .simpleviz file while it runs hands
    // the file to the running one. Registered first, as the plugin requires.
    let mut builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            match commands::viz::simpleviz_arg(argv.into_iter().map(Into::into)) {
                Some(path) => commands::viz::opened(app, path),
                None => {
                    if let Some(w) = tauri::Manager::get_webview_window(app, "main") {
                        let _ = w.unminimize();
                        let _ = w.set_focus();
                    }
                }
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init());
    if updater {
        builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    }
    builder
        .manage(state::AppState::new(paths, updater))
        .manage(suite::Suite::default())
        .manage(commands::viz::Opened::default())
        .setup(|app| {
            suite::start(app.handle().clone());
            if let Some(path) = commands::viz::simpleviz_arg(std::env::args_os()) {
                commands::viz::opened(app.handle(), path);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::app_info,
            commands::set_config,
            commands::create_profile,
            commands::unlock,
            commands::lock,
            commands::set_password,
            commands::set_pin,
            commands::set_biometric,
            commands::new_recovery_code,
            commands::delete_profile,
            commands::reset_demo,
            commands::data::get_accounts,
            commands::data::get_categories,
            commands::data::get_merchants,
            commands::data::get_facts,
            commands::data::get_balances,
            commands::data::get_transactions,
            commands::data::get_tags,
            commands::data::get_recurring,
            commands::data::get_holdings,
            commands::data::get_inv_txns,
            commands::data::get_debt_terms,
            commands::data::get_notifications,
            commands::data::get_docs,
            commands::data::get_rules,
            commands::data::get_splits,
            commands::data::get_attachments,
            commands::data::save_doc,
            commands::data::viz_list,
            commands::data::viz_get,
            commands::data::viz_save,
            commands::data::viz_delete,
            commands::data::viz_history,
            commands::data::viz_revision,
            commands::data::viz_restore,
            commands::data::viz_state,
            commands::data::viz_home,
            commands::viz::viz_edit,
            commands::viz::viz_add,
            commands::viz::open_link,
            commands::viz::viz_opened,
            commands::data::delete_doc,
            commands::data::set_category,
            commands::data::reset_category,
            commands::data::set_kind,
            commands::data::set_merchant,
            commands::data::set_notes,
            commands::data::set_excluded,
            commands::data::set_hold_excluded,
            commands::data::set_tags,
            commands::data::create_tag,
            commands::data::delete_tag,
            commands::data::set_splits,
            commands::data::create_txn,
            commands::data::edit_txn,
            commands::data::delete_txn,
            commands::data::dismiss_review,
            commands::data::decide_transfer,
            commands::data::link_transfer,
            commands::data::delete_attachment,
            commands::data::create_account,
            commands::data::update_account,
            commands::data::set_balance,
            commands::data::delete_account,
            commands::data::save_debt_terms,
            commands::data::create_category,
            commands::data::update_category,
            commands::data::delete_category,
            commands::data::rename_merchant,
            commands::data::merge_merchants,
            commands::data::set_merchant_category,
            commands::data::save_rule,
            commands::data::delete_rule,
            commands::data::preview_rule,
            commands::data::apply_rules,
            commands::data::save_recurring,
            commands::data::delete_recurring,
            commands::data::detect_recurring,
            commands::data::mark_read,
            commands::data::notify,
            commands::data::get_settings,
            commands::data::set_setting,
            commands::data::add_attachment,
            commands::data::get_attachment,
            commands::data::save_attachment,
            commands::data::export_table,
            commands::data::export_transactions,
            commands::data::save_export,
            commands::quotes::quotes_status,
            commands::quotes::quotes_save_key,
            commands::quotes::quotes_forget_key,
            commands::quotes::get_quotes,
            commands::visual::visual_add,
            commands::visual::visual_read,
            commands::visual::visual_publish,
            commands::visual::visual_write,
            commands::visual::visual_unpublish,
            commands::visual::visual_outputs,
            commands::data::send_saved_to_vault,
            commands::data::backup_create,
            commands::data::backup_pick,
            commands::data::backup_inspect,
            commands::data::backup_restore,
            commands::data::backup_schedule,
            commands::data::set_backup_schedule,
            commands::data::backup_pick_folder,
            commands::data::backup_run_due,
            commands::plaid::plaid_status,
            commands::plaid::plaid_resume,
            commands::import::import_open,
            commands::import::import_preview,
            commands::import::import_commit,
            commands::import::import_cancel,
            commands::plaid::plaid_save_keys,
            commands::plaid::plaid_forget_keys,
            commands::plaid::plaid_search,
            commands::plaid::plaid_link_start,
            commands::plaid::plaid_link_poll,
            commands::plaid::plaid_link_reopen,
            commands::plaid::plaid_sync,
            commands::plaid::plaid_remove_item,
            commands::plaid::open_help,
            commands::update::update_check,
            commands::update::update_install,
            suite::commands::suite_reply,
            suite::commands::suite_pair_answer,
            suite::commands::suite_changed,
            suite::commands::suite_clients,
            suite::commands::suite_revoke,
            suite::commands::suite_log,
        ])
        .build(context)
        .unwrap_or_else(|e| fatal("cannot start the user interface", e))
        .run(|app, event| match event {
            tauri::RunEvent::Exit => suite::stop(app),
            // macOS hands opened files to the running app instead of its command line.
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Opened { urls } => {
                if let Some(path) = urls
                    .iter()
                    .filter_map(|u| u.to_file_path().ok())
                    .find(|p| p.extension().is_some_and(|e| e.eq_ignore_ascii_case("simpleviz")))
                {
                    commands::viz::opened(app, path);
                }
            }
            _ => {}
        });
}
