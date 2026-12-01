<div align="center">
  <img src="public/favicon.svg" width="72" height="72" alt="Marmerlade jar logo">
  <h1>Marmerlade</h1>
  <p><strong>All-in-one Diagram, Wiki & Slides maker.</strong></p>
  <p>View, edit, style & animate diagrams, wiki pages and slide decks in Mermaid and Markdown compatible editors! Use with any AI agents for MCP driven generation!</p>
  <p>
    <a href="https://han002x.github.io/marmerlade/"><strong>Open Marmerlade in your browser →</strong></a>
  </p>
  <p>
    <a href="https://www.npmjs.com/package/marmerlade"><img src="https://img.shields.io/npm/v/marmerlade?color=e8833a&label=npm" alt="npm version"></a>
    <img src="https://img.shields.io/badge/node-%E2%89%A522.12-3c873a" alt="Node.js 22.12 or newer">
    <img src="https://img.shields.io/badge/MCP-ready-6b4fbb" alt="Works with MCP assistants">
  </p>
  <p>
    <a href="#try-it-now">Try it</a> ·
    <a href="#let-your-ai-assistant-draw-it">Use with AI</a> ·
    <a href="docs/prompts.md">Prompt library</a> ·
    <a href="docs/usage.md">User guide</a> ·
    <a href="docs/mcp.md">MCP setup</a> ·
    <a href="#contributing">Contribute</a>
  </p>
</div>

![Animated support workflow in Halloween mode with Kiro and GitHub icons](public/04-exported-diagram.gif)

<p align="center"><sub>A support workflow in Halloween mode, exported directly from Marmerlade as an animated GIF.</sub></p>

## Why Marmerlade?

AI has taken over coding, and massive amount of docs are being generated in `Mermaid` & `Markdown` everyday. AI generated docs experiences the same issues.

- **Mermaid can be difficult to read & edit.** AI slop is real, and most diagrams are difficult to read and edit. Marmerlade enables you to move elements, fold away details using `subgraph`, and style the way you like it.
- **Disconnected docs.** Multiple markdown files nested within folders, and mermaid diagram nested within markdown files makes navigating codebase & documentation a headache. Marmerlade makes references between diagrams, wiki pages, slide decks seamless.

## What you can do

| | |
| --- | --- |
| 🧜 **Mermaid first** | Paste Mermaid to start, edit visually on canvas or in source text. Always  |
| ✒️ **Style your way** | Make mermaid even prettier (to your taste)! |
| ▶️ **Animate diagrams** | Animate connections in sequence, step through a flow, or export the loop as a GIF. |
| 🪗 **Fold diagrams** | Nest groups to any depth. Fold a whole level at once, or open one group at a time. |
| 📖 **All-in-one docs, connected wiki & slides** | Link pages & decks to nodes, Markdown compatible (always). |
| 🤖 **AI-native** | Let your AI agent create beautiful documentation. Works directly on marmerlade workspace with marmerlade MCP. |


## Try it now

