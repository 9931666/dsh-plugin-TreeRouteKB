# TreeRouteKB

> **Routing-first local knowledge navigation** — instead of pouring your documents into the conversation, give the AI a layered navigation map and let it dereference layer by layer, reading only what it needs.

**English** | [简体中文](README.md)

---

## What this is

Local knowledge bases have traditionally taken one of two paths: **dump everything in** (context blowup, runaway token cost) or **flat RAG** (no human-controllable domain boundaries; the index swells into another pile of ungovernable text).

TreeRouteKB takes a third path: **routing first**.

- **At build time** — documents are clustered into virtual partitions and a layered navigation map is generated bottom-up. Every node carries capability tags, exclusion tags, trigger hints, and a token budget.
- **At query time** — the AI starts from the root map, dereferences layer by layer, narrows candidates layer by layer, and only runs local retrieval at a leaf once a branch is locked.
- **Auditable throughout** — every query returns its navigation path: which layers were read, which branch was chosen, why, and with what confidence.

## Three size tiers, three kinds of value

| Tier | Position | What you get |
|---|---|---|
| **Small** (≤ tens of MB) | Transparency / demo / onboarding | See exactly what the AI read at each step and why it picked that branch |
| **Middle** (hundreds of MB ~ a few GB) | Measurable gains begin | Token savings become obvious from this tier up |
| **Large** (≥ 10 GB) | The only viable option | At this size, retrieval without routing simply doesn't run |

## Highlights

- **Virtual partitions** — partitions are a logical structure created by clustering. Your original directory tree is **never modified** and no files are moved.
- **External index** — all indexes live under `~/.trkb/`. **Your document directory receives zero writes.**
- **Chinese-first** — ships with a CJK-aware bigram tokenizer (FTS5's built-in tokenizers handle Chinese badly).
- **Zero dependencies** — Node.js standard library only. SQLite comes from `node:sqlite`; `.docx` is parsed with `zlib` and a built-in ZIP reader.
- **Dual-track index** — JSON manifests for machines, structured Markdown for humans.
- **Ingest depth dial** — `quick` / `standard` / `deep`, trading build time against index quality.

## Supported formats

**Works out of the box**: Markdown, plain text, Word (`.docx`), reStructuredText, common source code and config files, and **skill packages** (a directory containing `SKILL.md`).

**Needs an external tool**: `.pdf`, `.doc` (interface only in this version; not yet parsed).

**Explicitly unsupported**: images, scanned documents, archives, audio/video, binaries, database files, Excel, PowerPoint, Jupyter notebooks, LaTeX.

## Quick start

```bash
# 1. Install as a local bundle in the DSH plugin manager

# 2. Build an index
trkb_init({ library_path: "D:/my-notes", depth: "standard" })

# 3. Query it
trkb_query({ question: "how does red-black tree deletion work" })

# 4. Inspect status
trkb_status()
```

You can also just tell the agent: *"Build a knowledge base for `D:\my-notes`."*

## Tool interface

### `trkb_init` — build or rebuild

```json
{
  "library_path": "D:/my-notes",
  "depth": "quick | standard | deep"
}
```

### `trkb_query` — routed query

```json
{
  "question": "how does red-black tree deletion work",
  "mode": "route | flat | both",
  "limit": 8
}
```

`mode` values:
- `route` (default) — layered navigation
- `flat` — whole-library retrieval (baseline)
- `both` — side-by-side comparison with token ratio and recall coverage

### `trkb_status` — library status

```json
{ "library_id": "optional; inspect a single library" }
```

## Project status

**v0.1.0 — prototype works, but the core benefit is not yet validated on real corpora.**

Implemented: scanning, normalization, partitioning, layered manifests, routed queries, the flat baseline, and the DSH panel.

**Measured result so far** (see [EXPERIMENT-LOG.md](EXPERIMENT-LOG.md)): on a 3 MB code corpus the routed query had a token ratio of 1.19 and recall coverage of 0.425 — **below the design targets**. The corpus had only three partitions with fuzzy semantic boundaries, so routing could not narrow candidates meaningfully. **This result does not generalize to large Chinese corpora.**

## Known limitations

1. No support for images, scans, archives, audio/video, Office formats (except `.docx`), or database files.
2. Single files larger than 10 MB of text are skipped.
3. Moving or copying a library is not detected automatically; rebuild it.
4. The model can bypass the routing tool and read files directly — that is intended. Routing is the fast path; direct reading is the fallback.
5. Every build is a full rebuild; incremental updates are not implemented yet.
6. `.docx` text extraction drops table structure, styling, and images.
7. Single-character Chinese queries (e.g. just "树") may retrieve poorly; use two or more characters.

## Documentation

- [v0-SCOPE.md](v0-SCOPE.md) — v0 scope, protocol specification, CJK tokenizer measurements
- [DEFERRED.md](DEFERRED.md) — decision archive for deferred features (what, why, and how to add later)
- [EXPERIMENT-LOG.md](EXPERIMENT-LOG.md) — comparison experiment record, including the results that missed their targets

## Acknowledgements

Design references live in `cankao/`: docshelf-mcp, knowledge-vault, dsh-kb-lite, dsh-knowledge-lite, dsh-static-kb, and local-knowledge-base.

**This prototype forks none of them** — it borrows only their ideas on directory scanning, index generation, plugin tool binding, and manifest governance.

## License

MIT
