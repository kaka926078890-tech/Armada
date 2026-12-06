use serde::Serialize;
use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use std::{env, thread};

const HUB_PORT: u16 = 7380;
const JOIN_MUST_NOT_SPAWN: &str = "join-must-not-spawn";
const MACOS_CURSOR_EXES: &[&str] = &[
    "/Applications/Cursor.app/Contents/MacOS/Cursor",
    "/Applications/Grok Build.app/Contents/MacOS/Cursor",
];
const DENY_IFACE: &[&str] = &[
    "utun", "tun", "ppp", "docker", "veth", "br", "bridge", "vmnet", "vnic", "tailscale", "wg",
];

#[derive(Default)]
pub struct HubState {
    owned: Mutex<Option<Child>>,
    /// One `caffeinate -w <hub pid>`. Watchdog reuse must not spawn another.
    awake: Mutex<Option<AwakeHold>>,
    pub discovery: Mutex<crate::discovery::DiscoveryState>,
    joining: AtomicBool,
}

struct AwakeHold {
    hub_pid: u32,
    child: Child,
}

impl HubState {
    pub fn try_begin_join(&self) -> bool {
        self.joining
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_ok()
    }

    pub fn end_join(&self) {
        self.joining.store(false, Ordering::SeqCst);
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OccupancyAction {
    ReuseOwned,
    Spawn,
    Attach,
    BlockForeign,
    BlockBusy,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ApplyKind {
    ReuseOwned,
    Spawn,
    Attach,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Auth {
    Ok,
    Unauthorized,
    Skipped,
}

pub(crate) struct Probe {
    pub health_name: Option<String>,
    pub auth: Auth,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShareCandidate {
    pub ipv4: String,
    pub name: String,
    pub maybe_unreachable: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateFleetResult {
    pub decision: &'static str,
    pub token: String,
    pub share_candidates: Vec<ShareCandidate>,
    pub owned_hub_pid: Option<u32>,
    pub webview_origin: String,
    pub attach: Option<crate::attach::LocalAttachResult>,
    pub advertised: bool,
    pub advertise_error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JoinFleetResult {
    pub webview_origin: String,
    pub token: String,
    pub cursor_hub_url: String,
    pub join_self: bool,
    pub attach: Option<crate::attach::LocalAttachResult>,
}

pub fn decide_occupancy(
    owned_pid_alive: bool,
    port_open: bool,
    health_name: Option<&str>,
    machines_status: Auth,
) -> OccupancyAction {
    if owned_pid_alive {
        return OccupancyAction::ReuseOwned;
    }
    if !port_open {
        return OccupancyAction::Spawn;
    }
    if health_name == Some("armada-hub") && machines_status == Auth::Ok {
        return OccupancyAction::Attach;
    }
    if health_name == Some("armada-hub") && machines_status == Auth::Unauthorized {
        return OccupancyAction::BlockForeign;
    }
    OccupancyAction::BlockBusy
}

pub fn apply_decision(allow_spawn: bool, action: OccupancyAction) -> Result<ApplyKind, &'static str> {
    match action {
        OccupancyAction::Spawn if !allow_spawn => Err(JOIN_MUST_NOT_SPAWN),
        OccupancyAction::Spawn => Ok(ApplyKind::Spawn),
        OccupancyAction::Attach => Ok(ApplyKind::Attach),
        OccupancyAction::ReuseOwned => Ok(ApplyKind::ReuseOwned),
        OccupancyAction::BlockForeign => Err("foreign-armada"),
        OccupancyAction::BlockBusy => Err("port-busy"),
    }
}

pub fn parse_join_uri(raw: &str) -> Result<(String, u16, String), &'static str> {
    let trimmed = raw.trim();
    let after = trimmed.strip_prefix("armada:").ok_or("invalid")?;
    let after = after.trim_start_matches('/');
    let (path, query) = after.split_once('?').ok_or("incomplete")?;
    let path = path.trim_end_matches('/');
    if path != "join" {
        return Err("invalid");
    }
    let mut hub_raw: Option<&str> = None;
    let mut token: Option<&str> = None;
    for pair in query.split('&') {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        match k {
            "hub" => hub_raw = Some(v),
            "token" => token = Some(v),
            _ => {}
        }
    }
    let hub_raw = hub_raw.filter(|s| !s.is_empty()).ok_or("incomplete")?;
    let token = token.map(str::trim).filter(|s| !s.is_empty()).ok_or("incomplete")?;
    let (host, port) = strip_hub(hub_raw);
    if host.is_empty() {
        return Err("incomplete");
    }
    Ok((host, port, token.to_string()))
}

fn strip_scheme(raw: &str) -> &str {
    let lower = raw.as_bytes();
    for prefix in ["http://", "https://", "HTTP://", "HTTPS://"] {
        if raw.len() >= prefix.len() && lower[..prefix.len()].eq_ignore_ascii_case(prefix.as_bytes()) {
            return &raw[prefix.len()..];
        }
    }
    raw
}

fn strip_hub(raw: &str) -> (String, u16) {
    let s = strip_scheme(raw.trim()).trim_end_matches('/');
    if let Some((h, p)) = s.rsplit_once(':') {
        if !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()) {
            return (h.to_string(), p.parse().unwrap_or(HUB_PORT));
        }
    }
    (s.to_string(), HUB_PORT)
}

pub fn resolve_hub_targets(
    role_join: bool,
    parsed_host: &str,
    parsed_port: u16,
    local_share_ips: &[String],
) -> (String, String, bool) {
    let join_self = role_join && parsed_port == HUB_PORT && local_share_ips.iter().any(|ip| ip == parsed_host);
    if !role_join || join_self {
        return (
            "127.0.0.1:7380".into(),
            "127.0.0.1:7380".into(),
            join_self,
        );
    }
    let hub = format!("{parsed_host}:{parsed_port}");
    (hub.clone(), hub, false)
}

pub fn is_rfc1918(ip: &str) -> bool {
    let mut parts = ip.split('.');
    let a: u8 = match parts.next().and_then(|s| s.parse().ok()) {
        Some(v) => v,
        None => return false,
    };
    let b: u8 = match parts.next().and_then(|s| s.parse().ok()) {
        Some(v) => v,
        None => return false,
    };
    let c: u8 = match parts.next().and_then(|s| s.parse().ok()) {
        Some(v) => v,
        None => return false,
    };
    let d: u8 = match parts.next().and_then(|s| s.parse().ok()) {
        Some(v) => v,
        None => return false,
    };
    if parts.next().is_some() {
        return false;
    }
    let _ = (c, d);
    a == 10 || (a == 192 && b == 168) || (a == 172 && (16..=31).contains(&b))
}

pub fn is_denied_iface(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    DENY_IFACE.iter().any(|p| n == *p || n.starts_with(p))
}

pub fn host_os() -> &'static str {
    if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(windows) {
        "windows"
    } else {
        "linux"
    }
}

pub fn require_macos_create(os: &str) -> Result<(), &'static str> {
    if os == "macos" {
        Ok(())
    } else {
        Err("create-macos-only")
    }
}

pub fn require_share_candidates(candidates: &[ShareCandidate]) -> Result<(), &'static str> {
    if candidates.is_empty() {
        Err("no-share-ip")
    } else {
        Ok(())
    }
}

pub fn require_cursor_app_at(path: &Path) -> Result<(), &'static str> {
    if path.is_file() {
        Ok(())
    } else {
        Err("cursor-missing")
    }
}

