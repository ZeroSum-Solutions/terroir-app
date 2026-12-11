#!/usr/bin/env python3
"""Read-only MCP initialize, discovery and registry-read smoke test."""

import json
import os
from pathlib import Path
import selectors
import subprocess
import time


ROOT = Path(__file__).resolve().parents[2]


def main():
    process = subprocess.Popen(
        ["bash", str(ROOT / "scripts/mcp/shadcn.sh")],
        cwd=ROOT,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
    )
    selector = selectors.DefaultSelector()
    selector.register(process.stdout, selectors.EVENT_READ)
    pending = b""

    def request(request_id, method, params):
        nonlocal pending
        payload = {"jsonrpc": "2.0", "id": request_id, "method": method, "params": params}
        process.stdin.write(json.dumps(payload).encode() + b"\n")
        process.stdin.flush()
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline:
            while b"\n" in pending:
                line, pending = pending.split(b"\n", 1)
                reply = json.loads(line)
                if reply.get("id") == request_id:
                    if "error" in reply or reply.get("result", {}).get("isError"):
                        raise RuntimeError(f"MCP {method} failed")
                    return reply["result"]
            if not selector.select(max(0, deadline - time.monotonic())):
                break
            chunk = os.read(process.stdout.fileno(), 65536)
            if not chunk:
                raise RuntimeError("MCP server exited before responding")
            pending += chunk
        raise TimeoutError(f"MCP {method} exceeded 60 seconds")

    try:
        initialized = request(1, "initialize", {
            "protocolVersion": "2024-11-05", "capabilities": {},
            "clientInfo": {"name": "terroir-component-probe", "version": "1.0.0"},
        })
        process.stdin.write(b'{"jsonrpc":"2.0","method":"notifications/initialized"}\n')
        process.stdin.flush()
        tools = request(2, "tools/list", {})
        required = {"get_project_registries", "search_items_in_registries", "view_items_in_registries", "get_registry_item_source"}
        names = {tool["name"] for tool in tools["tools"]}
        if not required <= names:
            raise RuntimeError("Required registry tools missing")
        registries = request(3, "tools/call", {"name": "get_project_registries", "arguments": {}})
        configured = "\n".join(item.get("text", "") for item in registries.get("content", []))
        if not all(name in configured for name in ["@react-bits", "@cult-ui", "@cult-ui-pro", "@reactbits-pro", "@reactbits-starter"]):
            raise RuntimeError("Required project registries missing")
        evidence = []
        for number, (registry, item) in enumerate([
            ("@react-bits", "ElasticSlider-TS-TW"), ("@cult-ui", "morph-surface"),
        ], 4):
            result = request(number, "tools/call", {
                "name": "view_items_in_registries", "arguments": {"items": [f"{registry}/{item}"]},
            })
            content = "\n".join(part.get("text", "") for part in result.get("content", []))
            if item not in content or "**Files:**" not in content:
                raise RuntimeError(f"Registry item was not read: {registry}/{item}")
            evidence.append({"registry": registry, "item": item, "read": "passed"})
        for number, item in enumerate([
            "@cult-ui-pro/organic-card-small", "@reactbits-pro/card-6",
            "@reactbits-starter/parallax-pills-css",
        ], 10):
            result = request(number, "tools/call", {
                "name": "get_registry_item_source", "arguments": {"item": item},
            })
            source = json.loads(result["content"][0]["text"])
            if not source.get("files") or not all(file.get("content") for file in source["files"]):
                raise RuntimeError("Selected registry returned no source files")
            evidence.append({"item": item, "read": "source passed",
                             "sourceBytes": source["sourceBytes"],
                             "sourceSha256": source["sourceSha256"],
                             "fileCount": len(source["files"])})
        print(json.dumps({"server": initialized["serverInfo"], "tools": sorted(names), "reads": evidence}, indent=2))
    finally:
        selector.close()
        process.terminate()
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(timeout=5)


if __name__ == "__main__":
    main()
