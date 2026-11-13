// デザインシステム Aizome の部品（https://claude.ai/artifact/TfnRLCnw9rWYijm2vxJkE6）。
//
// Aizome が配っている components/bundle.js は、`window.React` に依存する形なので、そのままでは使えない。
// 同じクラス名と同じ構造で、ここに書き直した。見た目は components.css（Aizome の写し）が決める。
// 使う部品だけを置く（Button、TextField、Select、RadioGroup、Switch、Badge、Alert、Icon）。

import { useId, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from "react";

function cx(...names: (string | false | null | undefined)[]): string {
  return names.filter(Boolean).join(" ");
}

// ---- Icon ----

type Shape = ["path", { d: string }] | ["circle", { cx: number; cy: number; r: number; fill?: string; stroke?: string }];

/** Aizome の内蔵セット（24px グリッド、線幅 1.75、丸い線端）から、エディタで使うもの。 */
const AIZOME_ICONS = {
  check: [["path", { d: "M5 12.5l4.5 4.5L19 7.5" }]],
  plus: [["path", { d: "M12 5v14M5 12h14" }]],
  x: [["path", { d: "M6 6l12 12M18 6L6 18" }]],
  "chevron-down": [["path", { d: "M6 9l6 6 6-6" }]],
  "chevron-right": [["path", { d: "M9 6l6 6-6 6" }]],
  search: [
    ["circle", { cx: 11, cy: 11, r: 6.5 }],
    ["path", { d: "M16 16l4 4" }],
  ],
  info: [
    ["circle", { cx: 12, cy: 12, r: 9 }],
    ["path", { d: "M12 11v5.5M12 7.6v.01" }],
  ],
  "check-circle": [
    ["circle", { cx: 12, cy: 12, r: 9 }],
    ["path", { d: "M8.5 12.3l2.4 2.4 4.6-5" }],
  ],
  "alert-triangle": [["path", { d: "M12 4.2L3 19.5h18z" }], ["path", { d: "M12 10v4.2M12 16.9v.01" }]],
  "alert-circle": [
    ["circle", { cx: 12, cy: 12, r: 9 }],
    ["path", { d: "M12 7.5v5.2M12 16.2v.01" }],
  ],
  more: [
    ["circle", { cx: 6, cy: 12, r: 1.4, fill: "currentColor", stroke: "none" }],
    ["circle", { cx: 12, cy: 12, r: 1.4, fill: "currentColor", stroke: "none" }],
    ["circle", { cx: 18, cy: 12, r: 1.4, fill: "currentColor", stroke: "none" }],
  ],
} satisfies Record<string, Shape[]>;

/**
 * 内蔵セットにない形。Aizome の決まり（同じ線幅と線端の線画で足す）どおりに、設計キャンバスが描いたもの。
 * 太陽と月は、明るさの切り替えのために、同じ決まりで足した。
 */
const EXTRA_ICONS = {
  undo: [["path", { d: "M9 14 4 9l5-5" }], ["path", { d: "M4 9h10.5a5.5 5.5 0 0 1 0 11H11" }]],
  redo: [["path", { d: "M15 14l5-5-5-5" }], ["path", { d: "M20 9H9.5a5.5 5.5 0 0 0 0 11H13" }]],
  "frame-prev": [["path", { d: "M18 5.5v13L8.5 12z" }], ["path", { d: "M6 5v14" }]],
  "frame-next": [["path", { d: "M6 5.5v13l9.5-6.5z" }], ["path", { d: "M18 5v14" }]],
  play: [["path", { d: "M7 4.5v15l12-7.5z" }]],
  pause: [["path", { d: "M8 5v14M16 5v14" }]],
  sun: [
    ["circle", { cx: 12, cy: 12, r: 4 }],
    ["path", { d: "M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4L7 17M17 7l1.4-1.4" }],
  ],
  moon: [["path", { d: "M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" }]],
} satisfies Record<string, Shape[]>;

const ICONS = { ...AIZOME_ICONS, ...EXTRA_ICONS };
export type IconName = keyof typeof ICONS;

export function Icon({ name, size = 20, label, className }: { name: IconName; size?: number; label?: string; className?: string }): ReactNode {
  const shapes: Shape[] = ICONS[name];
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cx("az-icon", className)}
      focusable="false"
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}
    >
      {shapes.map(([tag, props], index) => (tag === "path" ? <path key={index} {...props} /> : <circle key={index} {...props} />))}
    </svg>
  );
}

// ---- Button ----

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  size?: "sm" | "md";
  iconStart?: IconName;
  iconEnd?: IconName;
}

export function Button({ variant = "secondary", size = "md", iconStart, iconEnd, className, children, type, ...rest }: ButtonProps): ReactNode {
  const iconSize = size === "sm" ? 16 : 18;
  const hasLabel = children !== undefined && children !== null && children !== false;
  return (
    <button type={type ?? "button"} {...rest} className={cx("az-btn", `az-btn--${variant}`, `az-btn--${size}`, !hasLabel && "az-btn--icon", className)}>
      {iconStart && <Icon name={iconStart} size={iconSize} />}
      {hasLabel && <span className="az-btn__label">{children}</span>}
      {iconEnd && <Icon name={iconEnd} size={iconSize} />}
    </button>
  );
}

// ---- TextField ----

export interface TextFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "size"> {
  label?: ReactNode;
  description?: ReactNode;
  error?: ReactNode;
  size?: "sm" | "md";
  icon?: IconName;
  suffix?: ReactNode;
  /** 外側の要素に付ける。幅を決めるのに使う。 */
  fieldClassName?: string;
}

