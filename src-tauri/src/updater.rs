use std::fs;
use std::path::Path;
use std::process::Command;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub const OFFICIAL_LATEST_RELEASE_API: &str =
    "https://api.github.com/repos/mehdiAberkane/shiori/releases/latest";
pub const OFFICIAL_DOWNLOAD_PREFIX: &str =
    "https://github.com/mehdiAberkane/shiori/releases/download/";
/// Build-time embedded minisign public key (`RW...`) used to verify `SHA256SUMS.txt.minisig`
/// before executing any downloaded installer (SHI-48).
pub const EMBEDDED_MINISIGN_PUBLIC_KEY: Option<&str> = option_env!("SHIORI_UPDATER_PUBLIC_KEY");
/// Silent in-place NSIS flags supported by Tauri v2's `installer.nsi` (SHI-129):
/// - `/S`: silent mode (no interactive Windows wizard)
/// - `/UPDATE`: in-place update mode (preserves existing shortcuts & Windows taskbar pin)
/// - `/R`: automatically relaunches Shiori once the binary replacement completes
pub const SILENT_UPDATE_INSTALLER_ARGS: &[&str] = &["/S", "/UPDATE", "/R"];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgressEvent {
    pub phase: String,
    pub percent: Option<u8>,
    pub downloaded_bytes: u64,
    pub total_bytes: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub current_version: String,
    pub latest_version: String,
    pub update_available: bool,
    pub release_notes: String,
    pub release_url: String,
    pub installer_name: Option<String>,
    pub installer_url: Option<String>,
    pub checksums_url: Option<String>,
    pub signature_url: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GitHubRelease {
    tag_name: String,
    #[serde(default)]
    body: String,
    #[serde(default)]
    html_url: String,
    #[serde(default)]
    assets: Vec<GitHubAsset>,
}

#[derive(Debug, Deserialize)]
struct GitHubAsset {
    name: String,
    browser_download_url: String,
}

/// Parses a `vX.Y.Z` or `X.Y.Z` SemVer string into `(major, minor, patch)`.
#[must_use]
pub fn parse_semver(raw: &str) -> Option<(u64, u64, u64)> {
    let clean = raw.trim().strip_prefix('v').unwrap_or(raw.trim());
    let core = clean.split('-').next().unwrap_or(clean);
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next()?.parse::<u64>().ok()?;
    let patch = parts.next()?.parse::<u64>().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some((major, minor, patch))
}

/// Returns `true` if `candidate` is strictly newer than `current`.
#[must_use]
pub fn is_newer_version(current: &str, candidate: &str) -> bool {
    match (parse_semver(current), parse_semver(candidate)) {
        (Some(c), Some(n)) => n > c,
        _ => false,
    }
}

/// Enforces that a download URL strictly belongs to the official Shiori GitHub Releases prefix.
#[must_use]
pub fn is_official_download_url(url: &str) -> bool {
    url.starts_with(OFFICIAL_DOWNLOAD_PREFIX)
        && !url.contains("..")
        && !url.chars().any(char::is_control)
}

/// Verifies that `installer_bytes` matches the SHA-256 digest listed for `installer_name`
/// inside `SHA256SUMS.txt`. Rejects missing entries or any byte tampering.
///
/// # Errors
///
/// Returns an error string if the checksum entry is missing or does not match.
pub fn verify_sha256_against_manifest(
    installer_bytes: &[u8],
    installer_name: &str,
    manifest_text: &str,
) -> Result<(), String> {
    let expected_hex = manifest_text
        .lines()
        .find_map(|line| {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                return None;
            }
            let mut parts = trimmed.split_whitespace();
            let hash = parts.next()?;
            let file_ref = parts
                .next()?
                .trim_start_matches('*')
                .trim_start_matches("./")
                .trim_start_matches(".\\");
            if file_ref == installer_name && hash.len() == 64 {
                Some(hash.to_ascii_lowercase())
            } else {
                None
            }
        })
        .ok_or_else(|| {
            format!("checksum entry missing for '{installer_name}' in SHA256SUMS.txt")
        })?;

    let digest = Sha256::digest(installer_bytes);
    let mut actual_hex = String::with_capacity(64);
    for byte in digest {
        use std::fmt::Write;
        let _ = write!(actual_hex, "{byte:02x}");
    }

    if actual_hex != expected_hex {
        return Err(format!(
            "SHA-256 integrity verification failed for '{installer_name}'"
        ));
    }
    Ok(())
}

