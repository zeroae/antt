#!/usr/bin/env python3
# PROTOTYPE, throwaway. See README.md in this folder.
"""verify-graph.py <rattle>/antt/mathlib/tools/reach.py [graph.json]: compares what graph.mjs wrote with what upstream's reach.py says each module names, module by module. Run it with python3 -I; it takes a few minutes."""
import json
import sys
from pathlib import Path

if len(sys.argv) < 2:
    sys.exit(__doc__)
reach = Path(sys.argv[1])
graph_file = sys.argv[2] if len(sys.argv) > 2 else Path(__file__).resolve().parents[2] / "work" / "mathlib-split" / "graph.json"
# reach.py's functions, without the command at its end.
source = reach.read_text().split("\nif len(sys.argv) < 3")[0]
scope = {"__file__": str(reach), "__name__": "reach"}
exec(compile(source, str(reach), "exec"), scope)
SRC, named = scope["SRC"], scope["named"]
graph = json.load(open(graph_file))["modules"]
bad = 0
for dotted, module in graph.items():
    file = SRC / (dotted.replace(".", "/") + ".antt")
    theirs = sorted(".".join(f.relative_to(SRC).with_suffix("").parts) for f in named(file) if f != file)
    if theirs != module["imports"]:
        bad += 1
        if bad <= 5:
            print(dotted, "\n  only reach.py:", sorted(set(theirs) - set(module["imports"]))[:5], "\n  only graph.mjs:", sorted(set(module["imports"]) - set(theirs))[:5])
print(f"{len(graph)} modules compared, {bad} differ")
sys.exit(1 if bad else 0)
