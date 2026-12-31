import { parse } from 'es-module-lexer/js';

import type { ProjectOutput } from './sessionOutput.js';

const policy = [
  "default-src 'none'",
  "script-src data: 'unsafe-inline'",
  "style-src data: 'unsafe-inline'",
  'img-src data:',
  'font-src data:',
  'media-src data:',
  "form-action 'none'",
  "base-uri 'none'",
].join('; ');

const assetTypes: Record<string, string> = {
  svg: 'image/svg+xml',
};

const MAX_PREVIEW_ASSET_CHARS = 3 * 1024 * 1024;

function localPath({ from, reference }: { from: string; reference: string }): string | undefined {
  const trimmed = reference.trim();
  if (!trimmed || /^(?:[\w+.-]+:|\/\/|#|\?)/.test(trimmed) || trimmed.includes('\\')) return undefined;
  const url = new URL(trimmed, `https://kneel.invalid/${from}`);
  return decodeURIComponent(url.pathname.slice(1));
}

const moduleKey = (path: string) => `@kneel-preview/${path}`;

function rewriteModule({ source, path, files }: { source: string; path: string; files: Map<string, string> }): string {
  let result = source;
  const [imports] = parse(source, path);
  for (const entry of imports.toReversed()) {
    if (entry.d === -2) continue; // import.meta is handled by the browser.
    if (entry.n === undefined || !/^(?:\.{1,2}\/|\/)/.test(entry.n)) {
      throw new Error(`Use a local JavaScript import in ${path}.`);
    }
    const resolved = localPath({ from: path, reference: entry.n });
    if (resolved === undefined || !/\.(?:m?js)$/i.test(resolved) || !files.has(resolved)) {
      throw new Error(`Missing JavaScript file in ${path}: ${entry.n}`);
    }
    const key = moduleKey(resolved);
    const replacement = entry.d === -1 ? key : JSON.stringify(key);
    result = `${result.slice(0, entry.s)}${replacement}${result.slice(entry.e)}`;
  }
  return result;
}

/** Convert a saved project to an opaque-origin iframe document. All assets come from the snapshot. */
export function buildProjectPreview(project: ProjectOutput): string {
  const files = new Map(project.files.map(file => [file.path, file.content]));
  const entry = files.get(project.entry_point);
  if (entry === undefined) throw new Error('The project entry file is missing.');

  const template = document.createElement('template');
  template.innerHTML = entry;
  const content = template.content;
  let remaining = MAX_PREVIEW_ASSET_CHARS;
  const dataUrl = ({ type, source }: { type: string; source: string }) => {
    if (source.length > remaining) throw new Error('The project uses too many embedded assets to preview.');
    const wellFormed = new TextDecoder().decode(new TextEncoder().encode(source));
    const url = `data:${type};charset=utf-8,${encodeURIComponent(wellFormed)}`;
    remaining -= url.length;
    if (remaining < 0) throw new Error('The project uses too many embedded assets to preview.');
    return url;
  };
  for (const element of content.querySelectorAll(
    'base, meta, iframe, frame, object, embed, portal, template, noscript',
  )) {
    element.remove();
  }

  const findFile = (from: string, reference: string) => {
    const path = localPath({ from, reference });
    return path !== undefined && files.has(path) ? path : undefined;
  };
  const assetUrl = ({ from, reference }: { from: string; reference: string }): string | undefined => {
    if (/^data:(?:image|font|audio|video)\//i.test(reference)) return reference;
    const path = findFile(from, reference);
    if (path === undefined) return undefined;
    const mime = assetTypes[path.split('.').at(-1)?.toLowerCase() ?? ''];
    const data = files.get(path);
    return mime === undefined || data === undefined ? undefined : dataUrl({ type: mime, source: data });
  };

  const rewriteCss = ({ css, path, parents }: { css: string; path: string; parents: ReadonlySet<string> }): string =>
    css.replace(
      /(@import\s+)(?:url\(\s*(['"]?)([^'"\s)]+)\2\s*\)|(['"])([^'"]+)\4)|url\(\s*(['"]?)([^'")]+)\6\s*\)/gi,
      (
        _match,
        importPrefix: string | undefined,
        _importQuote: string,
        importUrl: string | undefined,
        _quote: string,
        importString: string | undefined,
        _urlQuote: string,
        url: string | undefined,
      ) => {
        if (importPrefix !== undefined) {
          const child = findFile(path, importUrl ?? importString ?? '');
          const source = child === undefined ? undefined : files.get(child);
          if (child !== undefined && source !== undefined && /\.css$/i.test(child) && !parents.has(child)) {
            const nested = rewriteCss({ css: source, path: child, parents: new Set([...parents, child]) });
            return `${importPrefix}url("${dataUrl({ type: 'text/css', source: nested })}")`;
          }
          return `${importPrefix}url("data:text/css,")`;
        }
        if (url?.trim().startsWith('#')) return _match;
        return `url("${assetUrl({ from: path, reference: url?.trim() ?? '' }) ?? 'data:,'}")`;
      },
    );

  for (const link of content.querySelectorAll('link')) {
    const path = findFile(project.entry_point, link.getAttribute('href') ?? '');
    const css = path === undefined ? undefined : files.get(path);
    if (link.rel.toLowerCase() === 'stylesheet' && path !== undefined && css !== undefined && /\.css$/i.test(path)) {
      link.href = dataUrl({ type: 'text/css', source: rewriteCss({ css, path, parents: new Set([path]) }) });
      link.removeAttribute('integrity');
    } else {
      link.remove();
    }
  }
  for (const style of content.querySelectorAll('style, [style]')) {
    const css = style.tagName === 'STYLE' ? style.textContent : style.getAttribute('style');
    if (css == null) continue;
    const rewritten = rewriteCss({ css, path: project.entry_point, parents: new Set() });
    if (style.tagName === 'STYLE') style.textContent = rewritten;
    else style.setAttribute('style', rewritten);
  }
  for (const element of content.querySelectorAll('img, source, audio, video, track, input[type="image"], image')) {
    element.removeAttribute('srcset');
    for (const attribute of ['src', 'poster', 'href', 'xlink:href']) {
      const reference = element.getAttribute(attribute);
      if (reference == null) continue;
      const data = assetUrl({ from: project.entry_point, reference });
      if (data === undefined) element.removeAttribute(attribute);
      else element.setAttribute(attribute, data);
    }
  }
  for (const element of content.querySelectorAll('a, area')) {
    for (const attribute of ['href', 'xlink:href', 'ping']) {
      if (attribute === 'ping' || !element.getAttribute(attribute)?.startsWith('#')) element.removeAttribute(attribute);
    }
  }

  const modules = new Map<string, string>();
  const compileModule = (path: string, source: string) => rewriteModule({ source, path, files });
  for (const [path, source] of files) {
    if (/\.(?:m?js)$/i.test(path)) {
      let compiled: string;
      try {
        compiled = compileModule(path, source);
      } catch (error) {
        // Classic scripts and unrelated sources are valid until a module imports them.
        compiled = `throw new Error(${JSON.stringify(error instanceof Error ? error.message : 'Invalid module')});`;
      }
      modules.set(moduleKey(path), dataUrl({ type: 'text/javascript', source: compiled }));
    }
  }
  for (const script of content.querySelectorAll('script')) {
    const type = script.getAttribute('type')?.trim().toLowerCase();
    const isModule = type === 'module';
    if (type === 'importmap' || type === 'speculationrules') {
      script.remove();
      continue;
    }
    const reference = script.getAttribute('src');
    if (reference == null) {
      if (isModule)
        script.src = dataUrl({
          type: 'text/javascript',
          source: compileModule(project.entry_point, script.textContent ?? ''),
        });
      continue;
    }
    const path = findFile(project.entry_point, reference);
    const source = path === undefined ? undefined : files.get(path);
    if (path === undefined || source === undefined || !/\.(?:m?js)$/i.test(path)) {
      throw new Error(`The preview needs a local script file: ${reference}`);
    }
    script.src = dataUrl({ type: 'text/javascript', source: isModule ? compileModule(path, source) : source });
    script.removeAttribute('integrity');
  }

  const importMap = JSON.stringify({ imports: Object.fromEntries(modules) }).replaceAll('<', '\\u003c');
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="viewport" content="width=device-width, initial-scale=1"><script type="importmap">${importMap}</script>${template.innerHTML}`;
}
