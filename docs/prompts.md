# Prompt library

[Back to the README](../README.md) · [MCP setup and tool reference](mcp.md)

Copy a prompt into your coding agent while it is working in your project.
Replace placeholders in square brackets with your own topic, files, or requirements.
The agent fills in the angle-bracketed values in the setup commands.
The prompts work with either connected Marmerlade MCP tools or the `npx` CLI.

If Marmerlade is already connected to the intended workspace, paste any use case
below directly. Otherwise, prepend the following setup prompt to your chosen
use case. The codebase mapping prompt already includes its own setup instructions.
You need Node.js 22.12 or newer.

> Set up Marmerlade for yourself using `npx -y marmerlade@latest setup --with-browser --file <workspace>.marmerlade.json --host <you>`.
> Choose your own host (`kiro`, `claude`, `codex`, `cursor`, or `antigravity`) and a workspace filename appropriate to my project. Reuse my intended workspace if it already exists.
> Read the installed `marmerlade-director` and `marmerlade-docs` skills at the paths setup prints. Follow the skill relevant to my task.
> Use MCP tools when connected, or `npx -y marmerlade@latest call <tool> '<json>' --file <workspace>.marmerlade.json` until the connection is available.
> Inspect the saved workspace and rendered previews before finishing. Preserve unrelated content. Open the finished view with `open_workspace` if the MCP server stays running; otherwise use `npx -y marmerlade@latest serve --file <workspace>.marmerlade.json --open` and navigate to the finished view. Use only one server per workspace, and give me the file path and reachable URL.

## Software development

### Map a codebase

Open your project in your coding agent and paste this prompt:

> If Marmerlade is not already connected to my architecture workspace, set it up for yourself: run `npx -y marmerlade@latest setup --with-browser --file architecture.marmerlade.json --host <you>`,
> where `<you>` is `kiro`, `claude`, `codex`, `cursor`, or `antigravity`,
> whichever agent you are. Then read the `marmerlade-codebase-map` SKILL.md
> installed by setup, and follow it to map this repository. Use the
> Marmerlade MCP tools if they're connected; otherwise run the same tools with
> `npx -y marmerlade@latest call <tool> '<json>' --file architecture.marmerlade.json`.
> Finish by opening the README deck through the persistent MCP connection or
> standalone server, and give me the workspace file path and reachable URL.

### Refresh architecture documentation

> Use `marmerlade-codebase-map` to refresh my existing architecture workspace for [branch, commit range, or changed subsystem]. Inspect the changed code and affected callers, then update the corresponding nodes, edges, wiki pages, and decks. Keep existing entity IDs, positions, styles, and links wherever possible. Verify the affected diagrams and documents, and summarize which parts of the map changed and why.

### Trace an API request or user journey

> Use Marmerlade to trace [API endpoint or user action] from entry point to result. Follow the actual code through the UI or API, validation, service logic, storage, and relevant external dependencies. Create a Mermaid sequence diagram for the order of calls and a foldable flowchart for decisions and failure paths. Link wiki explanations to the relevant components and cite source paths. Add a short slide walkthrough with live diagram embeds, then open it for me.

### Plan a feature

> Create a Marmerlade design workspace for [feature or requirement]. Inspect how the current system works, then draw separate diagrams for the current and proposed behavior. Show the affected modules, data flow, and integration points. Write a linked wiki page covering requirements, implementation phases, edge cases, and acceptance criteria. Mark assumptions and decisions that are still open. Keep the proposed design separate from the existing architecture.

### Compare architecture options

> Help me decide between [option A] and [option B] for [problem]. Create one diagram for each option with comparable scope and detail. Add a wiki page explaining the constraints, tradeoffs, operational costs, risks, and evidence behind each option. Build a short decision deck with the diagrams, a recommendation, and the conditions under which you would choose differently. Flag estimates as estimates.

### Onboard a new developer

> Create a Marmerlade onboarding guide for a developer joining this repository. Start with a foldable map of the major components and link wiki pages for local setup, project conventions, common development tasks, and where to find tests. Trace one representative user journey from the interface to persistence. Create a deck that walks a new teammate through the system in a useful reading order, with links to deeper explanations. Verify commands and source references against the repository.

### Explain a database and its data flow

