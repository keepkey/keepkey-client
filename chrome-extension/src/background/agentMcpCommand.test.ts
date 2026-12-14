/**
 * "Copy agent config" must never put the extension's pairing key on the
 * clipboard. Claude Code signs in to KeepKey Desktop with MCP OAuth instead,
 * so its config holds only the URL.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AGENT_MCP_COMMAND } from '../../../pages/side-panel/src/components/agentMcpCommand';

describe('agent MCP command', () => {
  it('adds KeepKey at user scope by URL only', () => {
    expect(AGENT_MCP_COMMAND).toBe('claude mcp add --transport http --scope user keepkey http://localhost:1646/mcp');
  });

  it('carries no credential', () => {
    expect(AGENT_MCP_COMMAND).not.toMatch(/--header|authorization|bearer/i);
    const settings = readFileSync(
      new URL('../../../pages/side-panel/src/components/Settings.tsx', import.meta.url),
      'utf8',
    );
    expect(settings).toContain('writeText(AGENT_MCP_COMMAND)');
    expect(settings).not.toMatch(/Bearer \$\{/);
  });
});
