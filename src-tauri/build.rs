fn main() {
    // `mcp::mcp_compiled()` reads these at compile time: rebuild when the web bundle flavour changes.
    println!("cargo:rerun-if-env-changed=VITE_ENABLE_MCP");
    println!("cargo:rerun-if-env-changed=VITE_ENABLE_AI");
    println!("cargo:rerun-if-changed=mcp-manifest.json");
    tauri_build::build();
}
