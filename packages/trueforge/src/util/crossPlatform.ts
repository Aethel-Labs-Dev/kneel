import { pathToFileURL } from 'node:url';

/** Dynamic-import an absolute module path (e.g. Kysely migration files). */
export function importAbsoluteModule(filePath: string): Promise<unknown> {
  // Windows drive letters are URL schemes to Node's ESM loader, even for source migrations.
  if (filePath.endsWith('.ts') && process.platform !== 'win32') {
    return import(filePath);
  }
  return import(pathToFileURL(filePath).href);
}
