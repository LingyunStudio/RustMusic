import type { ReactNode } from "react";
import { useStore } from "../store";

export function SettingsSection({
  id,
  title,
  actions,
  children,
}: {
  id?: string;
  title: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section
      id={id}
      className="settings-section"
      aria-labelledby={id && `${id}-heading`}
      tabIndex={id ? -1 : undefined}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={id && `${id}-heading`} className="text-[17px] font-semibold text-[var(--ink)]">
          {title}
        </h2>
        {actions}
      </div>
      {children}
    </section>
  );
}

export function SettingRow({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="setting-row" role="group" aria-label={label}>
      <span className="setting-label">{label}</span>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 min-h-8">{children}</div>
        {hint && <div className="setting-hint mt-1.5">{hint}</div>}
      </div>
    </div>
  );
}

export function ChoiceGroup<T extends string | number>({
  options,
  value,
  onChange,
}: {
  options: { value: T; label: ReactNode }[];
  value: T;
  onChange: (next: T) => void;
}) {
  const isSkeuo = useStore((s) => s.uiTheme === "skeuo");
  return (
    <div className={isSkeuo ? "skeuo-segmented" : "setting-choices"}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          className={isSkeuo ? `skeuo-segmented-btn ${option.value === value ? "active" : ""}` : undefined}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function SettingSwitch({
  label,
  checked,
  onChange,
  title,
}: {
  label: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  title?: string;
}) {
  const isSkeuo = useStore((s) => s.uiTheme === "skeuo");
  return (
    <button
      type="button"
      role="switch"
      aria-label={label}
      aria-checked={checked}
      title={title ?? label}
      onClick={() => onChange(!checked)}
      className={isSkeuo ? `skeuo-switch ${checked ? "active" : ""}` : "setting-switch"}
    >
      <span className={isSkeuo ? "skeuo-switch-thumb" : undefined} />
    </button>
  );
}