pub fn require_any_cursor_app(paths: &[&Path]) -> Result<(), &'static str> {
    if paths.iter().any(|p| require_cursor_app_at(p).is_ok()) {
        Ok(())
    } else {
        Err("cursor-missing")
    }
}

fn require_cursor_app() -> Result<(), String> {
    let paths: Vec<&Path> = MACOS_CURSOR_EXES.iter().map(Path::new).collect();
    require_any_cursor_app(&paths).map_err(|e| e.to_string())
}

pub fn pick_share_candidates(ifaces: &[(String, String)]) -> Vec<ShareCandidate> {
    let mut out: Vec<ShareCandidate> = Vec::new();
    for (name, ipv4) in ifaces {
        if is_denied_iface(name) {
            continue;
        }
        if ipv4.starts_with("127.") || ipv4.starts_with("169.254.") {
            continue;
        }
        if !is_rfc1918(ipv4) {
            continue;
        }
        let low = name.to_ascii_lowercase();
        let maybe_unreachable = !(low.starts_with("en") || low.starts_with("eth"));
        out.push(ShareCandidate {
            ipv4: ipv4.clone(),
            name: name.clone(),
            maybe_unreachable,
        });
    }
    out.sort_by(|a, b| {
        a.maybe_unreachable
            .cmp(&b.maybe_unreachable)
            .then_with(|| a.name.cmp(&b.name))
    });
    out
}

pub fn parse_ifconfig(text: &str) -> Vec<(String, String)> {
    let mut cur = String::new();
    let mut out = Vec::new();
    for line in text.lines() {
        if !(line.starts_with('\t') || line.starts_with(' ')) {
            if let Some(name) = line.split(':').next() {
                cur = name.to_string();
            }
            continue;
        }
        let t = line.trim_start();
        if let Some(rest) = t.strip_prefix("inet ") {
            if let Some(ip) = rest.split_whitespace().next() {
                if !cur.is_empty() {
                    out.push((cur.clone(), ip.to_string()));
                }
            }
        }
    }
    out
}

fn list_ifaces() -> Vec<(String, String)> {
    let out = Command::new("ifconfig").output().ok();
    match out {
        Some(o) if o.status.success() => parse_ifconfig(&String::from_utf8_lossy(&o.stdout)),
        _ => Vec::new(),
    }
}

pub fn split_hub_origin(origin: &str) -> Option<(String, u16)> {
    let origin = origin.trim();
    let (host, port) = origin.rsplit_once(':')?;
    if host.is_empty() {
        return None;
    }
    let port: u16 = port.parse().ok()?;
    if port == 0 {
        return None;
    }
    Some((host.to_string(), port))
}

pub fn tcp_open(host: &str, port: u16, timeout: Duration) -> bool {
    let addr = format!("{host}:{port}");
    let Ok(mut addrs) = addr.to_socket_addrs() else {
        return false;
    };
    let Some(sa) = addrs.next() else {
        return false;
    };
    TcpStream::connect_timeout(&sa, timeout).is_ok()
}

fn http_get(host: &str, port: u16, path: &str, bearer: Option<&str>, timeout: Duration) -> Result<(u16, String), String> {
    http_req("GET", host, port, path, bearer, None, timeout)
}

