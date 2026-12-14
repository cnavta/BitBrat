import type { ComparisonSide, ObservationSummary } from '@contracts';
import { formatTime } from './format';

const STATE_TEXT: Record<ObservationSummary['state'], string> = { complete: 'Complete', partial: 'Partial', failed: 'Failed' };

/**
 * The header of one side: the configuration and, per endpoint, when it was captured, how it ended and how many
 * tools it advertised. A failed endpoint says why and offers Retry; the other endpoints stay as they were captured.
 */
export function SideHeader(props: { side: 'A' | 'B'; data: ComparisonSide; busy: boolean; onRetry(): void }) {
  const { side, data, busy, onRetry } = props;
  const { configuration, observations } = data;
  return (
    <section className="side" aria-labelledby={`side-${side}`}>
      <h2 id={`side-${side}`}>
        Side {side}: {configuration.label}
      </h2>
      {configuration.unavailable && (
        <p role="alert" className="error">
          {configuration.unavailable.message}
        </p>
      )}
      <table className="data" aria-label={`Endpoints of side ${side}`}>
        <thead>
          <tr>
            <th scope="col">Endpoint</th>
            <th scope="col">Captured</th>
            <th scope="col">State</th>
            <th scope="col">Tools</th>
          </tr>
        </thead>
        <tbody>
          {observations.map((o) => (
            <tr key={o.endpoint}>
              <td>{o.endpoint}</td>
              <td>{formatTime(o.capturedAt)}</td>
              <td>
                {STATE_TEXT[o.state]}
                {o.state === 'failed' && o.error && (
                  <>
                    {' '}
                    <span className="error">
                      {o.error.code}: {o.error.message}
                    </span>{' '}
                    <button type="button" disabled={busy} onClick={onRetry} aria-label={`Retry ${o.endpoint}`}>
                      Retry
                    </button>
                  </>
                )}
              </td>
              <td>{o.count}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