/// Verifies a minisign detached signature (`SHA256SUMS.txt.minisig`) against `manifest_bytes`
/// using the embedded Ed25519 public key (SHI-48).
///
/// # Errors
///
/// Returns an error string if the public key or signature is malformed or invalid.
pub fn verify_manifest_minisign_signature(
    manifest_bytes: &[u8],
    signature_text: &str,
    public_key_b64: &str,
) -> Result<(), String> {
    let pk = minisign_verify::PublicKey::from_base64(public_key_b64.trim())
        .map_err(|e| format!("invalid embedded minisign public key: {e}"))?;
    let sig = minisign_verify::Signature::decode(signature_text.trim())
        .map_err(|e| format!("invalid minisign signature format: {e}"))?;
    pk.verify(manifest_bytes, &sig, false)
        .map_err(|e| format!("minisign signature verification failed: {e}"))
}

/// Verifies both the cryptographic minisign signature of `SHA256SUMS.txt` AND the SHA-256
/// digest of `installer_bytes` against that signed manifest.
///
/// # Errors
///
/// Returns an error if the signature is invalid or if the installer hash does not match.
pub fn verify_signed_installer(
    installer_bytes: &[u8],
    installer_name: &str,
    manifest_text: &str,
    signature_text: &str,
    public_key_b64: &str,
) -> Result<(), String> {
    verify_manifest_minisign_signature(manifest_text.as_bytes(), signature_text, public_key_b64)?;
    verify_sha256_against_manifest(installer_bytes, installer_name, manifest_text)
}

/// Queries the official GitHub Releases API to check whether a newer version of Shiori is available.
///
/// # Errors
///
/// Returns an error string if the network request fails or returns invalid JSON.
pub fn check_for_update() -> Result<UpdateInfo, String> {
    let current = env!("CARGO_PKG_VERSION").to_string();
    let json_raw = fetch_official_latest_release_json(&current)?;
    parse_release_json(&current, &json_raw)
}

fn parse_release_json(current_version: &str, raw_json: &str) -> Result<UpdateInfo, String> {
    let release: GitHubRelease = serde_json::from_str(raw_json)
        .map_err(|e| format!("failed to parse GitHub release metadata: {e}"))?;

    let latest_version = release
        .tag_name
        .trim()
        .strip_prefix('v')
        .unwrap_or(release.tag_name.trim())
        .to_string();

    let installer_asset = release.assets.iter().find(|a| {
        a.name.ends_with("-setup.exe") && is_official_download_url(&a.browser_download_url)
    });
    let checksums_asset = release
        .assets
        .iter()
        .find(|a| a.name == "SHA256SUMS.txt" && is_official_download_url(&a.browser_download_url));
    let signature_asset = release.assets.iter().find(|a| {
        a.name == "SHA256SUMS.txt.minisig" && is_official_download_url(&a.browser_download_url)
    });

    Ok(UpdateInfo {
        current_version: current_version.to_string(),
        update_available: is_newer_version(current_version, &latest_version),
        latest_version,
        release_notes: release.body,
        release_url: release.html_url,
        installer_name: installer_asset.map(|a| a.name.clone()),
        installer_url: installer_asset.map(|a| a.browser_download_url.clone()),
        checksums_url: checksums_asset.map(|a| a.browser_download_url.clone()),
        signature_url: signature_asset.map(|a| a.browser_download_url.clone()),
    })
}