export function TextField({ label, description, error, size = "md", icon, suffix, fieldClassName, id, disabled, ...rest }: TextFieldProps): ReactNode {
  const autoId = useId();
  const controlId = id ?? autoId;
  const describedBy = error ? `${controlId}-err` : description ? `${controlId}-desc` : undefined;
  return (
    <div className={cx("az-field", fieldClassName)}>
      {label && (
        <label className="az-field__label" htmlFor={controlId}>
          {label}
        </label>
      )}
      <div className={cx("az-input", `az-input--${size}`, error ? "az-input--invalid" : false, disabled && "az-input--disabled")}>
        {icon && (
          <span className="az-input__affix">
            <Icon name={icon} size={18} />
          </span>
        )}
        <input {...rest} id={controlId} disabled={disabled} className="az-input__control" aria-invalid={error ? true : undefined} aria-describedby={describedBy} />
        {suffix && <span className="az-input__affix">{suffix}</span>}
      </div>
      {description && !error && (
        <p id={`${controlId}-desc`} className="az-field__desc">
          {description}
        </p>
      )}
      {error && (
        <p id={`${controlId}-err`} className="az-field__error">
          <Icon name="alert-circle" size={14} />
          <span>{error}</span>
        </p>
      )}
    </div>
  );
}

// ---- Select ----

export interface SelectProps extends Omit<SelectHTMLAttributes<HTMLSelectElement>, "size"> {
  label?: ReactNode;
  options: readonly string[];
  size?: "sm" | "md";
  fieldClassName?: string;
}

export function Select({ label, options, size = "md", fieldClassName, id, disabled, ...rest }: SelectProps): ReactNode {
  const autoId = useId();
  const controlId = id ?? autoId;
  return (
    <div className={cx("az-field", fieldClassName)}>
      {label && (
        <label className="az-field__label" htmlFor={controlId}>
          {label}
        </label>
      )}
      <div className={cx("az-input", "az-select", `az-input--${size}`, disabled && "az-input--disabled")}>
        <select {...rest} id={controlId} disabled={disabled} className="az-input__control">
          {options.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
        <Icon name="chevron-down" size={16} className="az-select__chevron" />
      </div>
    </div>
  );
}

// ---- RadioGroup ----

export function RadioGroup({
  label,
  options,
  value,
  onChange,
  disabled,
}: {
  label?: ReactNode;
  options: readonly string[];
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}): ReactNode {
  const name = useId();
  return (
    <fieldset className="az-radio-group az-radio-group--h" disabled={disabled}>
      {label && <legend className="az-field__label">{label}</legend>}
      <div className="az-radio-group__items">
        {options.map((option) => (
          <div key={option} className="az-check">
            <span className="az-check__box">
              <input
                type="radio"
                id={`${name}-${option}`}
                name={name}
                value={option}
                checked={value === option}
                className="az-check__input az-radio__input"
                onChange={() => onChange(option)}
              />
            </span>
            <span className="az-check__text">
              <label htmlFor={`${name}-${option}`} className="az-check__label">
                {option}
              </label>
            </span>
          </div>
        ))}
      </div>
    </fieldset>
  );
}

// ---- Switch ----

export function Switch({
  label,
  description,
  checked,
  onChange,
  disabled,
  "aria-label": ariaLabel,
}: {
  label?: ReactNode;
  description?: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  "aria-label"?: string;
}): ReactNode {
  const id = useId();
  return (
    <div className={cx("az-switch", disabled && "is-disabled")}>
      <button
        type="button"
        role="switch"
        id={id}
        aria-checked={checked}
        aria-label={label ? undefined : ariaLabel}
        aria-describedby={description ? `${id}-desc` : undefined}
        disabled={disabled}
        className="az-switch__track"
        onClick={() => onChange(!checked)}
      >
        <span className="az-switch__thumb" />
      </button>
      {(label || description) && (
        <span className="az-check__text">
          {label && (
            <label htmlFor={id} className="az-check__label">
              {label}
            </label>
          )}
          {description && (
            <span id={`${id}-desc`} className="az-check__desc">
              {description}
            </span>
          )}
        </span>
      )}
    </div>
  );
}

// ---- Badge ----

export function Badge({ tone = "neutral", dot, className, children }: { tone?: "neutral" | "primary" | "danger"; dot?: boolean; className?: string; children: ReactNode }): ReactNode {
  return (
    <span className={cx("az-badge", `az-badge--${tone}`, className)}>
      {dot && <span className="az-badge__dot" aria-hidden />}
      {children}
    </span>
  );
}

// ---- Alert ----

const ALERT_ICON = { info: "info", warning: "alert-triangle", danger: "alert-circle" } as const;

export function Alert({ tone = "info", title, onClose, children }: { tone?: "info" | "warning" | "danger"; title?: ReactNode; onClose?: () => void; children?: ReactNode }): ReactNode {
  return (
    <div className={cx("az-alert", `az-alert--${tone}`)} role={tone === "info" ? "status" : "alert"}>
      <Icon name={ALERT_ICON[tone]} size={20} className="az-alert__icon" />
      <div className="az-alert__content">
        {title && <p className="az-alert__title">{title}</p>}
        {children && <div className="az-alert__body">{children}</div>}
      </div>
      {onClose && <Button variant="ghost" size="sm" iconStart="x" aria-label="閉じる" className="az-alert__close" onClick={onClose} />}
    </div>
  );
}
