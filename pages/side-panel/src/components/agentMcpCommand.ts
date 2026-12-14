// Claude Code signs in to KeepKey Desktop with MCP OAuth (run /mcp, approve in
// Desktop), so the command holds only the URL — never a pairing key.
export const AGENT_MCP_COMMAND = 'claude mcp add --transport http --scope user keepkey http://localhost:1646/mcp';
