const policy =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'";

/** Build an inert snapshot without loading resources while parsing the response. */
export function staticHtmlPreview(html: string): string {
  const template = document.createElement('template');
  template.innerHTML = html;
  for (const element of template.content.querySelectorAll(
    'base, meta, script, noscript, template, iframe, frame, object, embed, portal',
  )) {
    element.remove();
  }
  for (const element of template.content.querySelectorAll('a, area')) {
    for (const name of ['href', 'xlink:href']) {
      if (!element.getAttribute(name)?.startsWith('#')) {
        element.removeAttribute(name);
      }
    }
  }
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="viewport" content="width=device-width, initial-scale=1">${template.innerHTML}`;
}
