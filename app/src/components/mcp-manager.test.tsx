// `/mcp` (components/mcp-manager.tsx) on the browser mock: every saved server with its state, and what
// can be done about it (log in through the browser, log out, turn on or off).
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { McpManager } from "@/components/mcp-manager";
import { installBrowserMock } from "@/dev/browser-mock";
import { mcpApi } from "@/lib/api";

async function open() {
  installBrowserMock({ delay: 0 });
  await mcpApi.save({
    original: null,
    name: "notion",
    transport: "http",
    commandLine: "",
    env: {},
    url: "https://mcp.notion.example/mcp",
    headers: {},
    enabled: true,
    agents: [],
  });
  const user = userEvent.setup();
  render(<McpManager open onClose={() => {}} />);
  const list = await screen.findByRole("list", { name: "MCP servers" });
  await waitFor(() => expect(list).toHaveAttribute("aria-busy", "false"));
  return { user, list };
}

const row = (list: HTMLElement, name: string) => within(list).getByRole("button", { name: new RegExp(name) });

describe("/mcp", () => {
  it("lists every server with how it is doing", async () => {
    const { list } = await open();
    expect(row(list, "filesystem")).toHaveTextContent("2 tools");
    expect(row(list, "sqlite")).toHaveTextContent("disabled");
    expect(row(list, "notion")).toHaveTextContent("needs authentication");
  });

  it("logs in to a server that needs it, then logs out again", async () => {
    const { user, list } = await open();
    await user.click(row(list, "notion"));
    await user.click(screen.getByRole("button", { name: "Log in" }));
    await waitFor(() => expect(row(list, "notion")).toHaveTextContent("2 tools"), { timeout: 4000 });
    // The server stays open while it reconnects.
    expect(await screen.findByText(/logged in by yaah/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Log out" }));
    await waitFor(() => expect(row(list, "notion")).toHaveTextContent("needs authentication"));
  });

  it("turns a disabled server on", async () => {
    const { user, list } = await open();
    await user.click(row(list, "sqlite"));
    await user.click(screen.getByRole("button", { name: "Turn on" }));
    await waitFor(() => expect(row(list, "sqlite")).not.toHaveTextContent("disabled"));
  });

  it("starts with the keyboard on the list", async () => {
    const { list } = await open();
    await waitFor(() => expect(row(list, "filesystem")).toHaveFocus());
  });
});

describe("/mcp from a chat", () => {
  async function openInChat() {
    installBrowserMock({ delay: 0 });
    const user = userEvent.setup();
    render(<McpManager open sessionId="chat-1" onClose={() => {}} />);
    const list = await screen.findByRole("list", { name: "MCP servers" });
    await waitFor(() => expect(list).toHaveAttribute("aria-busy", "false"));
    return { user, list };
  }

  it("shows what the chat's agent runs, its own servers and reported connectors included, and why the rest doesn't run", async () => {
    const { user, list } = await openInChat();
    expect(screen.getByRole("heading", { name: "MCP servers in this chat" })).toBeInTheDocument();
    expect(row(list, "sentry")).toHaveTextContent("Claude · all folders");
    expect(row(list, "sentry")).toHaveTextContent("run by Claude");
    expect(row(list, "postgres")).toHaveTextContent("Claude · this folder");
    expect(row(list, "claude.ai Gmail")).toHaveTextContent("needs authentication");
    expect(screen.getByText(/1 with a problem/)).toBeInTheDocument();

    // yaah's linear is shadowed by Claude's own copy: listed under "Not used", with the reason.
    const yaahLinear = within(list)
      .getAllByRole("button", { name: /linear/ })
      .find((b) => b.textContent?.includes("yaah"))!;
    expect(yaahLinear).toHaveTextContent("not used here");
    const rows = within(list)
      .getAllByRole("button", { expanded: false })
      .map((b) => b.textContent);
    expect(rows.indexOf(yaahLinear.textContent)).toBeGreaterThan(rows.findIndex((t) => t?.includes("postgres")));
    await user.click(yaahLinear);
    expect(screen.getByText(/Claude runs its own copy, `linear` from its config for this folder/)).toBeInTheDocument();

    // A failing server in the chat offers restarting the agent.
    expect(screen.getByRole("button", { name: /Restart Claude/ })).toBeInTheDocument();
  });

  it("takes a server over from Claude's user config, then asks to restart Claude", async () => {
    const { user, list } = await openInChat();
    await user.click(row(list, "sentry"));
    await user.click(screen.getByRole("button", { name: "Let yaah manage it" }));
    await waitFor(() => expect(within(list).getByRole("button", { name: /sentry/ })).toHaveTextContent("yaah"));
    expect(screen.getByText(/restart it to use the change/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Restart Claude/ }));
    expect(await screen.findByText(/Claude restarted/)).toBeInTheDocument();
  });
});
