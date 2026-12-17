import { AppBridge, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

/**
 * A tiny MCP Apps host, for working on the card. It does what Claude and
 * ChatGPT do: call the tool, load the ui:// resource into a sandboxed frame,
 * hand over the result, and pass the card's own tool calls to the server.
 */
const query = new URLSearchParams(location.search);
const name = query.get("tool") ?? "check_site";
const args = Object.fromEntries([...query].filter(([key]) => !["tool", "theme"].includes(key)).map(([key, value]) => [key, /^\d+$/.test(value) ? Number(value) : value]));
const theme = query.get("theme") === "dark" ? "dark" : "light";
document.documentElement.dataset.theme = theme;

const client = new Client({ name: "findable-preview", version: "1.0.0" });
await client.connect(new StreamableHTTPClientTransport(new URL("/mcp", location.href)));
const { contents } = await client.readResource({ uri: "ui://findable/report-card.html" });

const frame = document.querySelector("iframe") as HTMLIFrameElement;
const bridge = new AppBridge(client, { name: "findable-preview", version: "1.0.0" }, { serverTools: {}, message: { text: {} }, updateModelContext: { text: {} }, openLinks: {} }, { hostContext: { theme, displayMode: "inline" } });
const log = (line: string) => {
  const item = document.createElement("li");
  item.textContent = line;
  document.querySelector("#log")?.append(item);
};
bridge.addEventListener("sizechange", ({ height }) => {
  if (height) frame.style.height = `${height}px`;
});
bridge.onmessage = ({ content }) => {
  log(`message: ${content.map((block) => ("text" in block ? block.text : "")).join(" ")}`);
  return Promise.resolve({});
};
bridge.onupdatemodelcontext = ({ content }) => {
  log(`model context: ${(content ?? []).map((block) => ("text" in block ? block.text : "")).join(" ")}`);
  return Promise.resolve({});
};
const ready = new Promise<void>((resolve) => bridge.addEventListener("initialized", () => resolve()));
await bridge.connect(new PostMessageTransport(frame.contentWindow as Window, frame.contentWindow as Window));
frame.srcdoc = (contents[0] as { text: string }).text;
await ready;
await bridge.sendToolInput({ arguments: args });
const result = await client.callTool({ name, arguments: args }, { timeout: 120_000 });
await bridge.sendToolResult(result);
document.body.dataset.ready = "true";
