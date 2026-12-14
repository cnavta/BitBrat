import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { explanationResponseSchema, type Explanation } from '@contracts';
import { apiGet } from '../../lib/api';
import { formatTime } from './format';

const REASON_TEXT: Record<NonNullable<Explanation['reason']>, string> = {
  'not-found': 'the tool is not in the registry',
  'status-not-servable': 'its registry status is not served',
  'not-in-namespace': 'it is not in this endpoint\'s namespace',
  'over-cap': 'the endpoint is over its tool limit',
  'duplicate-name': 'another tool already has its advertised name',
  'missing-canonical-name': 'the registry record has no canonical name',
  'invalid-name': 'its name is not valid for advertising',
};

/**
 * "Why absent here?" for one endpoint: asks tool-orchestrator, shows its answer with the time it was evaluated, and
 * shows "Unknown" (never a guessed reason) when the question could not be answered.
 */
export function WhyAbsent(props: { toolId: string; endpoint: string; environment: string }) {
  const { toolId, endpoint, environment } = props;
  const [asked, setAsked] = useState(false);
  const path = `/api/v1/tools/explanation?${new URLSearchParams({ env: environment, tool: toolId, endpoint }).toString()}`;
  const answer = useQuery({
    queryKey: ['tools', 'explanation', path],
    queryFn: ({ signal }) => apiGet(path, explanationResponseSchema, { signal }),
    enabled: asked,
    retry: false,
  });

  return (
    <div className="why">
      <button type="button" onClick={() => setAsked(true)} disabled={asked && answer.isFetching}>
        Why absent here?
      </button>
      {asked && answer.isFetching && !answer.data && <p className="muted">Asking tool-orchestrator…</p>}
      {asked && answer.isError && <p>Cause: Unknown. The explanation could not be read.</p>}
      {answer.data && <Answer data={answer.data} />}
    </div>
  );
}

function Answer({ data }: { data: NonNullable<ReturnType<typeof explanationResponseSchema.parse>> }) {
  if (data.outcome === 'unknown') {
    return (
      <p>
        Cause: Unknown. {data.message}
      </p>
    );
  }
  const when = `tool-orchestrator's explanation, evaluated ${formatTime(data.evaluatedAt)}`;
  if (data.outcome === 'advertised') {
    return (
      <p>
        It is advertised here as {data.advertisedName}
        {data.derivation ? ` (${data.derivation})` : ''}. <span className="muted">{when}</span>
      </p>
    );
  }
  return (
    <p>
      Omitted: {data.reason ? REASON_TEXT[data.reason] : 'no reason was given'}. <span className="muted">{when}</span>
    </p>
  );
}
