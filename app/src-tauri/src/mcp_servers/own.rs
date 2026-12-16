//! The MCP servers an agent loads from its own config, as that agent sees them for a chat in `cwd`.
//!
//! Claude Code keeps three scopes (<https://docs.claude.com/en/docs/claude-code/mcp#mcp-installation-scopes>):
//!
//! - user: `mcpServers` at the top of `<config dir>/.claude.json`;
//! - local: `projects[<folder>].mcpServers` in the same file, for one folder;
//! - project: `.mcp.json` at the project root, which runs only once approved
//!   (`enableAllProjectMcpServers`, `enabledMcpjsonServers`; `disabledMcpjsonServers` refuses one).
//!
//! `projects[<folder>].disabledMcpServers` turns any of them off for that folder (`/mcp` → Disable).
//! Codex's servers are its `config.toml` layers (names only: see `codex_servers`).
//!
//! yaah passes none of these again (`OwnServers`), and `/mcp` lists them beside its own.

use super::{CODEX_SYSTEM_CONFIG, Env, Server, codex_config_files, codex_home, codex_servers, parse_entry};
use crate::agents;
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex, PoisonError};

/// Which of the agent's own configs a server comes from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Scope {
    /// Claude: every folder (`claude mcp add -s user`).
    User,
    /// Claude: this folder only (`claude mcp add`, the default scope).
    Local,
    /// Claude: the repository's `.mcp.json`.
    Project,
    /// Codex: a `config.toml`.
    Codex,
}

/// One server from the agent's own config.
#[derive(Debug, Clone)]
pub struct OwnServer {
    /// Its name in that config, as the agent reports it.
    pub name: String,
    /// What it starts, when the config says (Codex's are names only).
    pub server: Option<Server>,
    pub scope: Scope,
    /// The file it's in.
    pub path: PathBuf,
    /// Whether the agent starts it for this folder.
    pub enabled: bool,
    /// Why it doesn't, when that isn't simply "turned off".
    pub note: Option<String>,
}

/// The servers the agent `agent` loads itself for a chat in `cwd`.
pub(super) fn of(agent: &agents::Profile, env: &Env, cwd: Option<&Path>) -> Vec<OwnServer> {
    match agent.preset.as_str() {
        "claude" => {
            let dir = agent.config_dir.as_ref().map_or_else(|| env.home.clone(), PathBuf::from);
            claude(&dir, cwd)
        }
        "codex" => {
            let files = codex_config_files(&codex_home(agent, env), Path::new(CODEX_SYSTEM_CONFIG), cwd);
            codex_servers(&files)
                .into_iter()
                .map(|(name, enabled)| OwnServer {
                    name,
                    server: None,
                    scope: Scope::Codex,
                    path: codex_home(agent, env).join("config.toml"),
                    enabled,
                    note: None,
                })
                .collect()
        }
        _ => vec![],
    }
}

/// What yaah reads of a `.claude.json`: the user servers and, per folder, its own servers and switches.
#[derive(Debug, Default)]
struct ClaudeConfig {
    user: Vec<(String, Value)>,
    projects: HashMap<String, ClaudeProject>,
}

#[derive(Debug, Default, Clone)]
struct ClaudeProject {
    servers: Vec<(String, Value)>,
    disabled: Vec<String>,
    mcpjson_all: bool,
    mcpjson_enabled: Vec<String>,
    mcpjson_disabled: Vec<String>,
}

/// `.claude.json`, kept while unchanged on disk: it is often megabytes of history, and read on every Claude
/// `session/new` and `session/load`.
fn read_claude(path: &Path) -> Arc<ClaudeConfig> {
    type Cache = HashMap<PathBuf, (crate::json_file::Stamp, Arc<ClaudeConfig>)>;
    static CACHE: LazyLock<Mutex<Cache>> = LazyLock::new(Default::default);
    let Some(stamp) = crate::json_file::Stamp::of(path) else { return Arc::default() };
    if let Some((s, c)) = CACHE.lock().unwrap_or_else(PoisonError::into_inner).get(path)
        && *s == stamp
    {
        return c.clone();
    }
    let parsed =
        Arc::new(std::fs::read_to_string(path).ok().and_then(|raw| serde_json::from_str::<Value>(&raw).ok()).map_or_default(|v| parse_claude(&v)));
    CACHE.lock().unwrap_or_else(PoisonError::into_inner).insert(path.to_path_buf(), (stamp, parsed.clone()));
    parsed
}

