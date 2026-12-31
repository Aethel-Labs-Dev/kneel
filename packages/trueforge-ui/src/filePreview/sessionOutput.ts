import { z } from 'zod';

const MAX_OUTPUT_CHARS = 512 * 1024;
const MAX_PROJECT_FILES = 64;

// Paths are portable to Windows and safe to write when extracting a ZIP.
const windowsDeviceName = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const outputPath = z
  .string()
  .max(180)
  .refine(path =>
    path
      .split('/')
      .every(
        segment =>
          /^[\w.-]+$/.test(segment) &&
          !segment.endsWith('.') &&
          !windowsDeviceName.test(segment) &&
          segment !== '__proto__',
      ),
  );
const fileContent = z.string().max(MAX_OUTPUT_CHARS);
const outputFile = z.object({ path: outputPath, content: fileContent });
const downloadableFile = z.object({ kind: z.literal('file'), file: outputFile });
const project = z.object({
  kind: z.literal('project'),
  name: z.string().trim().min(1).max(100),
  entry_point: outputPath.regex(/\.html?$/i),
  files: z.array(outputFile).min(1).max(MAX_PROJECT_FILES),
});
const sessionOutput = z.discriminatedUnion('kind', [downloadableFile, project]);

export type ProjectOutput = z.infer<typeof project>;
export type SessionOutput = z.infer<typeof sessionOutput>;

export function parseSessionOutput(source: string): SessionOutput | null {
  if (source.length > MAX_OUTPUT_CHARS || new TextEncoder().encode(source).byteLength > MAX_OUTPUT_CHARS) return null;
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch {
    return null;
  }
  const result = sessionOutput.safeParse(value);
  if (!result.success) return null;
  const output = result.data;
  if (output.kind === 'file') return output;

  const paths = new Set(output.files.map(file => file.path.toLowerCase()));
  if (paths.size !== output.files.length || !output.files.some(file => file.path === output.entry_point)) return null;
  for (const path of paths) {
    const segments = path.split('/');
    while (segments.pop() !== undefined && segments.length > 0) {
      if (paths.has(segments.join('/'))) return null;
    }
  }
  return output;
}
