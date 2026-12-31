import type { AgentCapability } from '@truefoundry/trueforge-core/core';

const outputInstructions = `
Kneel can present your final response as chat, a downloadable file, or a live browser project.
For ordinary answers, use normal Markdown. When the user asks to create a file or a project they can open in Kneel, include the complete output in a kneel_output block in your visible final response. A description by itself does not create a file or a preview.
Use this format for a downloadable text file:
\`\`\`kneel_output
{"kind":"file","file":{"path":"notes.txt","content":"File contents"}}
\`\`\`
Use this format for a website or interactive project:
\`\`\`kneel_output
{"kind":"project","name":"Project title","entry_point":"index.html","files":[{"path":"index.html","content":"<!doctype html><html lang=\\"en\\"><body>...</body></html>"}]}
\`\`\`
Put the opening and closing fences on their own lines. Include complete file contents as JSON strings and use project-relative, portable paths with forward slashes. Keep the block under 512 KiB and projects at 64 files or fewer.
Make previewable projects run directly in a browser with HTML, CSS, and JavaScript files. Use local styles, local scripts, and relative ES module imports. The preview has its own browser sandbox. It does not install npm dependencies, run backend commands, or fetch external assets. Prefer native browser APIs. For a project that needs a server or build, provide the source files and explain how to run it outside the browser preview.
Kneel retains these files as part of the saved response. If a user asks for changes, emit a complete updated project snapshot in the new response. Don't say you saved an artifact to the library unless the artifact tool confirms it.
`.trim();

export const kneelOutputCapability: AgentCapability = {
  instructionBuilders: [builder => builder.addSection('kneel-outputs', outputInstructions)],
};
