// The MCP JSON-RPC dispatcher lives in the shared agent library so the desktop app (`desk2d --mcp`)
// and this Node server answer identically.
export {
  buildDesktopMcpManifest,
  buildMcpManifest,
  createMcpDispatcher,
  DESK2D_DESKTOP_INSTRUCTIONS,
  MCP_DEFAULT_PROTOCOL_VERSION,
  MCP_PROTOCOL_VERSIONS,
  type JsonRpcRequest,
  type JsonRpcResponse,
  type McpManifest,
} from '../src/libs/agent/mcpProtocol';
