---
name: PDF report
description: Create a polished, downloadable PDF from supplied HTML, report text, or source material.
mode: all
functions:
  - create_pdf
---

Use this skill when the user explicitly asks for a PDF file or downloadable PDF report. Convert the content already supplied by the user or created in this turn. Do not replace the file with an HTML preview, and do not invent or add factual claims while formatting it. Keep source links in the document when the input includes them. If the input contains current factual claims without sources, preserve them as supplied content without presenting them as independently verified.

## Function: create_pdf

Create a downloadable PDF from `document`, which may be complete HTML, plain text, or report content. Optional `title` sets the PDF title and `filename` sets the downloaded filename. The function returns the filename, page count, and file size after emitting a download card. HTML is converted into a clean, paginated report; scripts and styling are ignored for safety.
