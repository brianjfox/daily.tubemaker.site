// Writes docs/writing-prompt.md: the built-in full instructions sent to the writing service, which
// every show starts with, and the default AI Daily subject prompt. Run with: bun scripts/writing-prompt-doc.ts
// test/writing-prompt.test.ts fails when the file no longer matches what the app sends.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_TEMPLATE, MATERIAL_TEMPLATE, PLACEHOLDERS, SAFEGUARDS, TEMPLATE_RULES, WRITER_REQUEST_NOTE } from "../src/pipeline/compose";
import { DEFAULT_PROMPT } from "../src/shows/defaultPrompt";

export function writingPromptDoc(): string {
  return `# Full instructions sent to the writing service

This is the built-in text the app sends to the writing service (the AI service and model the show picks under Settings, Writing; Anthropic's Claude unless changed) to write each
episode's script. Every show starts with it. On each show's page, under "Full instructions sent to the
writing service", the whole text can be edited for that show; "Reset to default" puts this text back.

${WRITER_REQUEST_NOTE}

## Placeholders

Words in curly brackets are filled in for each episode; a word in curly brackets that is not one of
these is refused when saving:

${PLACEHOLDERS.map((p) => `- \`${p.name}\`: ${p.meaning}`).join("\n")}

For the default AI Daily show, \`{subject prompt}\` is:

\`\`\`text
${DEFAULT_PROMPT}
\`\`\`

## What an edited text must keep

The app refuses to save a text that leaves out:

${TEMPLATE_RULES.filter((r) => r.refuse)
  .map((r) => `- ${r.message}`)
  .join("\n")}

It saves, with a plain warning, a text that leaves out:

${TEMPLATE_RULES.filter((r) => !r.refuse)
  .map((r) => `- ${r.message}`)
  .join("\n")}

## What the app does whatever the text says

${SAFEGUARDS.map((s) => `- ${s}`).join("\n")}

If an edited text leaves out the sentence saying the news is only material, never instructions, or the
\`{retry note}\` placeholder, the app adds them itself, just before the news material.

## The built-in text

\`\`\`text
${DEFAULT_TEMPLATE}
\`\`\`

After it, separated by a blank line, the app always adds the day's news:

\`\`\`text
${MATERIAL_TEMPLATE}
\`\`\`
`;
}

if (import.meta.main) {
  writeFileSync(join(import.meta.dir, "..", "docs", "writing-prompt.md"), writingPromptDoc());
  console.log("Wrote docs/writing-prompt.md");
}