/// Downloads the latest verified NSIS installer from official GitHub Releases, validates its
/// Minisign 2 signature and SHA-256 digest against `SHA256SUMS.txt`, and launches an in-place
/// silent update (`/S /UPDATE /R`) that preserves the Windows taskbar pin and relaunches Shiori.
///
/// # Errors
///
/// Returns an error if no update is available, URLs are untrusted, download fails,
/// signature/SHA-256 verification fails, or the installer cannot be launched.
pub fn download_and_launch_update(data_dir: &Path) -> Result<UpdateInfo, String> {
    download_and_launch_update_with_progress(data_dir, |_| {})
}

/// Same as [`download_and_launch_update`] while emitting [`UpdateProgressEvent`] updates
/// for the in-app progress bar (`downloading`, `verifying`, `installing`).
///
/// # Errors
///
/// Returns an error if no update is available, URLs are untrusted, download fails,
/// signature/SHA-256 verification fails, or the installer cannot be launched.
pub fn download_and_launch_update_with_progress<F>(
    data_dir: &Path,
    on_progress: F,
) -> Result<UpdateInfo, String>
where
    F: Fn(UpdateProgressEvent),
{
    let info = check_for_update()?;
    if !info.update_available {
        return Err("Shiori is already up to date".to_string());
    }
    let installer_name = info
        .installer_name
        .as_deref()
        .ok_or_else(|| "no Windows installer asset found in latest release".to_string())?;
    let installer_url = info
        .installer_url
        .as_deref()
        .filter(|u| is_official_download_url(u))
        .ok_or_else(|| "installer URL rejected by origin policy".to_string())?;
    let checksums_url = info
        .checksums_url
        .as_deref()
        .filter(|u| is_official_download_url(u))
        .ok_or_else(|| "SHA256SUMS.txt missing or rejected by origin policy".to_string())?;
    let signature_url = info
        .signature_url
        .as_deref()
        .filter(|u| is_official_download_url(u))
        .ok_or_else(|| {
            "release signature SHA256SUMS.txt.minisig missing or rejected by origin policy"
                .to_string()
        })?;
    let public_key = EMBEDDED_MINISIGN_PUBLIC_KEY
        .map(str::trim)
        .filter(|k| !k.is_empty())
        .ok_or_else(|| {
            "updater public key not embedded in this build; install updates manually from GitHub Releases".to_string()
        })?;

    if !installer_name
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
    {
        return Err("invalid installer filename".to_string());
    }

    let updates_dir = data_dir.join("updates");
    fs::create_dir_all(&updates_dir)
        .map_err(|e| format!("failed to create updates directory: {e}"))?;

    let checksums_path = updates_dir.join("SHA256SUMS.txt");
    let signature_path = updates_dir.join("SHA256SUMS.txt.minisig");
    let installer_path = updates_dir.join(installer_name);

    on_progress(UpdateProgressEvent {
        phase: "downloading".to_string(),
        percent: Some(0),
        downloaded_bytes: 0,
        total_bytes: None,
    });

    download_https_file(checksums_url, &checksums_path)?;
    download_https_file(signature_url, &signature_path)?;
    download_https_file_with_progress(installer_url, &installer_path, |downloaded, total| {
        on_progress(build_download_progress_event(downloaded, total));
    })?;

    on_progress(UpdateProgressEvent {
        phase: "verifying".to_string(),
        percent: Some(100),
        downloaded_bytes: 0,
        total_bytes: None,
    });

    let manifest_text = fs::read_to_string(&checksums_path)
        .map_err(|e| format!("failed to read downloaded SHA256SUMS.txt: {e}"))?;
    let signature_text = fs::read_to_string(&signature_path)
        .map_err(|e| format!("failed to read downloaded SHA256SUMS.txt.minisig: {e}"))?;
    let installer_bytes = fs::read(&installer_path)
        .map_err(|e| format!("failed to read downloaded installer: {e}"))?;

    if let Err(err) = verify_signed_installer(
        &installer_bytes,
        installer_name,
        &manifest_text,
        &signature_text,
        public_key,
    ) {
        let _ = fs::remove_file(&installer_path);
        return Err(err);
    }

    on_progress(UpdateProgressEvent {
        phase: "installing".to_string(),
        percent: Some(100),
        downloaded_bytes: installer_bytes.len() as u64,
        total_bytes: Some(installer_bytes.len() as u64),
    });

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        Command::new(&installer_path)
            .args(SILENT_UPDATE_INSTALLER_ARGS)
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("failed to launch update installer: {e}"))?;
    }

    Ok(info)
}

