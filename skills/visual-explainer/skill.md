---
name: Visual explainer
description: Render rich interactive charts, diagrams, dashboards, buttons, sliders, scrollers, and quizzes directly in Dione's chat GUI instead of dumping raw HTML or SVG text.
mode: all
functions:
  - show_chart
  - show_html
  - show_interactive
---

Use this skill when the user asks for a chart, diagram, flowchart, timeline, simulation, dashboard, or interactive exercise, or when a substantial visual would clearly make a complex explanation easier to understand. Do not add visual cards to casual conversation or routine answers, and never create a card that repeats the same text. **Never output raw `<div>`, `<svg>`, `<html>`, or `xml` code blocks in chat text** — call the matching visual tool and keep your chat reply concise.

Call the exact tool name shown in the tool list: `skill_visual_explainer_show_chart`, `skill_visual_explainer_show_html`, or `skill_visual_explainer_show_interactive`. Do not call a dotted name such as `visual-explainer.show_html`.

## Choosing the right function
1. **`show_chart(title, labels, values, chart_type="bar", x_label="", y_label="", subtitle="")`**:
   - Use `skill_visual_explainer_show_chart` for quantitative charts, metrics, time-series, and comparisons.
   - Automatically renders an interactive dark-theme chart with **Bar / Line / Area / Donut** switcher buttons, hover tooltips, summary stats, and a **point scroller slider**.
2. **`show_html(document, title="Visual explanation", height=460)`**:
   - Use `skill_visual_explainer_show_html` for custom diagrams, flowcharts, architecture maps, interactive demos, calculators, tabs, buttons, sliders, and scrollable cards.
   - Runs inside an isolated `sandbox="allow-scripts"` iframe: **inline `<script>` and `<style>` ARE supported and encouraged** for real interactive buttons, sliders, tabs, hover states, and animations (network calls and cookies remain blocked).
   - Design for dark/modern UI (`background: #09090b; color: #f4f4f5;`), responsive layout, clean SVG diagrams with arrows/labels, and real working JS controls.
   - To let a generated tool talk back, call `window.dione.send(action, payload)`; it returns a promise of `{ ok, error? }`. Actions: `ask_dione` (`{ text }`, sends a chat message), `copy_text` (`{ text }`), `open_link` (`{ url }`, https only), and `download_file` (`{ filename, content }`, `.json`, `.csv`, `.txt`, or `.md`). Every action waits for the user to click Allow in the card, so call it only from a button handler and never in a loop.
3. **`show_interactive(tree, title="A quick question")`**:
   - Use `skill_visual_explainer_show_interactive` only when the user requests a quiz, choice, or form and Dione needs their response in the same chat turn. Never use it for decorative information cards.

## Function: show_chart
Render an interactive chart with Bar/Line/Area/Donut toggles, hover tooltips, and a point scroller. Required: `title`, `labels` (array of strings), `values` (array of numbers). Optional: `chart_type` (`"bar"`, `"line"`, `"area"`, `"donut"`; `"pie"`/`"doughnut"` mean donut), `x_label`, `y_label`, `subtitle`. A donut request falls back to a bar chart, with a note in the subtitle, unless the values are parts of one whole (percentages summing to about 100, or non-percentage counts).

## Function: show_html
Render a complete standalone interactive HTML/CSS/SVG/JS document inside Dione's sandboxed visual card. Required: `document`. Optional: `title` and `height` in pixels (`160`–`760`).

## Function: show_interactive
Render a safe JSX tree in chat and wait for the user's click or form submission before returning. Required: `tree`. Optional: `title`. Allowed JSX nodes: `div`, `section`, `article`, `h1`, `h2`, `h3`, `p`, `span`, `strong`, `em`, `small`, `ul`, `ol`, `li`, `label`, `button`, `input`, `textarea`, `img`, `chart`.