fn http_req(
    method: &str,
    host: &str,
    port: u16,
    path: &str,
    bearer: Option<&str>,
    body: Option<&str>,
    timeout: Duration,
) -> Result<(u16, String), String> {
    let addr = format!("{host}:{port}");
    let sa: SocketAddr = addr
        .to_socket_addrs()
        .map_err(|e| e.to_string())?
        .next()
        .ok_or_else(|| "unreachable".to_string())?;
    let mut stream = TcpStream::connect_timeout(&sa, timeout).map_err(|_| "unreachable".to_string())?;
    let _ = stream.set_read_timeout(Some(timeout));
    let _ = stream.set_write_timeout(Some(timeout));
    let payload = body.unwrap_or("");
    let mut req = format!("{method} {path} HTTP/1.1\r\nHost: {host}:{port}\r\nConnection: close\r\n");
    if let Some(token) = bearer {
        req.push_str("Authorization: Bearer ");
        req.push_str(token);
        req.push_str("\r\n");
    }
    if body.is_some() {
        req.push_str("Content-Type: application/json\r\n");
        req.push_str(&format!("Content-Length: {}\r\n", payload.len()));
    }
    req.push_str("\r\n");
    req.push_str(payload);
    stream.write_all(req.as_bytes()).map_err(|_| "unreachable".to_string())?;
    let mut buf = Vec::new();
    stream.read_to_end(&mut buf).map_err(|_| "unreachable".to_string())?;
    let text = String::from_utf8_lossy(&buf);
    let (head, resp_body) = text.split_once("\r\n\r\n").unwrap_or((text.as_ref(), ""));
    let status = head
        .lines()
        .next()
        .and_then(|l| l.split_whitespace().nth(1))
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);
    Ok((status, resp_body.to_string()))
}

pub(crate) fn mint_join_ticket(host: &str, port: u16, token: &str) -> Result<String, String> {
    let timeout = Duration::from_secs(1);
    let (status, body) = http_req("POST", host, port, "/api/join-tickets", Some(token), Some("{}"), timeout)?;
    if !(200..300).contains(&status) {
        return Err("advertise-failed".into());
    }
    let v: serde_json::Value = serde_json::from_str(&body).map_err(|_| "advertise-failed".to_string())?;
    v.get("ticket")
        .and_then(|t| t.as_str())
        .filter(|s| crate::discovery::is_join_ticket(s))
        .map(|s| s.to_string())
        .ok_or_else(|| "advertise-failed".to_string())
}

