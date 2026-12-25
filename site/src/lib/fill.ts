/**
 * Forms and notices that repeat word for word on every page (the review form, the idea box, the
 * analytics question, the install steps) sit in a <template data-fill> until they're opened, so the
 * page itself carries only what's particular to it. fill() puts the template's content in its
 * place, once; it returns the root so callers can query inside it straight away.
 */
export function fill<T extends Element>(root: T): T {
  for (const t of root.querySelectorAll<HTMLTemplateElement>("template[data-fill]"))
    t.replaceWith(t.content.cloneNode(true));
  return root;
}
