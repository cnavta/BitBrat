/**
 * Routes of the tool workbench module (technical-architecture.md 8.2): `/tools` opens the catalog. The comparison
 * view is added by the next backlog item.
 */
import { Navigate, Route, Routes, useLocation } from 'react-router';
import { CatalogView } from './catalog-view';

function ToolsHome() {
  const { search } = useLocation();
  return <Navigate to={`/tools/catalog${search}`} replace />;
}

export function ToolsRoutes() {
  return (
    <Routes>
      <Route index element={<ToolsHome />} />
      <Route path="catalog" element={<CatalogView />} />
      <Route
        path="*"
        element={
          <section aria-labelledby="tools-missing-title">
            <h1 id="tools-missing-title">Tool workbench</h1>
            <p className="muted">There is nothing at this address.</p>
          </section>
        }
      />
    </Routes>
  );
}
