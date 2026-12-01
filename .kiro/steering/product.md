# Product

marmerlade is an all-in-one diagram, wiki and slides maker for AI-generated Mermaid and Markdown docs. It makes those docs easy to read and edit (move, fold, style) and connects them (diagrams link to wiki pages and slide decks). Agents drive it through the marmerlade MCP server.

- Mermaid and Markdown compatible, always: diagrams round-trip with Mermaid; wiki pages and decks are Markdown.
- Groups are nodes with children; they fold/unfold like origami sheets, arbitrary depth.
- Wiki pages and slide decks link to diagram nodes and embed live diagrams.
- Mermaid source and canvas stay in sync live; the Tree panel mirrors subgraph nesting.
- The workspace autosaves to localStorage and exports as `.marmerlade.json`.
- Hand-drawn look via roughjs; dark/light themes via CSS variables.

Reference docs: #[[file:README.md]], #[[file:DESIGN.md]], #[[file:north_star.md]], #[[file:roadmap.md]], #[[file:tasks.md]].
Design bar: simple purpose, architecture, design and implementation; no filler text.
