// Server-only. Loaded from node_modules when the server starts, not bundled: the map is ~1,900 `import()`s, and
// bundled, every route that reached it compiled each as a chunk of its own, most of the production build's memory.
const { default: dynamicIconImports } = (await import(
  /* turbopackIgnore: true */ "lucide-react/dynamicIconImports.mjs"
)) as typeof import("lucide-react/dynamicIconImports");

/**
 * Lucide's icon `name` (kebab-case, as on lucide.dev; aliases too) loads its drawing on demand;
 * undefined for a name the installed Lucide doesn't have (a collection's icon it dropped since).
 */
export const lucideIcon = (name: string | null | undefined) =>
  name && Object.hasOwn(dynamicIconImports, name) ? dynamicIconImports[name as keyof typeof dynamicIconImports] : undefined;
