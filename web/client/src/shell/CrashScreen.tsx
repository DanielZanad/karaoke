import { RotateCw } from 'lucide-react';
import { useRouteError } from 'react-router';
import { Button, PageProblem } from '../ui';
import { usePageTitle } from '../ui/usePageTitle';

/** A bug stopped the page from showing. Reloading also fetches the files of a newer version. */
export function CrashScreen() {
  const error = useRouteError();
  usePageTitle('Something went wrong');
  return (
    <main className="k-root" style={{ display: 'flex', minHeight: '100dvh' }}>
      <PageProblem title="Something went wrong" text={`The page stopped working. Your songs and parties are safe on the server.${error instanceof Error && error.message ? ` (${error.message})` : ''}`}>
        <Button tone="primary" icon={RotateCw} onClick={() => window.location.reload()}>Reload the page</Button>
      </PageProblem>
    </main>
  );
}