> Use the schema, migrations, models, and application code to document [database or data domain] in Marmerlade. Group related entities and label their relationships, including keys and cardinality where the sources establish them. Draw a separate flowchart for how records are created, read, updated, and deleted. Link wiki pages covering ownership, constraints, and important queries. Use a supported flowchart for the entity map and distinguish confirmed relationships from assumptions.

## Processes and knowledge

### Document a business process

> Use `marmerlade-director` to document [business process, such as customer onboarding or invoice approval] from [process notes or source documents]. Create a foldable workflow grouped by team or stage. Label decisions, handoffs, approval points, exceptions, and the final outcome. Link wiki pages for each major stage with responsibilities, inputs, outputs, and procedures. Include a process index and a readable overview for someone performing the workflow for the first time.

### Explain an AI agent or automation workflow

> Create a Marmerlade workspace explaining [AI agent or automation]. Show the trigger, inputs, model or decision logic, tool calls, state, and outputs. Group related steps so the main flow stays small. Add a sequence diagram showing a representative successful run, with relevant retries and human handoffs where supported by the source. Link wiki pages for tool contracts, configuration, and failure handling. Clearly distinguish existing behavior from proposed improvements.

### Build a knowledge base

> Turn [documents, notes, or Markdown files] into a Marmerlade wiki. Identify the reader's main questions and organize pages into folders by topic. Create an index with wikilinks, consolidate duplicate explanations, and retain references to the original material. Draw a concept or system map that connects the topics, attach the relevant pages to its nodes, and embed focused diagrams in the pages where they help. Verify that the index, page links, and embeds resolve.

### Teach a complex concept

> Use Marmerlade to explain [concept] to [audience and experience level]. Begin with a simple overview, then use nested groups to reveal mechanisms and relationships. Add linked wiki pages with definitions, concrete examples, common misconceptions, and further reading. Create a short teaching deck that moves from intuition to a worked example using live diagram embeds. Keep terminology appropriate for the audience and ground factual claims in the supplied material.

## Presentations

### Create a stakeholder briefing

> Build a Marmerlade slide deck about [project, proposal, or system] for [audience]. Explain the problem, current state, proposed outcome, and the decision or next action needed. Use a concise overview diagram and live embeds for supporting explanations. Put detailed evidence and assumptions in linked wiki pages so the slides remain readable. Include speaker notes, preview every slide in presentation view, and open the finished deck.

### Present a product or feature demo

> Create a Marmerlade demo deck for [product or feature] using the available screenshots, documentation, and code. Show the user problem, the main user journey, and the result with a workflow diagram. Use supplied screenshots where they clarify the experience, and link deeper technical material in the wiki. Write speaker notes that guide the demo, preview each slide, and check that the claims match the product's actual capabilities.

## Import, refine, and export

### Convert existing Mermaid diagrams and Markdown

> Import [Mermaid and Markdown files] into Marmerlade. Use `marmerlade-docs` to check which syntax the installed version supports. Create distinct diagram entities for the relevant flowcharts and sequences, turn the accompanying Markdown into wiki pages, and link them to the intended diagrams or nodes. Keep the original files intact, preserve unrelated workspace content, and report any unsupported syntax or information lost during conversion.

### Improve an existing diagram

> Make [diagram or workspace] easier to understand in Marmerlade. Preserve its meaning, IDs, and linked documents. Shorten crowded labels, group related nodes, arrange the layout, and use consistent colors and recognized icons to distinguish roles. Check the expanded and folded views, correct overlapping elements and clipped labels, and save the fold state that best introduces the subject. Open the improved diagram for me.

### Export an animated workflow GIF

> Create a Marmerlade flowchart for [workflow to animate], or use [existing diagram]. Set the flow steps to show the intended order, including parallel actions, and choose a fold state with readable labels. Preview the diagram and check the playback order. Use `export_gif` to render a native animation loop. Wait for the job to finish, inspect the resulting GIF, and give me the GIF and editable workspace file paths.

### Export an editable PowerPoint diagram

> Prepare [flowchart or system overview] for a PowerPoint presentation. In Marmerlade, select a fold state and layout that fit one slide and keep labels legible. Preview the result, then use `export_pptx` to produce a PowerPoint slide with editable diagram shapes and connectors. Wait for the job to finish and verify the output file. Give me the `.pptx` and `.marmerlade.json` paths, and note any styling lost in the export.
