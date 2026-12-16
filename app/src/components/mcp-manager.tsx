// `/mcp`: the MCP servers, as the CLI's "Manage MCP servers" shows them: each one's state (connected with
// its tools, needs a login, failed, off) and what can be done about it. Opened from a chat, it shows what
// that chat's agent actually runs: the servers in the agent's own config (Claude's user, folder and
// .mcp.json scopes, Codex's config.toml), yaah's that are given to it, and why the others aren't, with
// what the chat itself reported when it started (a failure, a sign-in a claude.ai connector wants).
// Rust connects to every server and runs the OAuth flow (mcp_servers.rs, mcp_oauth.rs, data_commands.rs
// `mcp_chat_status`); this shows the result.
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import {
  AlertTriangle,
  ArrowDownToLine,
  Check,
  CircleDashed,
  CircleSlash,
  Loader2,
  LogIn,
  LogOut,
  RefreshCw,
  RotateCcw,
  Settings,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { ErrorText } from "@/components/error-text";
import { api, mcpApi, type McpChatStatus, type McpStatus } from "@/lib/api";
import { openSettings } from "@/lib/app-events";
import { compactPath, plural } from "@/lib/format";
import { cn } from "@/lib/utils";

const GLYPH: Record<McpStatus["state"], React.ReactNode> = {
  connected: <Check className="size-4 text-green-600 dark:text-green-400" aria-hidden />,
  "needs-login": <AlertTriangle className="size-4 text-amber-600 dark:text-amber-400" aria-hidden />,
  failed: <X className="size-4 text-destructive" aria-hidden />,
  disabled: <CircleSlash className="size-4 text-muted-foreground" aria-hidden />,
  agent: <CircleDashed className="size-4 text-muted-foreground" aria-hidden />,
  unused: <CircleSlash className="size-4 text-muted-foreground" aria-hidden />,
};

/** The state as the right-hand column says it. */
const summary = (s: McpStatus, agent: string) =>
  s.state === "connected"
    ? plural(s.tools.length, "tool")
    : s.state === "needs-login"
      ? "needs authentication"
      : s.state === "failed"
        ? "failed"
        : s.state === "agent"
          ? `run by ${agent}`
          : s.state === "unused"
            ? "not used here"
            : "disabled";

/** Where a server comes from, as its badge says it. */
function origin(s: McpStatus, agent: string) {
  if (s.origin === "yaah") return "yaah";
  if (s.origin === "reported") return agent;
  return s.scope === "user"
    ? `${agent} · all folders`
    : s.scope === "local"
      ? `${agent} · this folder`
      : s.scope === "project"
        ? ".mcp.json"
        : `${agent} config`;
}

export function McpManager({ open, sessionId, onClose }: { open: boolean; sessionId?: string; onClose: () => void }) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex max-h-[85vh] w-[min(46rem,94vw)] max-w-none flex-col gap-3 sm:max-w-none">
        {/* Mounted while open, so each opening starts fresh and connects again. */}
        <Body sessionId={sessionId} onClose={onClose} />
      </DialogContent>
    </Dialog>
  );
}

