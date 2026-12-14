/**
 * Routes of the tool workbench module (technical-architecture.md 8.2): `/tools` opens the catalog, `/tools/compare`
 * the comparison. Moving between the two keeps `a` and `b` (UIS `discover.preserve`).
 */
import { NavLink, Navigate, Route, Routes, useLocation } from 'react-router';
import { inquiryLink } from '../../lib/inquiry';
import { CatalogView } from './catalog-view';
import { ComparisonView } from './comparison-view';
import { InspectorPanel } from './inspector-panel';
import { useInquiry } from './use-inquiry';

function ToolsHome() {
  const { search } = useLocation();
  return <Navigate to={`/tools/catalog${search}`} replace />;
}

/** The two views. Their links carry the active comparison (`a`, `b`) and the environment. */
function ViewNav() {
  const { inquiry, linkEnvironment } = useInquiry();
  if (linkEnvironment === '') return null;
  const carried = { ...(inquiry.a !== undefined && { a: inquiry.a }), ...(inquiry.b !== undefined && { b: inquiry.b }) };
  return (
    <nav aria-label="Tool workbench views">
      <ul className="module-nav">
        <li>
          <NavLink to={inquiryLink('/tools/catalog', carried, linkEnvironment)}>Catalog</NavLink>
        </li>
        <li>
          <NavLink to={inquiryLink('/tools/compare', carried, linkEnvironment)}>Compare</NavLink>
        </li>
      </ul>
    </nav>
  );
}

export function ToolsRoutes() {
  return (
    <>
      <ViewNav />
      <div className="workbench">
        <div className="workbench-main">
      <Routes>
        <Route index element={<ToolsHome />} />
        <Route path="catalog" element={<CatalogView />} />
        <Route path="compare" element={<ComparisonView />} />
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
        </div>
        <InspectorPanel />
      </div>
    </>
  );
}
