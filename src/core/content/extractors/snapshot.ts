import { JSDOM, VirtualConsole } from 'jsdom';

// In production this runs inside the disposable page processor. The parity
// harness also indexes inline edges on a separate inert copy of each DOM.
export function openSnapshot(html: string, inlineMarker?: string) {
  const { window: view } = new JSDOM(html, { virtualConsole: new VirtualConsole() });
  const style = (element: Element) => view.getComputedStyle(element);
  function hasBox(element: Element) {
    for (let node: Element | null = element; node; node = node.parentElement) {
      const css = style(node);
      if (css.display === 'none' || css.getPropertyValue('content-visibility') === 'hidden')
        return false;
    }
    return style(element).display !== 'contents';
  }

  // jsdom has no layout engine or innerText. Preserve inline adjacency and
  // separate block boxes using the styles available in the serialized DOM.
  function innerText(root: HTMLElement) {
    const parts: string[] = [];
    function visit(element: Element) {
      const css = style(element);
      if (css.display === 'none' || css.getPropertyValue('content-visibility') === 'hidden') return;
      const block = /^(block|list-item|flex|grid|table|flow-root)/.test(css.display);
      const inline = inlineMarker && (!css.display || css.display.startsWith('inline'));
      if (inline) parts.push(inlineMarker);
      if (block || element.localName === 'br') parts.push('\n');
      for (const child of element.childNodes) {
        if (child instanceof view.Element) visit(child);
        else if (child instanceof view.Text && css.visibility === 'visible') parts.push(child.data);
      }
      if (block) parts.push('\n');
      if (inline) parts.push(inlineMarker);
    }
    visit(root);
    return parts.join('');
  }
  return { view, hasBox, innerText };
}
export type Snapshot = ReturnType<typeof openSnapshot>;