function Body({ sessionId, onClose }: { sessionId?: string; onClose: () => void }) {
  const [chat, setChat] = useState<Omit<McpChatStatus, "servers"> | null>(null);
  const [servers, setServers] = useState<McpStatus[] | null>(null);
  const [selected, setSelected] = useState(0);
  const [expanded, setExpanded] = useState<string | null>(null);
  /** The server being logged in, logged out or switched, so its buttons wait. */
  const [busy, setBusy] = useState<{ name: string; what: string } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [round, setRound] = useState(0);
  /** Something changed that the running agent only picks up when it starts again. */
  const [stale, setStale] = useState(false);
  const [restarted, setRestarted] = useState(false);
  const list = useRef<HTMLUListElement>(null);

  useEffect(() => {
    let current = true;
    const load = sessionId
      ? mcpApi.chatStatus(sessionId).then(({ servers, ...agent }) => {
          if (current) setChat(agent);
          return servers;
        })
      : mcpApi.status();
    load.then(
      (s) => current && setServers(s),
      (e: unknown) => {
        if (!current) return;
        setError(e);
        setServers([]);
      },
    );
    return () => {
      current = false;
    };
  }, [round, sessionId]);
  // Once the servers are in, the keyboard is on the list (↑/↓ move through it, Enter opens a server).
  useEffect(() => {
    if (servers?.length) list.current?.querySelector<HTMLElement>("[data-mcp-row]")?.focus();
  }, [servers?.length]);
  /** Connect to everything again. */
  const load = () => {
    setServers(null);
    setRound((r) => r + 1);
  };

  const run = (name: string, what: string, action: () => Promise<unknown>, changes = true) => {
    setError(null);
    setBusy({ name, what });
    action()
      .then(() => changes && setStale(true))
      .catch(setError)
      .finally(() => {
        setBusy(null);
        load();
      });
  };
  const logIn = (s: McpStatus) => run(s.name, "Waiting for the browser…", () => mcpApi.login(s.name));
  const logOut = (s: McpStatus) => run(s.name, "Logging out…", () => mcpApi.logout(s.name));
  const toggle = (s: McpStatus) => run(s.name, s.enabled ? "Turning off…" : "Turning on…", () => mcpApi.setEnabled(s.name, !s.enabled));
  const takeOver = (s: McpStatus) => sessionId && run(s.name, "Moving to yaah…", () => mcpApi.moveToYaah(sessionId, s.name));
  const restart = () => {
    if (!chat) return;
    setError(null);
    setBusy({ name: "", what: "restart" });
    api
      .restartAgents([chat.agentId])
      .then(() => {
        setStale(false);
        setRestarted(true);
      })
      .catch(setError)
      .finally(() => setBusy(null));
  };

  const agent = chat?.agentLabel ?? "the agent";
  // In a chat: what runs first, then what doesn't and why. Outside one: yaah's list as it is.
  const ordered = servers && chat ? [...servers.filter((s) => s.used), ...servers.filter((s) => !s.used)] : servers;
  const firstUnused = ordered?.findIndex((s) => !s.used) ?? -1;
  const failing = servers?.filter((s) => s.used && (s.state === "failed" || s.state === "needs-login")).length ?? 0;

  const onKeyDown = (e: KeyboardEvent) => {
    if (!ordered?.length || (e.target instanceof HTMLElement && e.target.closest("[data-mcp-actions]"))) return;
    const to = (i: number) => {
      e.preventDefault();
      const next = Math.max(0, Math.min(ordered.length - 1, i));
      setSelected(next);
      list.current?.querySelectorAll<HTMLElement>("[data-mcp-row]")[next]?.focus();
    };
    if (e.key === "ArrowDown") to(selected + 1);
    else if (e.key === "ArrowUp") to(selected - 1);
    else if (e.key === "Home") to(0);
    else if (e.key === "End") to(ordered.length - 1);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3" onKeyDown={onKeyDown}>
      <div className="flex flex-col gap-0.5 pr-6">
        <DialogTitle>{sessionId ? "MCP servers in this chat" : "Manage MCP servers"}</DialogTitle>
        <DialogDescription>
          {!servers
            ? "Connecting…"
            : chat
              ? `${agent}: ${plural(servers.filter((s) => s.used).length, "server")} in this chat${failing ? `, ${failing} with a problem` : ""}`
              : `${plural(servers.length, "server")} · the ones yaah gives your agents (Settings → MCP servers)`}
        </DialogDescription>
      </div>
      <ul ref={list} className="-mx-1 flex min-h-0 flex-1 flex-col overflow-y-auto" aria-label="MCP servers" aria-busy={servers === null}>
        {servers === null && (
          <li className="flex items-center gap-2 px-2 py-6 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" aria-hidden /> Connecting to your servers…
          </li>
        )}
        {servers?.length === 0 && !error && (
          <li className="px-2 py-6 text-sm text-muted-foreground">
            No servers yet. Add Stripe, Cloudflare, Linear and more from the catalog in Settings → MCP servers, or import the ones from Claude Code
            there.
          </li>
        )}
        {ordered?.map((s, i) => {
          const key = `${s.origin}:${s.name}`;
          const isOpen = expanded === key;
          const mine = busy?.name === s.name;
          return (
            <li key={key} className={cn("rounded-md", i === selected && "bg-muted/60")}>
              {chat && i === firstUnused && (
                <p role="presentation" className="mt-2 border-t px-2 pt-2 pb-1 text-xs font-medium text-muted-foreground">
                  Not used in this chat
                </p>
              )}
              <button
                type="button"
                data-mcp-row
                aria-expanded={isOpen}
                tabIndex={i === selected ? 0 : -1}
                onFocus={() => setSelected(i)}
                onClick={() => setExpanded(isOpen ? null : key)}
                className={cn(
                  "flex w-full items-center gap-3 rounded-md px-2 py-1.5 text-left text-sm focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none",
                  !s.used && "text-muted-foreground",
                )}
              >
                {mine ? <Loader2 className="size-4 animate-spin text-muted-foreground" aria-hidden /> : GLYPH[s.state]}
                <span className="min-w-0 flex-1 truncate font-mono">{s.name}</span>
                {chat && (
                  <Badge variant="outline" className="shrink-0 font-normal text-muted-foreground">
                    {origin(s, agent)}
                  </Badge>
                )}
                <span className={cn("shrink-0 text-xs", s.state === "needs-login" ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground")}>
                  {mine ? busy.what : summary(s, agent)}
                </span>
              </button>
              {isOpen && (
                <div data-mcp-actions className="flex flex-col gap-2 px-9 pb-2 text-xs">
                  <p className="text-muted-foreground">
                    {s.transport === "stdio" ? "Local command" : s.transport === "http" ? "HTTP server" : "SSE server"}
                    {s.origin === "yaah" ? " · from yaah's list" : s.path ? ` · in ${compactPath(s.path)}` : ""}
                    {s.loggedIn && " · logged in by yaah"}
                  </p>
                  {s.note && <p className="[overflow-wrap:anywhere]">{s.note}</p>}
                  {s.reported && (
                    <p className="[overflow-wrap:anywhere] text-muted-foreground">
                      This chat reported: <span className="text-foreground">{s.reported.title}</span>
                      {s.reported.description && ` (${s.reported.description})`}
                    </p>
                  )}
                  {s.detail && <p className="[overflow-wrap:anywhere] text-muted-foreground">{s.detail}</p>}
                  {s.tools.length > 0 && (
                    <p className="max-h-24 overflow-y-auto font-mono [overflow-wrap:anywhere] text-muted-foreground">
                      {s.tools.map((t) => t.name).join(", ")}
                    </p>
                  )}
                  {s.origin === "agent" && s.movable && (
                    <p className="text-muted-foreground">
                      Let yaah manage it to log in, turn it on or off and see when it fails from here: yaah adds it to its own list for {agent} and
                      removes it from {agent}&apos;s config (`claude mcp remove`).
                    </p>
                  )}
                  <div className="flex flex-wrap gap-1.5">
                    {s.origin === "yaah" && s.transport === "http" && s.enabled && !s.loggedIn && (
                      <Button size="xs" variant={s.state === "needs-login" ? "default" : "outline"} disabled={!!busy} onClick={() => logIn(s)}>
                        <LogIn /> Log in
                      </Button>
                    )}
                    {s.origin === "yaah" && s.transport === "http" && s.loggedIn && (
                      <>
                        <Button size="xs" variant="outline" disabled={!!busy} onClick={() => logIn(s)}>
                          <LogIn /> Log in again
                        </Button>
                        <Button size="xs" variant="outline" disabled={!!busy} onClick={() => logOut(s)}>
                          <LogOut /> Log out
                        </Button>
                      </>
                    )}
                    {s.origin === "agent" && s.movable && (
                      <Button size="xs" variant={s.state === "needs-login" ? "default" : "outline"} disabled={!!busy} onClick={() => takeOver(s)}>
                        <ArrowDownToLine /> Let yaah manage it
                      </Button>
                    )}
                    <Button size="xs" variant="outline" disabled={!!busy} onClick={load}>
                      <RefreshCw /> Check again
                    </Button>
                    {s.origin === "yaah" && (
                      <>
                        <Button size="xs" variant="outline" disabled={!!busy} onClick={() => toggle(s)}>
                          {s.enabled ? "Turn off" : "Turn on"}
                        </Button>
                        <Button
                          size="xs"
                          variant="ghost"
                          onClick={() => {
                            onClose();
                            openSettings("mcp");
                          }}
                        >
                          <Settings /> Edit in Settings
                        </Button>
                      </>
                    )}
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <ErrorText error={error} />
      {chat?.running && (stale || failing > 0) && !restarted && (
        <div className="flex items-center gap-3 rounded-md border bg-muted/40 px-3 py-2 text-xs">
          <p className="min-w-0 flex-1">
            {stale
              ? `${agent} starts its MCP servers when it starts: restart it to use the change.`
              : `Fixed something? ${agent} starts its MCP servers when it starts: restart it to connect again.`}{" "}
            <span className="text-muted-foreground">Every chat with {agent} reconnects with its next message.</span>
          </p>
          <Button size="xs" variant={stale ? "default" : "outline"} disabled={!!busy} onClick={restart}>
            {busy?.what === "restart" ? <Loader2 className="animate-spin" /> : <RotateCcw />} Restart {agent}
          </Button>
        </div>
      )}
      {restarted && <p className="text-xs text-muted-foreground">{agent} restarted: this chat starts its servers again with its next message.</p>}
      <p className="text-xs text-muted-foreground">
        ↑/↓ to move · Enter to open a server · Esc to close.
        {chat
          ? ` What ${agent} brings itself (claude.ai connectors, say) shows once a chat reports it, and only ${agent} can change it.`
          : " Open /mcp from a chat to see what its agent runs, its own servers included."}
      </p>
    </div>
  );
}
