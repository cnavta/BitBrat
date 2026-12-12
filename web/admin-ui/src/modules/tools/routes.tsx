/**
 * Routes of the tool workbench module (technical-architecture.md 8.2). The catalog and comparison views are added by
 * the next backlog items; until then the module shows a heading so the shell, navigation and permission gate work end to end.
 */
export function ToolsRoutes() {
  return (
    <section aria-labelledby="tools-title">
      <h1 id="tools-title">Tool workbench</h1>
      <p className="muted">The catalog and comparison views are being added.</p>
    </section>
  );
}
