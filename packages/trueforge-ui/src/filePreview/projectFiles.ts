import type { ArtifactFile } from '../server/types.js';
import type { FilePreviewFolder } from './FilePreviewContext.js';
import type { ProjectOutput } from './sessionOutput.js';

export function projectFolder({ project, cacheKey }: { project: ProjectOutput; cacheKey: string }): FilePreviewFolder {
  const files = new Map(project.files.map(file => [file.path, file.content]));
  return {
    cacheKey,
    entryPoint: project.entry_point,
    list: path => {
      const entries = new Map<string, ArtifactFile>();
      const prefix = path === '' || path.endsWith('/') ? path : `${path}/`;
      for (const [file, content] of files) {
        if (!file.startsWith(prefix)) continue;
        const remainder = file.slice(prefix.length);
        const separator = remainder.indexOf('/');
        const isDir = separator !== -1;
        const path = isDir ? `${prefix}${remainder.slice(0, separator + 1)}` : file;
        entries.set(path, { path, isDir, size: isDir ? null : new Blob([content]).size, lastModified: null });
      }
      return Promise.resolve([...entries.values()]);
    },
    loadFile: path => {
      const content = files.get(path);
      return content == null
        ? Promise.reject(new Error('File not found in this project.'))
        : Promise.resolve(new Blob([content]));
    },
  };
}

export async function projectArchive(project: ProjectOutput): Promise<Blob> {
  const { strToU8, zipSync } = await import('fflate');
  const files = Object.fromEntries(project.files.map(file => [file.path, new Uint8Array(strToU8(file.content))]));
  return new Blob([new Uint8Array(zipSync(files))], { type: 'application/zip' });
}
