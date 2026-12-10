//! Update rehearsal, never bundled or shipped. scripts/update-rehearsal.sh runs it against a local
//! server with a throwaway key to show that the updater installs a correctly signed update and
//! refuses a tampered download, a signature from another version, and an older version.
//!   update_rehearsal <install|reject-tamper|reject-replay|no-downgrade> <feed URL> <installed file> <public key>
//! The installed file stands in for the AppImage (Linux); Windows and macOS installs aren't rehearsed.

use std::path::PathBuf;
use std::time::Duration;

use tauri_plugin_updater::{Error, UpdaterExt};

type Failure = Box<dyn std::error::Error + Send + Sync>;

async fn rehearse(app: tauri::AppHandle, mode: &str, feed: tauri::Url, installed: PathBuf) -> Result<&'static str, Failure> {
    let found = app
        .updater_builder()
        .endpoints(vec![feed])?
        .executable_path(&installed)
        .no_proxy()
        .timeout(Duration::from_secs(30))
        .build()?
        .check()
        .await?;
    if mode == "no-downgrade" {
        return match found {
            None => Ok("an older version was not offered"),
            Some(u) => Err(format!("offered {} as an update to 0.0.9", u.version).into()),
        };
    }
    let update = found.ok_or("the newer version was not offered")?;
    match (mode, update.download(|_, _| {}, || {}).await) {
        ("install", Ok(bytes)) => {
            update.install(bytes)?;
            Ok("installed the signed update")
        }
        ("reject-tamper", Err(Error::Minisign(_))) => Ok("refused a tampered download"),
        ("reject-replay", Err(Error::SignedVersionMismatch { .. })) => Ok("refused a signature made for another version"),
        (_, Err(e)) => Err(format!("unexpected error: {e}").into()),
        (_, Ok(_)) => Err("accepted a download it should have refused".into()),
    }
}

fn main() -> Result<(), Failure> {
    let args: Vec<String> = std::env::args().collect();
    let [_, mode, feed, installed, pubkey] = args.as_slice() else {
        return Err("usage: update_rehearsal <mode> <feed URL> <installed file> <public key>".into());
    };
    let feed: tauri::Url = feed.parse()?;
    if feed.scheme() != "http" || feed.host_str() != Some("127.0.0.1") {
        return Err("the rehearsal only talks to a local server".into());
    }
    let installed = PathBuf::from(installed);
    let mut context = tauri::generate_context!();
    context.package_info_mut().version = "0.0.9".parse()?;
    context.config_mut().version = Some("0.0.9".into());
    context.config_mut().app.windows.clear();
    // The same settings release.yml gives real builds, plus plain HTTP for the local server.
    context.config_mut().plugins.0.insert(
        "updater".into(),
        serde_json::json!({ "pubkey": pubkey, "endpoints": [], "requireSignedVersion": true, "dangerousInsecureTransportProtocol": true }),
    );
    let mode = mode.clone();
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(move |app| {
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let code = match rehearse(handle.clone(), &mode, feed, installed).await {
                    Ok(what) => {
                        eprintln!("{mode}: ok, {what}");
                        0
                    }
                    Err(e) => {
                        eprintln!("{mode}: FAILED, {e}");
                        1
                    }
                };
                handle.exit(code);
            });
            Ok(())
        })
        .run(context)?;
    Ok(())
}