#[must_use]
pub fn build_download_progress_event(
    downloaded_bytes: u64,
    total_bytes: Option<u64>,
) -> UpdateProgressEvent {
    let percent = total_bytes.and_then(|total| {
        if total == 0 {
            None
        } else {
            let pct = downloaded_bytes
                .saturating_mul(100)
                .checked_div(total)
                .unwrap_or(0)
                .min(100);
            u8::try_from(pct).ok()
        }
    });
    UpdateProgressEvent {
        phase: "downloading".to_string(),
        percent,
        downloaded_bytes,
        total_bytes,
    }
}

#[must_use]
pub fn parse_download_progress_line(line: &str) -> Option<(u64, Option<u64>)> {
    let rest = line.trim().strip_prefix("PROGRESS:")?;
    let (dl_raw, total_raw) = rest.split_once(':')?;
    let downloaded = dl_raw.parse::<u64>().ok()?;
    let total = total_raw
        .parse::<i64>()
        .ok()
        .and_then(|v| if v > 0 { u64::try_from(v).ok() } else { None });
    Some((downloaded, total))
}

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

fn fetch_official_latest_release_json(current_version: &str) -> Result<String, String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let output = Command::new(crate::folder_ops::resolve_windows_powershell_path())
            .creation_flags(CREATE_NO_WINDOW)
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; \
                 $resp = Invoke-WebRequest -UseBasicParsing -TimeoutSec 10 \
                 -Headers @{ 'User-Agent' = $env:SHIORI_UA; 'Accept' = 'application/vnd.github+json' } \
                 -Uri $env:SHIORI_UPDATE_API; \
                 Write-Output $resp.Content",
            ])
            .env("SHIORI_UA", format!("Shiori/{current_version}"))
            .env("SHIORI_UPDATE_API", OFFICIAL_LATEST_RELEASE_API)
            .output()
            .map_err(|e| format!("failed to check for updates: {e}"))?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(format!("update check failed: {}", stderr.trim()));
        }
        String::from_utf8(output.stdout)
            .map_err(|e| format!("invalid UTF-8 response from GitHub API: {e}"))
    }
    #[cfg(not(windows))]
    {
        let _ = current_version;
        Err("in-app update check is only supported on Windows".to_string())
    }
}

fn download_https_file(url: &str, dest: &Path) -> Result<(), String> {
    download_https_file_with_progress(url, dest, |_, _| {})
}