fn parse_claude(v: &Value) -> ClaudeConfig {
    let servers = |m: &Value| m.as_object().into_iter().flatten().map(|(k, v)| (k.clone(), v.clone())).collect::<Vec<_>>();
    let names = |m: &Value| m.as_array().into_iter().flatten().filter_map(|n| n.as_str().map(str::to_owned)).collect::<Vec<_>>();
    let projects = v["projects"]
        .as_object()
        .into_iter()
        .flatten()
        .map(|(folder, p)| {
            let project = ClaudeProject {
                servers: servers(&p["mcpServers"]),
                disabled: names(&p["disabledMcpServers"]),
                mcpjson_all: p["enableAllProjectMcpServers"].as_bool().unwrap_or(false),
                mcpjson_enabled: names(&p["enabledMcpjsonServers"]),
                mcpjson_disabled: names(&p["disabledMcpjsonServers"]),
            };
            (folder.clone(), project)
        })
        .collect();
    ClaudeConfig { user: servers(&v["mcpServers"]), projects }
}

/// A Claude agent's servers for `cwd`: local first, then project, then user (Claude's precedence: a name
/// in a narrower scope hides the same name in a wider one).
fn claude(dir: &Path, cwd: Option<&Path>) -> Vec<OwnServer> {
    let file = dir.join(".claude.json");
    let config = read_claude(&file);
    let project = cwd.and_then(|c| config.projects.get(c.to_string_lossy().as_ref())).cloned().unwrap_or_default();
    let mut out: Vec<OwnServer> = vec![];
    let mut push = |name: &str, v: &Value, scope: Scope, path: &Path, enabled: bool, note: Option<String>| {
        if out.iter().any(|o| o.name == name) {
            return;
        }
        let server = parse_entry(name, v);
        let enabled = enabled && server.as_ref().is_none_or(|s| s.enabled) && !project.disabled.iter().any(|d| d == name);
        out.push(OwnServer { name: name.to_owned(), server, scope, path: path.to_path_buf(), enabled, note });
    };
    for (name, v) in &project.servers {
        push(name, v, Scope::Local, &file, true, None);
    }
    if let Some(mcp_json) = cwd.map(|c| c.join(".mcp.json")).filter(|p| p.is_file())
        && let Ok(raw) = std::fs::read_to_string(&mcp_json)
        && let Ok(v) = serde_json::from_str::<Value>(&raw)
    {
        for (name, entry) in v["mcpServers"].as_object().into_iter().flatten() {
            let refused = project.mcpjson_disabled.iter().any(|n| n == name);
            let approved = !refused && (project.mcpjson_all || project.mcpjson_enabled.iter().any(|n| n == name));
            let note = if refused {
                Some("refused for this folder in Claude".to_owned())
            } else if !approved {
                Some("not approved yet: Claude asks before it runs a server from .mcp.json".to_owned())
            } else {
                None
            };
            push(name, entry, Scope::Project, &mcp_json, approved, note);
        }
    }
    for (name, v) in &config.user {
        push(name, v, Scope::User, &file, true, None);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn dir() -> PathBuf {
        let d = std::env::temp_dir().join(format!("yaah-own-{}", crate::session::random_token()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn claude_reads_every_scope_with_its_switches() {
        let config = dir();
        let repo = dir();
        let cwd = repo.to_string_lossy().into_owned();
        std::fs::write(
            config.join(".claude.json"),
            json!({
                "mcpServers": { "linear": { "type": "http", "url": "https://mcp.linear.app/mcp" }, "shadowed": { "command": "a" } },
                "projects": {
                    cwd.clone(): {
                        "mcpServers": { "shadowed": { "command": "b" }, "off": { "command": "c" } },
                        "disabledMcpServers": ["off"],
                        "enabledMcpjsonServers": ["approved"],
                        "disabledMcpjsonServers": ["refused"]
                    },
                    "/elsewhere": { "mcpServers": { "other": { "command": "d" } } }
                }
            })
            .to_string(),
        )
        .unwrap();
        std::fs::write(
            repo.join(".mcp.json"),
            json!({ "mcpServers": { "approved": { "command": "e" }, "pending": { "command": "f" }, "refused": { "command": "g" } } }).to_string(),
        )
        .unwrap();

        let got = claude(&config, Some(&repo));
        let row = |n: &str| got.iter().find(|o| o.name == n).unwrap_or_else(|| panic!("no {n}"));
        assert_eq!(got.len(), 6, "{got:?}");
        assert_eq!(row("shadowed").scope, Scope::Local);
        assert_eq!(row("shadowed").server.as_ref().unwrap().command, "b");
        assert!(!row("off").enabled);
        assert!(row("approved").enabled);
        assert!(!row("pending").enabled && row("pending").note.as_deref().unwrap().contains("not approved"));
        assert!(!row("refused").enabled);
        assert_eq!(row("linear").scope, Scope::User);
        assert!(got.iter().all(|o| o.name != "other"));

        // Another folder sees only the user servers.
        let elsewhere = claude(&config, Some(Path::new("/nowhere")));
        assert_eq!(elsewhere.iter().map(|o| o.name.as_str()).collect::<Vec<_>>(), ["linear", "shadowed"]);
    }
}
