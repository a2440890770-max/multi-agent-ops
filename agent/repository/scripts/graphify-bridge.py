"""Offline adapter for the pinned Graphify extraction and traversal APIs.

Receives only a host-sanitized staging directory, never a target's config or CLI.
"""
import contextlib
import importlib.metadata
import json
import os
from pathlib import Path
import sys

os.environ["GRAPHIFY_BACKEND"] = "none"
os.environ["GRAPHIFY_QUERY_LOG_DISABLE"] = "1"


def main():
    version = importlib.metadata.version("graphifyy")
    if version != "0.9.105":
        raise RuntimeError("Install graphify-requirements.txt: unsupported Graphify version")
    op, location = sys.argv[1:3]
    if op == "version":
        print(json.dumps({"version": version}))
    elif op == "build":
        from graphify.extract import extract
        # macOS /var is a symlink to /private/var. Graphify canonicalizes its
        # root internally: canonicalize input paths too or source_file loses
        # its directory prefix during portable-path normalization.
        root = Path(location).resolve()
        paths = [root / p for p in json.loads(Path(sys.argv[3]).read_text())]
        # Extractor messages stay out of the JSON protocol. No LLM or clustering.
        with contextlib.redirect_stdout(sys.stderr):
            graph = extract(paths, root=root, cache_root=Path(sys.argv[4]).resolve(), parallel=False)
        Path(sys.argv[5]).write_text(json.dumps(graph, ensure_ascii=False))
        print(json.dumps({"version": version, "nodes": len(graph["nodes"]),
                          "edges": len(graph["edges"]),
                          "failedSources": len(graph.get("failed_sources", [])),
                          "skippedSources": len(graph.get("skipped_sources", []))}))
    elif op == "query":
        import networkx as nx
        from graphify.serve import _query_graph_text
        data = json.loads(Path(location).read_text())
        graph = nx.MultiDiGraph()
        for node in data["nodes"]:
            graph.add_node(node["id"], **{k: v for k, v in node.items() if k != "id"})
        for edge in data["edges"]:
            graph.add_edge(edge["source"], edge["target"],
                           **{k: v for k, v in edge.items() if k not in ("source", "target")})
        query = sys.argv[3]
        seeds = None
        if query in graph:
            seeds = [query]
        elif "::" in query:
            source, symbol = query.rsplit("::", 1)
            normalize = lambda s: s.strip(".() ")
            seeds = [nid for nid, n in graph.nodes(data=True)
                     if n.get("source_file") == source
                     and normalize(n.get("label", "")) == normalize(symbol)]
            if not seeds:
                print("No matching node for path::symbol. Query a concrete symbol and retry with an exact returned node id; do not invent a path.")
                return
        print(_query_graph_text(graph, query, depth=int(sys.argv[4]),
                                token_budget=int(sys.argv[5]), seeds=seeds))
    else:
        raise ValueError("Unknown operation")


if __name__ == "__main__":
    main()
