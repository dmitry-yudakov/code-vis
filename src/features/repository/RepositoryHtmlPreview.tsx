'use client';

import { useMemo } from 'react';

const HTML_PREVIEW_POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'";

function staticDocument(html: string): string {
  const document = new DOMParser().parseFromString(html, 'text/html');
  // Strip redirects, resource hints, nested documents and declarative URL changes before displaying it.
  document.querySelectorAll('base, link, meta[http-equiv], script, iframe, frame, frameset, object, embed, template, animate, set')
    .forEach(element => element.remove());
  document.querySelectorAll('a, area').forEach(element => {
    element.removeAttribute('href');
    element.removeAttributeNS('http://www.w3.org/1999/xlink', 'href');
  });
  const policy = document.createElement('meta');
  policy.httpEquiv = 'Content-Security-Policy';
  policy.content = HTML_PREVIEW_POLICY;
  document.head.prepend(policy);
  return `<!doctype html>${document.documentElement.outerHTML}`;
}

export function RepositoryHtmlPreview({ html }: { html: string }) {
  const srcDoc = useMemo(() => staticDocument(html), [html]);
  return <iframe className="repository-html-preview" title="HTML preview" sandbox="" srcDoc={srcDoc} />;
}
