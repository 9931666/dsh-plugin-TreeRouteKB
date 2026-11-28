# TreeRouteKB

> **Turn structured data into a map the AI can navigate layer by layer.**

**English** | [简体中文](README.md)

![TreeRouteKB panel](docs/preview.png)

---

## What this is

**Primary use case: database maps.**

Hand an AI an unfamiliar schema and it can only guess table names, write broken SQL,
and iterate through errors. TreeRouteKB turns the schema into a navigable tree, so the
AI knows exactly which table to query and how to join it.

```
trkb_db_import({ dialect: "postgres", host, user, database, title: "shop" })
        ↓
shop
├── Orders    capabilities: place, pay, refund
│   ├── orders (≈830.0k rows)
│   ├── order_items (≈2.4M rows)
│   └── refunds (≈18.0k rows)
├── Products  capabilities: stock, category, price
│   └── products (≈3.2k rows)
└── Views and functions
    └── v_customer_orders   purpose: total, sum | from customers, orders
        ↓
trkb_query({ question: "which products were in the order" })
        ↓
Path: Orders → order_items
Relations: order_id → orders(id)
           product_id → products(id)
```

**No guessing — the join is right there.**

### Why this exists

Nobody memorizes a fifty-table schema. But you still need to know how tables relate
when you inherit a project, change requirements, or debug data.

That is what a tool should solve — and unlike a notes search tool, **it never becomes
obsolete once you learn the structure**.

### Secondary use case: document libraries

Directory trees can be indexed into the same layered navigation. Useful for large
collections (hundreds of MB and up) or for taking over someone else's library.

**Not intended for** small, personally curated note collections — curating them already
solves the problem the tool addresses.

## Capabilities

### Database maps

| Capability | Notes |
|---|---|
| MySQL / PostgreSQL | Both dialects |
| Paste DDL | Output of `mysqldump --no-data` or `pg_dump --schema-only` |
| Direct connection | Calls local `mysqldump` / `pg_dump` — **zero runtime dependencies** |
| Row estimates | Annotates `orders (≈830.0k rows)` so the AI can judge index needs |
| View parsing | Extracts source tables and semantics (SUM→total, COUNT→count) |
| Stored routines | Signatures only |
| Multi-schema | Two levels for one schema; an extra level when several exist |
| Relation expansion | Asking "how are orders and payments related" returns both tables |

### Document libraries

Markdown, plain text, Word (`.docx`), source code, skill packages.

## Performance and dependencies

- **Zero third-party runtime dependencies** — Node.js standard library only
- SQLite via `node:sqlite` (built into Node 22+)
- `.docx` parsed with the built-in ZIP reader
- Database access reuses system CLI clients; no driver is bundled
- Chinese retrieval uses application-level bigram tokenization (FTS5's built-in
  tokenizers handle Chinese badly)

## Quick start

```bash
# 1. Install as a local bundle in the DSH plugin manager

# 2. Build a database map (direct connection)
trkb_db_import({ dialect: "mysql", host: "127.0.0.1", user: "root", database: "shop", title: "shop" })

# Or paste DDL
trkb_db_import({ sql_text: "CREATE TABLE users (...)", title: "shop" })

# 3. Ask
trkb_query({ question: "how are orders and refunds related" })

# 4. Check the environment
trkb_db_check()
```

You can also just tell the agent: *"Here is my schema, build a map for it"* and paste the SQL.

## Interface

After installation a **TreeRouteKB** entry appears in the left sidebar:

- Libraries are labeled **Files** or **Database**; database entries show table count,
  domain count, and how they were imported
- Database maps expand as schema → domain → table
- Document trees expand; **single click previews, double click reveals in the file manager**
- Filename filter, expand all / collapse all

## Known limitations

1. **Structure only** — no SQL is executed and no data rows are read
2. `.pdf` / `.doc` need external tools; only the interface exists today
3. No images, archives, audio/video, Excel, or PowerPoint
4. Every import is a full rebuild; schema changes are not synced incrementally
5. Row counts come from database estimates (`information_schema` / `pg_class`),
   not an exact `count(*)`
6. Single-character Chinese queries retrieve poorly; use two or more characters

## Documentation

- [docs/DETAIL.md](docs/DETAIL.md) — plugin detail page
- [documents/POSITIONING.md](documents/POSITIONING.md) — product positioning and rationale
- [documents/HANDOFF.md](documents/HANDOFF.md) — developer handoff document
- [documents/EXPERIMENT-LOG.md](documents/EXPERIMENT-LOG.md) — comparison experiment log

## Acknowledgements

Design references live in `cankao/`: docshelf-mcp, knowledge-vault, dsh-kb-lite,
dsh-knowledge-lite, dsh-static-kb, and local-knowledge-base.

**This prototype forks none of them** — it borrows only ideas on directory scanning,
index generation, plugin tool binding, and manifest governance.

## License

MIT
