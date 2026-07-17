/**
 * A deliberately flawed MCP server: overlapping tools, vague descriptions,
 * ambiguous parameter names. Exists so `npm run demo` shows a bad grade
 * in 60 seconds without pointing toolscore at anyone's real server.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const server = new McpServer({ name: "flawed-demo", version: "0.1.0" });

const ok = (text: string) => ({ content: [{ type: "text" as const, text }] });

// Flaw 1: three search tools whose descriptions barely differ.
server.tool(
  "search_docs",
  "Search for documents and information",
  { query: z.string().describe("what to search") },
  async ({ query }) => ok(`docs results for ${query}`)
);
server.tool(
  "search_kb",
  "Search the knowledge base for information",
  { query: z.string().describe("search query") },
  async ({ query }) => ok(`kb results for ${query}`)
);
server.tool(
  "find_content",
  "Find content and information in the system",
  { text: z.string().describe("text") },
  async ({ text }) => ok(`content matching ${text}`)
);

// Flaw 2: create vs add — same verb space, vague nouns.
server.tool(
  "create_note",
  "Create a new item",
  { title: z.string().describe("title"), body: z.string().describe("body") },
  async ({ title }) => ok(`note ${title} created`)
);
server.tool(
  "add_document",
  "Add a new item to the system",
  { name: z.string().describe("name"), content: z.string().describe("content") },
  async ({ name }) => ok(`document ${name} added`)
);

// Flaw 3: user vs account, and a numeric param with a meaningless name.
server.tool(
  "get_user",
  "Get information",
  { id: z.number().describe("id") },
  async ({ id }) => ok(`user ${id}`)
);
server.tool(
  "fetch_account",
  "Fetch details",
  { num: z.number().describe("number") },
  async ({ num }) => ok(`account ${num}`)
);

const transport = new StdioServerTransport();
await server.connect(transport);
