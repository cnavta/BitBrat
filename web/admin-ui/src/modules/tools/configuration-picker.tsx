import type { ConfigurationsResponse } from '@contracts';

/** `ns:a,b` -> ['a', 'b']; any other reference -> []. */
export function namespacesOfRef(ref: string | undefined): string[] {
  return ref?.startsWith('ns:') ? ref.slice(3).split(',').filter((p) => p !== '') : [];
}

interface PickerProps {
  /** "A" or "B". */
  side: 'A' | 'B';
  value: string | undefined;
  configurations: ConfigurationsResponse | undefined;
  onChange(ref: string | undefined): void;
}

/**
 * One configuration: a preset (root, llm-bot as deployed) or a set of namespaces. The reference it writes is the one
 * the URL carries (`root`, `consumer:llm-bot`, `ns:<path>[,<path>...]`); the controls are derived from it, so a
 * reload or a shared link shows the same choice.
 */
export function ConfigurationPicker({ side, value, configurations, onChange }: PickerProps) {
  const presets = configurations?.presets ?? [];
  const namespaces = configurations?.namespaces ?? [];
  const chosen = namespacesOfRef(value);
  const isPreset = value !== undefined && !value.startsWith('ns:');
  const known = new Set(namespaces.map((n) => n.path));
  const extra = chosen.filter((p) => !known.has(p));

  return (
    <fieldset className="picker">
      <legend>Configuration {side}</legend>
      <label>
        Preset for {side}
        <select value={isPreset ? value : ''} onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value)}>
          <option value="">{chosen.length > 0 ? 'Namespaces (below)' : 'Choose…'}</option>
          {presets.map((p) => (
            <option key={p.ref} value={p.ref}>
              {p.label}
            </option>
          ))}
        </select>
      </label>
      <label>
        Namespaces for {side}
        <select
          multiple
          size={Math.min(6, Math.max(3, namespaces.length))}
          value={chosen}
          onChange={(e) => {
            const picked = [...e.target.selectedOptions].map((o) => o.value);
            onChange(picked.length === 0 ? undefined : `ns:${picked.join(',')}`);
          }}
        >
          {[...extra, ...namespaces.map((n) => n.path)].map((path) => {
            const count = namespaces.find((n) => n.path === path)?.toolCount;
            return (
              <option key={path} value={path}>
                {count === undefined ? path : `${path} (${count})`}
              </option>
            );
          })}
        </select>
      </label>
    </fieldset>
  );
}