pub(crate) fn exchange_join_ticket(host: &str, port: u16, ticket: &str) -> Result<String, String> {
    let timeout = Duration::from_secs(1);
    let payload = format!(r#"{{"ticket":"{ticket}"}}"#);
    let (status, body) = http_req("POST", host, port, "/join/ticket", None, Some(&payload), timeout)?;
    if status != 200 {
        return Err("unauthorized".into());
    }
    let v: serde_json::Value = serde_json::from_str(&body).map_err(|_| "unauthorized".to_string())?;
    v.get("token")
        .and_then(|t| t.as_str())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .ok_or_else(|| "unauthorized".to_string())
}

pub fn is_operator_token(token: &str) -> bool {
    token.len() == 64 && token.bytes().all(|b| b.is_ascii_hexdigit())
}

pub fn saved_operator_token_for_hub(
    saved_hub: Option<&str>,
    saved_token: Option<&str>,
    host: &str,
    port: u16,
) -> Option<String> {
    let token = saved_token.filter(|t| is_operator_token(t))?;
    let hub = saved_hub?;
    let (saved_host, saved_port) = strip_hub(hub);
    if saved_host == host && saved_port == port {
        Some(token.to_string())
    } else {
        None
    }
}

pub fn join_bearer_after_ticket(
    exchanged: Result<String, String>,
    saved: Option<String>,
) -> Result<String, String> {
    match exchanged {
        Ok(token) => Ok(token),
        Err(e) if e == "unauthorized" || e == "unreachable" => saved.ok_or(e),
        Err(e) => Err(e),
    }
}

fn revoke_join_tickets() {
    if let Some(token) = load_token_from_home() {
        let _ = http_req(
            "DELETE",
            "127.0.0.1",
            HUB_PORT,
            "/api/join-tickets",
            Some(&token),
            None,
            Duration::from_millis(400),
        );
    }
}

pub(crate) fn may_write_cursor_settings(p: &Probe) -> bool {
    p.health_name.as_deref() == Some("armada-hub") && p.auth == Auth::Ok
}

pub(crate) fn probe_hub(host: &str, port: u16, token: &str) -> Probe {
    let timeout = Duration::from_secs(1);
    let Ok((status, body)) = http_get(host, port, "/api/health", None, timeout) else {
        return Probe {
            health_name: None,
            auth: Auth::Skipped,
        };
    };
    if status != 200 {
        return Probe {
            health_name: None,
            auth: Auth::Skipped,
        };
    }
    let name = serde_json::from_str::<serde_json::Value>(&body)
        .ok()
        .and_then(|v| v.get("name")?.as_str().map(|s| s.to_string()));
    if name.as_deref() != Some("armada-hub") {
        return Probe {
            health_name: name,
            auth: Auth::Skipped,
        };
    }
    match http_get(host, port, "/api/machines", Some(token), timeout) {
        Ok((401, _)) => Probe {
            health_name: name,
            auth: Auth::Unauthorized,
        },
        Ok((s, _)) if (200..300).contains(&s) => Probe {
            health_name: name,
            auth: Auth::Ok,
        },
        _ => Probe {
            health_name: name,
            auth: Auth::Skipped,
        },
    }
}

fn armada_home() -> PathBuf {
    if let Ok(h) = env::var("ARMADA_HUB_HOME") {
        return PathBuf::from(h);
    }
    let home = env::var("HOME").unwrap_or_else(|_| ".".into());
    PathBuf::from(home).join(".armada")
}

fn load_token_from_home() -> Option<String> {
    let p = armada_home().join("token");
    fs::read_to_string(p).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

pub fn resolve_hub_root(resource_dir: Option<&Path>) -> Result<PathBuf, String> {
    let env_root = env::var("ARMADA_DESKTOP_HUB_ROOT").ok();
    resolve_hub_root_from(env_root.as_deref().map(Path::new), resource_dir)
}

/// Dev: ARMADA_DESKTOP_HUB_ROOT. Packaged: resource_dir/hub (src/index.ts + web/dist).
pub fn resolve_hub_root_from(
    env_root: Option<&Path>,
    resource_dir: Option<&Path>,
) -> Result<PathBuf, String> {
    if let Some(p) = env_root {
        if p.join("src/index.ts").is_file() {
            return Ok(p.to_path_buf());
        }
        return Err("hub-root-missing".into());
    }
    if let Some(dir) = resource_dir {
        let p = dir.join("hub");
        if p.join("src/index.ts").is_file() {
            return Ok(p);
        }
    }
    #[cfg(debug_assertions)]
    {
        let p = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../hub");
        if p.join("src/index.ts").is_file() {
            return Ok(p);
        }
    }
    Err("hub-root-missing".into())
}

pub(crate) fn find_bun(resource_dir: Option<&Path>) -> Result<PathBuf, String> {
    let env_bun = env::var("ARMADA_DESKTOP_BUN").ok();
    find_bun_from(
        env_bun.as_deref().map(Path::new),
        resource_dir,
        cfg!(debug_assertions),
    )
}

fn find_bun_from(
    env_bun: Option<&Path>,
    resource_dir: Option<&Path>,
    allow_system_bun: bool,
) -> Result<PathBuf, String> {
    if let Some(p) = env_bun {
        return Ok(p.to_path_buf());
    }
    if let Some(dir) = resource_dir {
        for name in ["bun.exe", "bun"] {
            let bundled = dir.join(name);
            if bundled.is_file() {
                return Ok(bundled);
            }
        }
        let recorded = dir.join("bun.path");
        if let Ok(s) = fs::read_to_string(&recorded) {
            let p = PathBuf::from(s.trim());
            if p.is_file() {
                return Ok(p);
            }
        }
    }
    if !allow_system_bun {
        return Err("bun-missing".into());
    }
    let out = Command::new("which")
        .arg("bun")
        .output()
        .map_err(|_| "bun-missing".to_string())?;
    if !out.status.success() {
        return Err("bun-missing".into());
    }
    let p = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if p.is_empty() {
        return Err("bun-missing".into());
    }
    Ok(PathBuf::from(p))
}

fn spawn_hub(resource_dir: Option<&Path>) -> Result<Child, String> {
    let hub_root = resolve_hub_root(resource_dir)?;
    let bun = find_bun(resource_dir)?;
    let mut cmd = Command::new(bun);
    cmd.arg("src/index.ts")
        .arg("--lan")
        .current_dir(&hub_root)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    cmd.spawn().map_err(|e| format!("spawn-failed:{e}"))
}

pub fn keep_awake_args(pid: u32) -> Vec<String> {
    vec!["-i".into(), "-s".into(), "-w".into(), pid.to_string()]
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeepAwakePlan {
    Hold,
    Spawn,
}

/// Watchdog calls this every 10s. A live caffeinate for the same hub pid stays; anything else is one replacement.
pub fn plan_keep_awake(held_pid: Option<u32>, held_alive: bool, hub_pid: u32) -> KeepAwakePlan {
    if held_alive && held_pid == Some(hub_pid) {
        KeepAwakePlan::Hold
    } else {
        KeepAwakePlan::Spawn
    }
}

fn awake_alive(slot: &mut Option<AwakeHold>) -> bool {
    match slot {
        Some(hold) => match hold.child.try_wait() {
            Ok(None) => true,
            Ok(Some(_)) => {
                *slot = None;
                false
            }
            Err(_) => false,
        },
        None => false,
    }
}

fn keep_awake(state: &HubState, pid: u32) {
    let Ok(mut slot) = state.awake.lock() else {
        return;
    };
    let held_pid = slot.as_ref().map(|h| h.hub_pid);
    let held_alive = awake_alive(&mut slot);
    if plan_keep_awake(held_pid, held_alive, pid) == KeepAwakePlan::Hold {
        return;
    }
    if slot.is_some() {
        let mut child = slot.take().map(|h| h.child);
        quit_child(&mut child);
    }
    #[cfg(target_os = "macos")]
    {
        let args = keep_awake_args(pid);
        if let Ok(child) = Command::new("caffeinate")
            .args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
        {
            *slot = Some(AwakeHold {
                hub_pid: pid,
                child,
            });
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = pid;
    }
}

#[allow(dead_code)]
pub fn pid_alive(pid: u32) -> bool {
    Command::new("kill")
        .args(["-0", &pid.to_string()])
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

fn signal(pid: u32, sig: &str) {
    let pid_s = pid.to_string();
    let _ = Command::new("kill").args([sig, &pid_s]).status();
    let _ = Command::new("kill").args([sig, &format!("-{pid}")]).status();
}

#[allow(dead_code)]
pub fn quit_pid(pid: Option<u32>) -> Result<(), String> {
    let Some(pid) = pid else {
        return Ok(());
    };
    signal(pid, "-TERM");
    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline {
        if !pid_alive(pid) {
            return Ok(());
        }
        thread::sleep(Duration::from_millis(50));
    }
    signal(pid, "-KILL");
    Ok(())
}

fn quit_child(child: &mut Option<Child>) {
    let Some(ch) = child.as_mut() else {
        return;
    };
    let pid = ch.id();
    signal(pid, "-TERM");
    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline {
        match ch.try_wait() {
            Ok(Some(_)) => {
                *child = None;
                return;
            }
            Ok(None) => thread::sleep(Duration::from_millis(50)),
            Err(_) => break,
        }
    }
    signal(pid, "-KILL");
    let _ = ch.wait();
    *child = None;
}

fn owned_alive(owned: &mut Option<Child>) -> bool {
    match owned {
        Some(child) => match child.try_wait() {
            Ok(None) => true,
            Ok(Some(_)) => {
                *owned = None;
                false
            }
            Err(_) => false,
        },
        None => false,
    }
}

fn wait_probe_auth_ok(timeout: Duration) -> Option<String> {
    let start = Instant::now();
    while start.elapsed() < timeout {
        if let Some(token) = load_token_from_home() {
            let p = probe_hub("127.0.0.1", HUB_PORT, &token);
            if p.auth == Auth::Ok {
                return Some(token);
            }
        }
        thread::sleep(Duration::from_millis(100));
    }
    None
}

fn decision_label(kind: ApplyKind) -> &'static str {
    match kind {
        ApplyKind::ReuseOwned => "reuse-owned",
        ApplyKind::Spawn => "spawn",
        ApplyKind::Attach => "attach",
    }
}

fn resource_dir_from(app: &tauri::AppHandle) -> Option<PathBuf> {
    use tauri::Manager;
    app.path().resource_dir().ok()
}

fn finish_create(
    resource: Option<&std::path::Path>,
    token: String,
    kind: ApplyKind,
    pid: Option<u32>,
    require_share: bool,
    attach_cursor: bool,
) -> Result<CreateFleetResult, String> {
    let attach = if attach_cursor {
        let existing = crate::attach::read_existing_hub_url();
        let overwrite = existing.as_deref() != Some("127.0.0.1:7380");
        crate::attach::run_local_attach(resource, "127.0.0.1:7380", &token, overwrite, None).ok()
    } else {
        let _ = crate::attach::install_vsix(resource);
        // Read after vsix install. A relay join can set Cursor while that runs.
        let existing = crate::attach::read_existing_hub_url();
        let overwrite = crate::attach::owned_cursor_overwrite(existing.as_deref());
        if should_write_owned_cursor_hub_url(attach_cursor, overwrite) {
            let path = crate::attach::real_cursor_settings_path();
            let _ = crate::attach::apply_cursor_settings(&path, "127.0.0.1:7380", &token, overwrite);
        }
        None
    };
    let share_candidates = pick_share_candidates(&list_ifaces());
    if require_share {
        require_share_candidates(&share_candidates).map_err(|e| e.to_string())?;
    }
    Ok(CreateFleetResult {
        decision: decision_label(kind),
        token,
        share_candidates,
        owned_hub_pid: pid,
        webview_origin: "127.0.0.1:7380".into(),
        attach,
        advertised: false,
        advertise_error: None,
    })
}

fn apply_owned(
    app: &tauri::AppHandle,
    state: &HubState,
    discoverable: bool,
    require_share: bool,
    require_cursor: bool,
    attach_cursor: bool,
) -> Result<CreateFleetResult, String> {
    require_macos_create(host_os()).map_err(|e| e.to_string())?;
    if require_cursor {
        require_cursor_app()?;
    }
    let resource = resource_dir_from(app);
    let mut owned = state.owned.lock().map_err(|_| "lock".to_string())?;
    let alive = owned_alive(&mut owned);
    let port_open = tcp_open("127.0.0.1", HUB_PORT, Duration::from_millis(300));
    let token_now = load_token_from_home();
    let probe = match (port_open, token_now.as_deref()) {
        (true, Some(t)) => probe_hub("127.0.0.1", HUB_PORT, t),
        _ => Probe {
            health_name: None,
            auth: Auth::Skipped,
        },
    };
    let action = decide_occupancy(alive, port_open, probe.health_name.as_deref(), probe.auth);
    let kind = apply_decision(true, action)?;
    let result = match kind {
        ApplyKind::Spawn => {
            let child = spawn_hub(resource.as_deref())?;
            *owned = Some(child);
            let token = wait_probe_auth_ok(Duration::from_secs(5)).ok_or_else(|| {
                quit_child(&mut owned);
                "spawn-timeout".to_string()
            })?;
            let pid = owned.as_ref().map(|c| c.id());
            finish_create(resource.as_deref(), token, kind, pid, require_share, attach_cursor)?
        }
        ApplyKind::Attach => {
            *owned = None;
            let token = load_token_from_home().ok_or_else(|| "token-missing".to_string())?;
            finish_create(resource.as_deref(), token, kind, None, require_share, attach_cursor)?
        }
        ApplyKind::ReuseOwned => {
            let token = load_token_from_home().ok_or_else(|| "token-missing".to_string())?;
            let pid = owned.as_ref().map(|c| c.id());
            finish_create(resource.as_deref(), token, kind, pid, require_share, attach_cursor)?
        }
    };
    drop(owned);
    if let Some(pid) = result.owned_hub_pid {
        keep_awake(state, pid);
    }
    maybe_advertise(result, discoverable, state)
}

#[tauri::command]
pub fn create_fleet(app: tauri::AppHandle, state: tauri::State<'_, HubState>, discoverable: bool) -> Result<CreateFleetResult, String> {
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (&app, &state, discoverable);
        return Err("create-macos-only".into());
    }
    apply_owned(&app, &*state, discoverable, true, true, true)
}

#[tauri::command]
pub fn hub_port_open(origin: String) -> bool {
    let Some((host, port)) = split_hub_origin(&origin) else {
        return false;
    };
    tcp_open(&host, port, Duration::from_secs(3))
}

#[tauri::command]
pub fn ensure_owned_hub(app: tauri::AppHandle, state: tauri::State<'_, HubState>) -> Result<CreateFleetResult, String> {
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (&app, &state);
        return Err("create-macos-only".into());
    }
    apply_owned(&app, &*state, false, false, false, false)
}

fn maybe_advertise(
    mut result: CreateFleetResult,
    discoverable: bool,
    state: &HubState,
) -> Result<CreateFleetResult, String> {
    if !discoverable {
        return Ok(result);
    }
    let Some(ip) = result.share_candidates.first().map(|c| c.ipv4.clone()) else {
        result.advertise_error = Some("advertise-failed".into());
        return Ok(result);
    };
    match mint_join_ticket("127.0.0.1", HUB_PORT, &result.token) {
        Ok(ticket) => match crate::discovery::start_advertise(state, &ip, &ticket) {
            Ok(()) => result.advertised = true,
            Err(_) => result.advertise_error = Some("advertise-failed".into()),
        },
        Err(_) => result.advertise_error = Some("advertise-failed".into()),
    }
    Ok(result)
}

#[tauri::command]
pub async fn start_fleet_browse(app: tauri::AppHandle, state: tauri::State<'_, HubState>) -> Result<(), String> {
    let ips: Vec<String> = pick_share_candidates(&list_ifaces()).into_iter().map(|s| s.ipv4).collect();
    crate::discovery::start_browse(app, &state, ips)
}

#[tauri::command]
pub fn stop_fleet_browse(state: tauri::State<'_, HubState>) -> Result<(), String> {
    crate::discovery::stop_browse(&state);
    Ok(())
}

#[tauri::command]
pub async fn join_fleet(
    app: tauri::AppHandle,
    uri: String,
    state: tauri::State<'_, HubState>,
) -> Result<JoinFleetResult, String> {
    if !state.try_begin_join() {
        return Err("join-in-flight".into());
    }
    let out = join_fleet_inner(&app, &uri);
    state.end_join();
    out
}

fn join_fleet_inner(app: &tauri::AppHandle, uri: &str) -> Result<JoinFleetResult, String> {
    let (host, port, token) = parse_join_uri(uri).map_err(|e| e.to_string())?;
    let shares = pick_share_candidates(&list_ifaces());
    let local_ips: Vec<String> = shares.iter().map(|s| s.ipv4.clone()).collect();
    let (cursor_hub_url, webview_origin, join_self) = resolve_hub_targets(true, &host, port, &local_ips);
    let (probe_host, probe_port) = if join_self {
        ("127.0.0.1", HUB_PORT)
    } else {
        (host.as_str(), port)
    };
    if !tcp_open(probe_host, probe_port, Duration::from_millis(400)) {
        return Err("unreachable".into());
    }
    let token = if crate::discovery::is_join_ticket(&token) {
        let saved = crate::attach::read_existing_creds();
        let fallback = saved_operator_token_for_hub(
            saved.0.as_deref(),
            saved.1.as_deref(),
            probe_host,
            probe_port,
        );
        join_bearer_after_ticket(
            exchange_join_ticket(probe_host, probe_port, &token),
            fallback,
        )?
    } else {
        token
    };
    let probe = probe_hub(probe_host, probe_port, &token);
    let action = decide_occupancy(false, true, probe.health_name.as_deref(), probe.auth);
    match apply_decision(false, action)? {
        ApplyKind::Attach | ApplyKind::ReuseOwned => {
            let existing = crate::attach::read_existing_hub_url();
            let overwrite = if join_self {
                existing.as_deref() != Some("127.0.0.1:7380")
            } else {
                true
            };
            let resource = resource_dir_from(app);
            let attach = crate::attach::run_local_attach(
                resource.as_deref(),
                &cursor_hub_url,
                &token,
                overwrite,
                None,
            )
            .ok();
            Ok(JoinFleetResult {
                webview_origin,
                token,
                cursor_hub_url,
                join_self,
                attach,
            })
        }
        ApplyKind::Spawn => Err(JOIN_MUST_NOT_SPAWN.into()),
    }
}

#[tauri::command]
pub fn quit_owned_hub(state: tauri::State<'_, HubState>) -> Result<(), String> {
    quit_owned_inner(&state);
    Ok(())
}

pub fn quit_owned_inner(state: &HubState) {
    crate::discovery::shutdown(state);
    revoke_join_tickets();
    if let Ok(mut owned) = state.owned.lock() {
        quit_child(&mut owned);
    }
}

pub fn attach_cursor_on_owned(user_initiated: bool) -> bool {
    user_initiated
}

/// HubUrl rewrite is independent of full Cursor attach (hooks). Ensure still writes when overwrite.
pub fn should_write_owned_cursor_hub_url(_attach_cursor: bool, overwrite: bool) -> bool {
    overwrite
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn join_lock_rejects_a_second_caller_until_released() {
        let state = HubState::default();
        assert!(state.try_begin_join());
        assert!(!state.try_begin_join());
        state.end_join();
        assert!(state.try_begin_join());
        state.end_join();
    }

    #[test]
    fn saved_operator_token_matches_lan_hub_only() {
        let tok = "ab".repeat(32);
        assert_eq!(
            saved_operator_token_for_hub(Some("192.168.1.196:7380"), Some(&tok), "192.168.1.196", 7380)
                .as_deref(),
            Some(tok.as_str())
        );
        assert!(saved_operator_token_for_hub(
            Some("192.168.1.196:7380"),
            Some(&tok),
            "10.0.0.2",
            7380
        )
        .is_none());
        assert!(saved_operator_token_for_hub(
            Some("192.168.1.196:7380"),
            Some("jt_"),
            "192.168.1.196",
            7380
        )
        .is_none());
    }

    #[test]
    fn join_bearer_falls_back_when_ticket_unauthorized() {
        let saved = "cd".repeat(32);
        assert_eq!(
            join_bearer_after_ticket(Ok("fresh".into()), Some(saved.clone())).unwrap(),
            "fresh"
        );
        assert_eq!(
            join_bearer_after_ticket(Err("unauthorized".into()), Some(saved.clone())).unwrap(),
            saved
        );
        assert_eq!(
            join_bearer_after_ticket(Err("unauthorized".into()), None).unwrap_err(),
            "unauthorized"
        );
        assert_eq!(
            join_bearer_after_ticket(Err("lock".into()), Some(saved)).unwrap_err(),
            "lock"
        );
    }

    #[test]
    fn create_attaches_cursor_ensure_does_not() {
        assert!(attach_cursor_on_owned(true));
        assert!(!attach_cursor_on_owned(false));
    }

    #[test]
    fn keep_awake_args_hold_idle_and_system_sleep() {
        assert_eq!(
            keep_awake_args(39523),
            vec!["-i", "-s", "-w", "39523"]
        );
    }

    #[test]
    fn watchdog_reuse_holds_one_caffeinate_per_hub_pid() {
        assert_eq!(plan_keep_awake(None, false, 1111), KeepAwakePlan::Spawn);
        assert_eq!(
            plan_keep_awake(Some(1111), true, 1111),
            KeepAwakePlan::Hold
        );
        assert_eq!(
            plan_keep_awake(Some(1111), false, 1111),
            KeepAwakePlan::Spawn
        );
        assert_eq!(
            plan_keep_awake(Some(1111), true, 2222),
            KeepAwakePlan::Spawn
        );
    }

    #[test]
    fn restore_path_surfaces_decision_attach() {
        let action = decide_occupancy(false, true, Some("armada-hub"), Auth::Ok);
        assert_eq!(action, OccupancyAction::Attach);
        assert_eq!(apply_decision(true, action), Ok(ApplyKind::Attach));
        assert_eq!(decision_label(ApplyKind::Attach), "attach");
    }

    #[test]
    fn ensure_rewrites_hub_url_when_overwrite_even_without_full_attach() {
        assert!(should_write_owned_cursor_hub_url(false, true));
        assert!(!should_write_owned_cursor_hub_url(false, false));
        assert!(should_write_owned_cursor_hub_url(true, true));
    }

    #[test]
    fn occupancy_matches_desktop_core() {
        assert_eq!(
            decide_occupancy(true, true, Some("armada-hub"), Auth::Ok),
            OccupancyAction::ReuseOwned
        );
        assert_eq!(
            decide_occupancy(false, false, None, Auth::Skipped),
            OccupancyAction::Spawn
        );
        assert_eq!(
            decide_occupancy(false, true, Some("armada-hub"), Auth::Ok),
            OccupancyAction::Attach
        );
        assert_eq!(
            decide_occupancy(false, true, Some("armada-hub"), Auth::Unauthorized),
            OccupancyAction::BlockForeign
        );
        assert_eq!(
            decide_occupancy(false, true, Some("nginx"), Auth::Skipped),
            OccupancyAction::BlockBusy
        );
        assert_eq!(
            decide_occupancy(false, true, None, Auth::Skipped),
            OccupancyAction::BlockBusy
        );
    }

    #[test]
    fn split_hub_origin_keeps_host_and_port() {
        assert_eq!(
            split_hub_origin("192.168.31.103:7380"),
            Some(("192.168.31.103".into(), 7380))
        );
        assert_eq!(split_hub_origin("  localhost:7380  "), Some(("localhost".into(), 7380)));
        assert_eq!(split_hub_origin("192.168.31.103"), None);
        assert_eq!(split_hub_origin("192.168.31.103:0"), None);
        assert_eq!(split_hub_origin(":7380"), None);
    }

    #[test]
    fn join_must_not_spawn() {
        assert_eq!(apply_decision(false, OccupancyAction::Spawn), Err(JOIN_MUST_NOT_SPAWN));
        assert_eq!(apply_decision(true, OccupancyAction::Spawn), Ok(ApplyKind::Spawn));
        assert_eq!(apply_decision(false, OccupancyAction::Attach), Ok(ApplyKind::Attach));
    }

    #[test]
    fn quit_none_is_noop() {
        assert!(quit_pid(None).is_ok());
    }

    #[test]
    fn quit_terms_owned_pid() {
        let mut child = Command::new("sleep").arg("30").spawn().unwrap();
        let pid = child.id();
        quit_pid(Some(pid)).unwrap();
        let status = child.wait().unwrap();
        assert!(!status.success() || !pid_alive(pid));
        assert!(!pid_alive(pid));
    }

    #[test]
    fn pick_share_drops_docker() {
        let rows = pick_share_candidates(&[
            ("docker0".into(), "172.17.0.1".into()),
            ("en0".into(), "192.168.1.23".into()),
            ("utun4".into(), "10.8.0.2".into()),
        ]);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].ipv4, "192.168.1.23");
        assert!(!rows[0].maybe_unreachable);
    }

    #[test]
    fn parse_join_uri_ok() {
        let token = "a".repeat(64);
        let s = format!("armada://join?hub=192.168.1.23:7380&token={token}");
        let (host, port, t) = parse_join_uri(&s).unwrap();
        assert_eq!(host, "192.168.1.23");
        assert_eq!(port, 7380);
        assert_eq!(t, token);
    }

    #[test]
    fn join_self_loopback() {
        let ips = vec!["192.168.1.23".into()];
        let (cursor, origin, join_self) = resolve_hub_targets(true, "192.168.1.23", 7380, &ips);
        assert!(join_self);
        assert_eq!(cursor, "127.0.0.1:7380");
        assert_eq!(origin, "127.0.0.1:7380");
    }

    #[test]
    fn may_write_requires_health_and_bearer() {
        assert!(!may_write_cursor_settings(&Probe {
            health_name: None,
            auth: Auth::Skipped,
        }));
        assert!(!may_write_cursor_settings(&Probe {
            health_name: Some("armada-hub".into()),
            auth: Auth::Unauthorized,
        }));
        assert!(may_write_cursor_settings(&Probe {
            health_name: Some("armada-hub".into()),
            auth: Auth::Ok,
        }));
    }

    #[test]
    fn create_and_join_results_surface_attach() {
        let attach = crate::attach::LocalAttachResult {
            vsix: "manual-path-shown",
            hooks: "failed",
            settings: "ok",
            hub_url_written: "127.0.0.1:7380".into(),
            vsix_path: Some("/tmp/armada-agent.vsix".into()),
        };
        let created = CreateFleetResult {
            decision: "spawn",
            token: "ab".into(),
            share_candidates: vec![],
            owned_hub_pid: None,
            webview_origin: "127.0.0.1:7380".into(),
            attach: Some(attach),
            advertised: false,
            advertise_error: None,
        };
        let v = serde_json::to_value(&created).unwrap();
        assert_eq!(v["webviewOrigin"], "127.0.0.1:7380");
        assert_eq!(v["attach"]["hooks"], "failed");
        assert_eq!(v["attach"]["vsixPath"], "/tmp/armada-agent.vsix");
        let joined = JoinFleetResult {
            webview_origin: "192.168.1.23:7380".into(),
            token: "ab".into(),
            cursor_hub_url: "192.168.1.23:7380".into(),
            join_self: false,
            attach: None,
        };
        let j = serde_json::to_value(&joined).unwrap();
        assert!(j["attach"].is_null());
        assert_eq!(j["webviewOrigin"], "192.168.1.23:7380");
    }

    fn scratch(label: &str) -> PathBuf {
        let p = env::temp_dir().join(format!(
            "armada-t13-{label}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&p).unwrap();
        p
    }

    fn write_fake_hub(root: &Path) {
        fs::create_dir_all(root.join("src")).unwrap();
        fs::create_dir_all(root.join("web/dist")).unwrap();
        fs::write(root.join("src/index.ts"), "// sidecar entry\n").unwrap();
        fs::write(root.join("web/dist/index.html"), "<!doctype html>\n").unwrap();
    }

    #[test]
    fn hub_root_env_wins_over_bundled_resources() {
        let dir = scratch("env");
        let env_hub = dir.join("dev-hub");
        let res = dir.join("resources");
        write_fake_hub(&env_hub);
        write_fake_hub(&res.join("hub"));
        let got = resolve_hub_root_from(Some(&env_hub), Some(&res)).unwrap();
        assert_eq!(got, env_hub);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn hub_root_uses_bundled_resources_when_env_unset() {
        let dir = scratch("res");
        write_fake_hub(&dir.join("hub"));
        let got = resolve_hub_root_from(None, Some(&dir)).unwrap();
        assert_eq!(got, dir.join("hub"));
        assert!(got.join("src/index.ts").is_file());
        assert!(got.join("web/dist/index.html").is_file());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn hub_root_env_missing_index_is_error_not_resource_fallback() {
        let dir = scratch("missing");
        let env_hub = dir.join("empty-dev");
        fs::create_dir_all(&env_hub).unwrap();
        write_fake_hub(&dir.join("resources/hub"));
        let err = resolve_hub_root_from(Some(&env_hub), Some(&dir.join("resources"))).unwrap_err();
        assert_eq!(err, "hub-root-missing");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn bun_prefers_bundled_binary_over_which() {
        let dir = scratch("bun");
        write_fake_hub(&dir.join("hub"));
        fs::write(dir.join("bun"), b"fake-bun\n").unwrap();
        let got = find_bun_from(None, Some(&dir), false).unwrap();
        assert_eq!(got, dir.join("bun"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn bun_env_wins_over_bundled() {
        let dir = scratch("bun-env");
        fs::write(dir.join("bun"), b"bundled\n").unwrap();
        let custom = dir.join("custom-bun");
        let got = find_bun_from(Some(&custom), Some(&dir), true).unwrap();
        assert_eq!(got, custom);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn create_rejects_windows_and_linux() {
        assert_eq!(require_macos_create("windows"), Err("create-macos-only"));
        assert_eq!(require_macos_create("linux"), Err("create-macos-only"));
        assert_eq!(require_macos_create("macos"), Ok(()));
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn create_cfg_rejects_non_macos_host() {
        assert_eq!(require_macos_create(host_os()), Err("create-macos-only"));
    }

    #[test]
    fn empty_rfc1918_candidates_block_create() {
        let rows = pick_share_candidates(&[
            ("lo0".into(), "127.0.0.1".into()),
            ("docker0".into(), "172.17.0.1".into()),
            ("utun4".into(), "10.8.0.2".into()),
            ("en0".into(), "8.8.8.8".into()),
        ]);
        assert!(rows.is_empty());
        assert_eq!(require_share_candidates(&rows), Err("no-share-ip"));
        let ok = pick_share_candidates(&[("en0".into(), "192.168.1.23".into())]);
        assert_eq!(require_share_candidates(&ok), Ok(()));
    }

    #[test]
    fn bun_release_errors_when_bundled_missing() {
        let dir = scratch("bun-rel");
        write_fake_hub(&dir.join("hub"));
        let err = find_bun_from(None, Some(&dir), false).unwrap_err();
        assert_eq!(err, "bun-missing");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn cursor_app_gate_requires_binary() {
        let missing = PathBuf::from("/no/such/Applications/Cursor.app/Contents/MacOS/Cursor");
        assert_eq!(require_cursor_app_at(&missing), Err("cursor-missing"));
        let dir = scratch("cursor-app");
        let p = dir.join("Cursor");
        fs::write(&p, b"fake\n").unwrap();
        assert_eq!(require_cursor_app_at(&p), Ok(()));
        let renamed = PathBuf::from("/no/such/Applications/Grok Build.app/Contents/MacOS/Cursor");
        assert_eq!(require_any_cursor_app(&[missing.as_path(), renamed.as_path()]), Err("cursor-missing"));
        assert_eq!(require_any_cursor_app(&[missing.as_path(), p.as_path()]), Ok(()));
        let _ = fs::remove_dir_all(&dir);
    }
}