Open **[han002x.github.io/marmerlade](https://han002x.github.io/marmerlade/)**.
No sign-up or install. Your work data autosaves in your local browser.

Use the product bar to switch between [Diagrams](https://han002x.github.io/marmerlade/#/diagrams),
[Wiki pages](https://han002x.github.io/marmerlade/#/wiki), and
[Slide decks](https://han002x.github.io/marmerlade/#/slides). You can create a page
or deck directly in its own editor and link it to diagram nodes later.

To keep or share a workspace, choose **Export → Workspace file**. You get a
single `.marmerlade.json` file that anyone can open with **Import file**.

## Let your AI assistant draw it

Marmerlade includes a local [MCP](https://modelcontextprotocol.io) server. Your
assistant can create diagrams, write wiki pages, and build slides while you watch
the canvas update in your browser. Everything stays on your machine and saves to
a JSON file in your project.

You need Node.js 22.12 or newer. Open your project in your coding agent and
paste the [codebase mapping prompt](docs/prompts.md#map-a-codebase), or choose
another use case from the [prompt library](docs/prompts.md).

Setup registers the MCP server for that agent, installs the Marmerlade skills
into the agent's skills folder, installs Chromium for previews and exports, and
checks the connection. It backs up any existing configuration before changing
it. Until your agent reloads its MCP servers, `marmerlade call` runs the same
tools from the shell, so one prompt is enough.

| Agent | `--agent` value | MCP config | Skills folder |
| --- | --- | --- | --- |
| Kiro | `kiro` | `.kiro/settings/mcp.json` | `.kiro/skills` |
| Claude Code | `claude` | `.mcp.json` | `.claude/skills` |
| Codex | `codex` | `.codex/config.toml` | `.agents/skills` |
| Cursor | `cursor` | `.cursor/mcp.json` | `.cursor/skills` |
| Antigravity | `antigravity` | `~/.gemini/antigravity/mcp_config.json` | `.agent/skills` |

An agent not in the table can still follow the prompt if it runs shell commands.
Have it use `--agent claude` to get a copy of the skills, then register the MCP
server with [manual configuration](docs/mcp.md#connect-an-assistant).

The agent reads the code, builds a foldable diagram with wiki pages and a
README deck, and opens it in your browser. Changes save to
`docs.mermerlade.json`, so you can commit them with your code. After the
next restart, the MCP tools and skills load directly. Try
[tracing a request flow](docs/prompts.md#trace-an-api-request-or-user-journey),
[planning a feature](docs/prompts.md#plan-a-feature), or
[creating a stakeholder briefing](docs/prompts.md#create-a-stakeholder-briefing).

<details>
<summary><strong>Troubleshooting and other setups</strong></summary>

- **Something isn't connecting?** From your project directory, run
  `npx -y marmerlade@latest doctor --file docs.mermerlade.json`.
- **Updating:** run the setup command from the prompt again with `--replace`,
  then restart your assistant's MCP connection. Setup pins the version it
  installed, so it treats a newer release as a different server.
- **Other MCP clients**, such as Claude Desktop: see
  [manual configuration](docs/mcp.md#connect-an-assistant).
- **Running from a source checkout:** see [build from source](docs/mcp.md#build-from-source)
  and [guided local setup](docs/mcp.md#guided-local-setup).
- The web app and the CLI keep separate workspaces. The web app saves in your
  browser. The CLI saves to the file you pass with `--file`.

</details>

## Take your work anywhere

| Format | What it contains |
| --- | --- |
| `.marmerlade.json` | Everything: diagrams, styling, positions, fold state, wiki pages, and slide decks. |
| Mermaid | Diagram structure and page and deck references. |
| Slide Markdown | A standalone deck with diagrams converted to Mermaid fences, ready for Slidev. Marp needs a Mermaid plugin. |
| PDF | Download a diagram, paginated wiki page, or complete slide deck as a PDF. |
| GIF | Export flow playback as an animated GIF. |
| PowerPoint | Editable flowchart shapes and connectors, sequence diagram pictures, paginated wiki pages, or full decks with speaker notes. |

Mermaid import supports a [flowchart subset](docs/usage.md#mermaid-support),
including subgraphs, classic shapes, labeled edges, and icon metadata. It also
opens [Mermaid sequence diagrams](docs/usage.md#sequence-diagrams) as entities alongside flowcharts on one workspace canvas. Each workspace can hold multiple diagrams of either type.

## Learn more

| Guide | Read it for |
| --- | --- |
| [User guide](docs/usage.md) | Canvas controls, folding, wiki, slides, appearance, and keyboard shortcuts. |
| [MCP and live canvas](docs/mcp.md) | Assistant setup, the tool reference, workspace files, and recovery. |
| [Prompt library](docs/prompts.md) | Prompts for using Marmerlade with coding agents. |
| [Data model](ONTOLOGY.md) | Entities, relationships, Mermaid mapping, and document syntax. |
| [Development](docs/development.md) | Building from source, checks, source layout, and packaging. |
| [Design principles](DESIGN.md) | The UI and architecture principles behind the project. |

## Contributing

Bug reports, documentation fixes, and pull requests are welcome. For bugs,
include steps to reproduce and, if you can, a small Mermaid or JSON example.
Please open an issue to discuss larger changes before you start.

To run Marmerlade locally:

```bash
git clone https://github.com/han002x/marmerlade.git
cd marmerlade
npm install
npm run dev
```

Before opening a pull request, run:

```bash
npm run lint
npm test
npm run test:mcp
npm run build
```

For UI changes, also run the browser tests. See [development](docs/development.md)
for the full checklist.

<sub>Built with React, TypeScript, React Flow, Zustand, Dagre, and Tiptap.</sub>

## License

[MIT](LICENSE)
