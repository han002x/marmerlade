import { useId, useMemo } from 'react';

/** Mermaid's cached drawing is shared by source. Give its markers and scoped
 * stylesheet a different namespace for every mounted copy. */
export function useSvgInstance(svg: string) {
  const instance = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  return useMemo(() => {
    const template = document.createElement('template');
    template.innerHTML = svg;
    const root = template.content.querySelector('svg');
    if (!root?.id) return svg;
    const id = root.id;
    const prefix = `${id}-${instance}`;
    for (const element of [root, ...root.querySelectorAll('*')]) {
      for (const attr of [...element.attributes]) {
        if (attr.name === 'id' && attr.value.startsWith(id))
          element.setAttribute('id', prefix + attr.value.slice(id.length));
        else if (attr.value.includes(`#${id}`))
          element.setAttributeNS(attr.namespaceURI, attr.name, attr.value.replaceAll(`#${id}`, `#${prefix}`));
      }
      if (element.localName === 'style')
        element.textContent = element.textContent?.replaceAll(`#${id}`, `#${prefix}`) ?? '';
    }
    return root.outerHTML;
  }, [svg, instance]);
}
