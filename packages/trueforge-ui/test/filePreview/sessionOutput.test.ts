// @vitest-environment jsdom
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';

import { projectArchive, projectFolder } from '../../src/filePreview/projectFiles.js';
import { buildProjectPreview } from '../../src/filePreview/projectPreview.js';
import { parseSessionOutput, type ProjectOutput } from '../../src/filePreview/sessionOutput.js';

const project: ProjectOutput = {
  kind: 'project',
  name: 'Counter',
  entry_point: 'index.html',
  files: [
    {
      path: 'index.html',
      content:
        '<link rel="stylesheet" href="site.css"><script type="module" src="src/app.js"></script><a href="https://example.com">External</a><img src="icon.svg">',
    },
    { path: 'site.css', content: 'img { width: 2rem; background: url(icon.svg) }' },
    { path: 'src/app.js', content: 'import { increment } from "./counter.js"; console.log(increment(0));' },
    { path: 'src/counter.js', content: 'export const increment = n => n + 1;' },
    { path: 'icon.svg', content: '<svg xmlns="http://www.w3.org/2000/svg"/>' },
  ],
};

describe('session project outputs', () => {
  it('reopens a snapshot from response text and exports the original tree', async () => {
    const output = parseSessionOutput(JSON.stringify(project));
    expect(output).toEqual(project);
    if (output?.kind !== 'project') throw new Error('Expected a project');
    const folder = projectFolder({ project: output, cacheKey: 'turn-1' });
    expect(folder.entryPoint).toBe('index.html');
    expect(await folder.list('')).toContainEqual(expect.objectContaining({ path: 'src/', isDir: true }));
    expect(await folder.list('src')).toHaveLength(2);
    const zip = await projectArchive(output);
    const archive = await new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        if (reader.result instanceof ArrayBuffer) resolve(reader.result);
        else reject(new Error('Expected ZIP bytes'));
      };
      reader.onerror = () => reject(reader.error);
      reader.readAsArrayBuffer(zip);
    });
    const files = unzipSync(new Uint8Array(archive));
    for (const file of project.files) {
      const bytes = files[file.path];
      expect(bytes && strFromU8(bytes)).toBe(file.content);
    }
  });

  it.each(['../outside.js', 'src\\app.js', 'CON.js', 'index.HTML', 'src', '__proto__'])(
    'rejects non-portable or colliding path %s',
    path => {
      expect(
        parseSessionOutput(JSON.stringify({ ...project, files: [...project.files, { path, content: '' }] })),
      ).toBeNull();
    },
  );

  it('requires an entry point to exist and accepts a named downloadable file', () => {
    expect(parseSessionOutput(JSON.stringify({ ...project, entry_point: 'missing.html' }))).toBeNull();
    const file = { kind: 'file', file: { path: 'notes.txt', content: 'Hello' } };
    expect(parseSessionOutput(JSON.stringify(file))).toEqual(file);
  });

  it('resolves local modules and assets in the sandbox document', () => {
    const document = buildProjectPreview(project);
    expect(document).toContain("default-src 'none'");
    expect(document).toContain('data:text/css;');
    expect(document).toContain('data:image/svg+xml;');
    expect(document).not.toContain('https://example.com');
    const decoded = decodeURIComponent(document);
    expect(decoded).toContain('import { increment } from "@kneel-preview/src/counter.js"');
    expect(decoded).toContain('export const increment = n => n + 1;');
  });

  it('reports absent entry scripts without attempting a network request', () => {
    expect(() =>
      buildProjectPreview({ ...project, files: project.files.filter(file => file.path !== 'src/app.js') }),
    ).toThrow('local script file');
  });
});
