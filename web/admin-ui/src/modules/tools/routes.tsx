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
import { useSession } from '../../app/session';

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

/**
 * A link made on another environment is not answered from this one (technical-architecture.md 8.2): the page says so
 * and offers the same inquiry here, instead of reading anything.
 */
function WrongEnvironment({ linkEnvironment, environment }: { linkEnvironment: string; environment: string }) {
  const { pathname, search } = useLocation();
  const here = new URLSearchParams(search);
  here.set('env', environment);
  return (
    <section aria-labelledby="wrong-env-title" className="notice">
      <h1 id="wrong-env-title">Wrong environment</h1>
      <p role="alert">
        This link is for environment {linkEnvironment}; you are on {environment}.
      </p>
      <p>
        <NavLink to={`${pathname}?${here.toString()}`}>Open the same inquiry on {environment}</NavLink>
      </p>
    </section>
  );
}

export function ToolsRoutes() {
  const session = useSession();
  const { inquiry } = useInquiry();
  const environment = session.data?.environment ?? '';
  if (inquiry.env !== undefined && environment !== '' && inquiry.env !== environment) {
    return <WrongEnvironment linkEnvironment={inquiry.env} environment={environment} />;
  }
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
