import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { FieldValue } from './schema-view';

describe('FieldValue', () => {
  it('shows the value as JSON when the field is present', () => {
    render(<FieldValue state="present" value={{ type: 'object' }} />);
    expect(screen.getByText(/"type": "object"/)).toBeInTheDocument();
  });
  it('says "Not recorded" when the registry says so, whatever value is at hand', () => {
    render(<FieldValue state="not-recorded" value={{ stale: true }} />);
    expect(screen.getByText('Not recorded')).toBeInTheDocument();
    expect(screen.queryByText(/stale/)).toBeNull();
  });
  it('says "Not recorded" for an absent value and "Unavailable" for an unreadable field', () => {
    const { rerender } = render(<FieldValue state="present" value={undefined} />);
    expect(screen.getByText('Not recorded')).toBeInTheDocument();
    rerender(<FieldValue state="unavailable" value={{ x: 1 }} />);
    expect(screen.getByText('Unavailable')).toBeInTheDocument();
  });
});