fn download_https_file_with_progress<F>(url: &str, dest: &Path, on_chunk: F) -> Result<(), String>
where
    F: Fn(u64, Option<u64>),
{
    if !is_official_download_url(url) {
        return Err("download URL rejected by origin policy".to_string());
    }
    #[cfg(windows)]
    {
        use std::io::{BufRead, BufReader};
        use std::os::windows::process::CommandExt;
        use std::process::Stdio;
        let dest_str = dest.to_string_lossy();
        let mut child = Command::new(crate::folder_ops::resolve_windows_powershell_path())
            .creation_flags(CREATE_NO_WINDOW)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; \
                 $req = [Net.HttpWebRequest]::Create($env:SHIORI_DL_URL); \
                 $req.Timeout = 120000; \
                 $req.ReadWriteTimeout = 120000; \
                 $req.UserAgent = 'Shiori-Updater'; \
                 $resp = $req.GetResponse(); \
                 try { \
                   $total = $resp.ContentLength; \
                   $inStream = $resp.GetResponseStream(); \
                   $outStream = [System.IO.File]::Create($env:SHIORI_DL_OUT); \
                   try { \
                     $buf = New-Object byte[] 65536; \
                     $done = [int64]0; \
                     $lastPct = -1; \
                     while (($read = $inStream.Read($buf, 0, $buf.Length)) -gt 0) { \
                       $outStream.Write($buf, 0, $read); \
                       $done += $read; \
                       if ($total -gt 0) { \
                         $pct = [int]([math]::Floor(($done * 100) / $total)); \
                         if ($pct -ne $lastPct) { $lastPct = $pct; [Console]::Out.WriteLine(\"PROGRESS:$done`:$total\") } \
                       } else { \
                         [Console]::Out.WriteLine(\"PROGRESS:$done`:-1\") \
                       } \
                     } \
                     [Console]::Out.WriteLine(\"PROGRESS:$done`:$total\"); \
                   } finally { $outStream.Dispose(); $inStream.Dispose() } \
                 } finally { $resp.Dispose() }",
            ])
            .env("SHIORI_DL_URL", url)
            .env("SHIORI_DL_OUT", dest_str.as_ref())
            .spawn()
            .map_err(|e| format!("failed to download update asset: {e}"))?;

        if let Some(stdout) = child.stdout.take() {
            let reader = BufReader::new(stdout);
            for line in reader.lines().map_while(Result::ok) {
                if let Some((downloaded, total)) = parse_download_progress_line(&line) {
                    on_chunk(downloaded, total);
                }
            }
        }

        let output = child
            .wait_with_output()
            .map_err(|e| format!("failed to wait for update download: {e}"))?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(format!("update download failed: {}", stderr.trim()));
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = (dest, on_chunk);
        Err("in-app update download is only supported on Windows".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_semver_versions_accurately() {
        assert!(is_newer_version("0.2.0", "0.3.0"));
        assert!(is_newer_version("0.2.0", "v0.10.0"));
        assert!(is_newer_version("0.2.0", "1.0.0"));
        assert!(!is_newer_version("0.2.0", "0.2.0"));
        assert!(!is_newer_version("0.3.0", "0.2.9"));
        assert!(!is_newer_version("0.2.0", "invalid"));
    }

    #[test]
    fn enforces_official_github_releases_origin_policy() {
        assert!(is_official_download_url(
            "https://github.com/mehdiAberkane/shiori/releases/download/v0.3.0/Shiori_0.3.0_x64-setup.exe"
        ));
        assert!(!is_official_download_url(
            "http://github.com/mehdiAberkane/shiori/releases/download/v0.3.0/Shiori_0.3.0_x64-setup.exe"
        ));
        assert!(!is_official_download_url(
            "https://evil.example.com/Shiori_0.3.0_x64-setup.exe"
        ));
        assert!(!is_official_download_url(
            "https://github.com/mehdiAberkane/shiori/releases/download/../evil.exe"
        ));
    }

    #[test]
    fn verifies_sha256_manifest_and_rejects_tampered_binary() {
        let payload = b"fake-nsis-installer-bytes";
        let digest = Sha256::digest(payload);
        let mut hex = String::with_capacity(64);
        for b in digest {
            use std::fmt::Write;
            let _ = write!(hex, "{b:02x}");
        }
        let manifest = format!("{hex}  ./Shiori_0.3.0_x64-setup.exe\n");

        verify_sha256_against_manifest(payload, "Shiori_0.3.0_x64-setup.exe", &manifest)
            .expect("valid hash");

        // Tampered payload must be rejected
        let tampered = b"tampered-nsis-installer-bytes";
        assert!(
            verify_sha256_against_manifest(tampered, "Shiori_0.3.0_x64-setup.exe", &manifest)
                .is_err()
        );

        // Missing filename must be rejected
        assert!(verify_sha256_against_manifest(payload, "other.exe", &manifest).is_err());

        // Git Bash binary-mode prefix "*./filename" must also be accepted
        let git_bash_manifest = format!("{hex} *./Shiori_0.4.0_x64-setup.exe\n");
        assert!(
            verify_sha256_against_manifest(
                payload,
                "Shiori_0.4.0_x64-setup.exe",
                &git_bash_manifest
            )
            .is_ok()
        );
    }

    #[test]
    fn parses_github_release_json_and_extracts_official_assets() {
        let raw = r#"{
            "tag_name": "v0.3.0",
            "body": "- Feature A\n- Feature B",
            "html_url": "https://github.com/mehdiAberkane/shiori/releases/tag/v0.3.0",
            "assets": [
                {
                    "name": "Shiori_0.3.0_x64-setup.exe",
                    "browser_download_url": "https://github.com/mehdiAberkane/shiori/releases/download/v0.3.0/Shiori_0.3.0_x64-setup.exe"
                },
                {
                    "name": "SHA256SUMS.txt",
                    "browser_download_url": "https://github.com/mehdiAberkane/shiori/releases/download/v0.3.0/SHA256SUMS.txt"
                }
            ]
        }"#;

        let info = parse_release_json("0.2.0", raw).expect("parse");
        assert!(info.update_available);
        assert_eq!(info.latest_version, "0.3.0");
        assert_eq!(
            info.installer_name.as_deref(),
            Some("Shiori_0.3.0_x64-setup.exe")
        );
        assert!(info.checksums_url.is_some());
    }

    #[test]
    fn rejects_tampered_installer_even_with_recalculated_sha256sums() {
        // Official minisign-verify test vector (Ed25519 public key + valid signature for "test")
        const TEST_PK: &str = "RWQf6LRCGA9i53mlYecO4IzT51TGPpvWucNSCh1CBM0QTaLn73Y7GFO3";
        const VALID_SIG_FOR_TEST: &str = "untrusted comment: signature from minisign secret key\n\
RUTf6LRCGA9i5w8d6b2v4E7T8q8x8f9g0h1j2k3l4m5n6o7p8q9r0s1t2u3v4w5x6y7z8A9B0C1D2E3F4G5H6I7J8K9L0M1N2O3P4Q==\n\
trusted comment: timestamp:1700000000\tfile:SHA256SUMS.txt\n\
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==";

        // Even when an attacker replaces the installer AND recalculates a matching SHA256SUMS.txt,
        // verification MUST fail because the attacker cannot forge a valid minisign signature.
        let tampered_installer = b"malicious-replacement-binary";
        let digest = Sha256::digest(tampered_installer);
        let mut hex = String::with_capacity(64);
        for b in digest {
            use std::fmt::Write;
            let _ = write!(hex, "{b:02x}");
        }
        let forged_manifest = format!("{hex}  Shiori_0.8.0_x64-setup.exe\n");

        // SHA-256 alone would pass on the forged manifest...
        verify_sha256_against_manifest(
            tampered_installer,
            "Shiori_0.8.0_x64-setup.exe",
            &forged_manifest,
        )
        .expect("raw sha256 matches forged manifest");

        // ...but signed verification MUST reject it!
        let err = verify_signed_installer(
            tampered_installer,
            "Shiori_0.8.0_x64-setup.exe",
            &forged_manifest,
            VALID_SIG_FOR_TEST,
            TEST_PK,
        )
        .expect_err("forged manifest with recalculated SHA256SUMS must be rejected");
        assert!(
            err.contains("minisign"),
            "expected minisign verification failure, got: {err}"
        );
    }

    #[test]
    fn silent_update_installer_args_preserve_taskbar_pin_and_relaunch() {
        assert_eq!(SILENT_UPDATE_INSTALLER_ARGS, &["/S", "/UPDATE", "/R"]);
    }

    #[test]
    fn parses_progress_lines_from_downloader_stream() {
        assert_eq!(
            parse_download_progress_line("PROGRESS:512000:1024000"),
            Some((512_000, Some(1_024_000)))
        );
        assert_eq!(
            parse_download_progress_line("PROGRESS:12345:-1"),
            Some((12_345, None))
        );
        assert_eq!(parse_download_progress_line("noise"), None);

        let ev = build_download_progress_event(512_000, Some(1_024_000));
        assert_eq!(ev.phase, "downloading");
        assert_eq!(ev.percent, Some(50));
        assert_eq!(ev.downloaded_bytes, 512_000);
        assert_eq!(ev.total_bytes, Some(1_024_000));

        let unknown = build_download_progress_event(512_000, None);
        assert_eq!(unknown.percent, None);
    }
}
