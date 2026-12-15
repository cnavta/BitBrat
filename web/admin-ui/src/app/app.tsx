import { Navigate, Route, Routes } from 'react-router';
import { ToolsRoutes } from '../modules/tools/routes';
import { LoginPage } from './login';
import { NoAccess } from './no-access';
import { firstPermittedModule, useSession } from './session';
import { Shell } from './shell';

/** The module with this id when the session may use it; otherwise the "no access" page. */
function ModuleGate({ moduleId, children }: { moduleId: string; children: React.ReactNode }) {
  const session = useSession();
  if (!session.data) return null; // the shell has handled loading, failure and sign-in
  const module = session.data.modules.find((m) => m.id === moduleId);
  if (!module?.permitted) return <NoAccess session={session.data} what={module ? module.title : 'this page'} />;
  return <>{children}</>;
}

function Home() {
  const session = useSession();
  const first = session.data ? firstPermittedModule(session.data) : undefined;
  return first ? <Navigate to={first.basePath} replace /> : null;
}

function NotFound() {
  return (
    <section aria-labelledby="not-found-title" className="card">
      <h1 id="not-found-title">Page not found</h1>
      <p className="muted">There is nothing at this address.</p>
    </section>
  );
}

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route element={<Shell />}>
        <Route index element={<Home />} />
        <Route
          path="tools/*"
          element={
            <ModuleGate moduleId="tools">
              <ToolsRoutes />
            </ModuleGate>
          }
        />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
