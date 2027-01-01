/**
 * A deliberately flawed MCP server: overlapping tools, vague descriptions,
 * ambiguous parameter names. Exists so `npm run demo` shows confusion
 * pairs in seconds without pointing toolscore at anyone's real server.
 */
import { McpServer } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";

const server = new McpServer({ name: "flawed-demo", version: "0.1.0" });

const ok = (text: string) => ({ content: [{ type: "text" as const, text }] });

// Flaw 1: three search tools whose descriptions barely differ.
server.registerTool(
  "search_docs",
  { description: "Search for documents and information", inputSchema: z.object({ query: z.string().describe("what to search") }) },
  async ({ query }) => ok(`docs results for ${query}`)
);
server.registerTool(
  "search_kb",
  { description: "Search the knowledge base for information", inputSchema: z.object({ query: z.string().describe("search query") }) },
  async ({ query }) => ok(`kb results for ${query}`)
);
server.registerTool(
  "find_content",
  { description: "Find content and information in the system", inputSchema: z.object({ text: z.string().describe("text") }) },
  async ({ text }) => ok(`content matching ${text}`)
);

// Flaw 2: create vs add, same verb space, vague nouns.
server.registerTool(
  "create_note",
  { description: "Create a new item", inputSchema: z.object({ title: z.string().describe("title"), body: z.string().describe("body") }) },
  async ({ title }) => ok(`note ${title} created`)
);
server.registerTool(
  "add_document",
  { description: "Add a new item to the system", inputSchema: z.object({ name: z.string().describe("name"), content: z.string().describe("content") }) },
  async ({ name }) => ok(`document ${name} added`)
);

// Flaw 3: user vs account, and a numeric param with a meaningless name.
server.registerTool(
  "get_user",
  { description: "Get information", inputSchema: z.object({ id: z.number().describe("id") }) },
  async ({ id }) => ok(`user ${id}`)
);
server.registerTool(
  "fetch_account",
  { description: "Fetch details", inputSchema: z.object({ num: z.number().describe("number") }) },
  async ({ num }) => ok(`account ${num}`)
);

const transport = new StdioServerTransport();
await server.connect(transport);
