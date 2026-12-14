import { useState } from 'react';
import { agentCall, agentCallText, type AgentView } from '../../lib/agent-call';
import { inquiryLink } from '../../lib/inquiry';
import { announce } from './announce';
import { useInquiry } from './use-inquiry';
import { useLocation } from 'react-router';

/**
 * "Copy link" (this page's address with `env`, never `refresh`) and "Copy for agent" (the dev MCP tool and arguments
 * that ask the same question). When the clipboard cannot be used the text is shown to copy by hand, and the outcome
 * is announced either way.
 */
export function ShareMenu({ view, label }: { view: AgentView; label: string }) {
  const { inquiry, environment } = useInquiry();
  const location = useLocation();
  const [manual, setManual] = useState<string | undefined>();
  if (environment === '') return null;

  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setManual(undefined);
      announce(`${what} copied`);
    } catch {
      setManual(text);
      announce(`${what} could not be copied; it is shown below`);
    }
  };
  const link = () => `${window.location.origin}${inquiryLink(location.pathname, inquiry, environment)}`;

  return (
    <div className="share" role="group" aria-label={`Share ${label}`}>
      <button type="button" onClick={() => void copy(link(), 'Link')}>
        Copy link
      </button>
      <button type="button" onClick={() => void copy(agentCallText(agentCall(view, inquiry, environment)), 'Agent call')}>
        Copy for agent
      </button>
      {manual !== undefined && (
        <label>
          Copy this text
          <textarea readOnly rows={Math.min(8, manual.split('\n').length)} value={manual} onFocus={(e) => e.currentTarget.select()} />
        </label>
      )}
    </div>
  );
}
