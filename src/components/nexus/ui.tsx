import type { ButtonHTMLAttributes, ReactEventHandler, ReactNode } from "react";
import Link from "next/link";
import { ArrowRight, Inbox, LoaderCircle, Sparkles } from "lucide-react";

type ButtonVariant = "primary" | "secondary" | "quiet" | "danger";

export function Button({
  className = "",
  variant = "primary",
  size,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant; size?: "sm" }) {
  return <button className={`button button-${variant}${size ? ` button-${size}` : ""} ${className}`.trim()} {...props} />;
}

export function LinkButton({
  href,
  children,
  className = "",
  variant = "primary"
}: {
  href: string;
  children: ReactNode;
  className?: string;
  variant?: ButtonVariant;
}) {
  return (
    <Link href={href} className={`button button-${variant} ${className}`.trim()}>
      {children}
    </Link>
  );
}

export function Avatar({
  initials,
  name,
  accent = "green",
  size = "md",
  online = false,
  src,
  loading = "lazy",
  onPhotoError,
}: {
  initials: string;
  name: string;
  accent?: string;
  size?: "sm" | "md" | "lg" | "xl";
  online?: boolean;
  src?: string;
  loading?: "eager" | "lazy";
  onPhotoError?: ReactEventHandler<HTMLImageElement>;
}) {
  return (
    <span className={`avatar avatar-${size} avatar-${accent}`} role="img" aria-label={`${name}'s avatar`}>
      {src ? (
        // The Next Image component injects an inline presentation attribute,
        // which violates the enforced style-src-attr 'none' policy.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt="" width={96} height={96} loading={loading} decoding="async" referrerPolicy="no-referrer" className="avatar-photo" onError={onPhotoError} />
      ) : <span aria-hidden="true">{initials}</span>}
      {online ? <span className="presence-dot" aria-label="Online" /> : null}
    </span>
  );
}

export function Tag({ children, tone = "neutral" }: { children: ReactNode; tone?: string }) {
  return <span className={`tag tag-${tone}`}>{children}</span>;
}

export function Score({ value, label = "match", size = "md" }: { value: number; label?: string; size?: "sm" | "md" | "lg" }) {
  const safeValue = Number.isFinite(value) ? Math.max(0, Math.min(100, Math.round(value))) : 0;
  return (
    <div className={`score score-${size}`} aria-label={`${safeValue} out of 100 ${label}`}>
      <svg viewBox="0 0 42 42" aria-hidden="true">
        <circle className="score-track" cx="21" cy="21" r="18" pathLength="100" />
        <circle className="score-value" cx="21" cy="21" r="18" pathLength="100" strokeDasharray={`${safeValue} ${100 - safeValue}`} />
      </svg>
      <span>{safeValue}</span>
      <small>/100</small>
    </div>
  );
}

export function Eyebrow({ children, icon = true }: { children: ReactNode; icon?: boolean }) {
  return (
    <span className="eyebrow">
      {icon ? <Sparkles size={13} aria-hidden="true" /> : null}
      {children}
    </span>
  );
}

export function SectionHeading({
  title,
  description,
  href,
  action = "View all"
}: {
  title: string;
  description?: string;
  href?: string;
  action?: string;
}) {
  return (
    <div className="section-heading">
      <div>
        <h2>{title}</h2>
        {description ? <p>{description}</p> : null}
      </div>
      {href ? (
        <Link href={href} className="text-link">
          {action} <ArrowRight size={15} aria-hidden="true" />
        </Link>
      ) : null}
    </div>
  );
}

export function PageHeader({
  eyebrow,
  title,
  description,
  actions
}: {
  eyebrow?: string;
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <header className="page-header">
      <div>
        {eyebrow ? <Eyebrow>{eyebrow}</Eyebrow> : null}
        <h1>{title}</h1>
        {description ? <p>{description}</p> : null}
      </div>
      {actions ? <div className="page-actions">{actions}</div> : null}
    </header>
  );
}

export function EmptyState({
  title,
  description,
  action,
  icon
}: {
  title: string;
  description: string;
  action?: ReactNode;
  icon?: ReactNode;
}) {
  return (
    <div className="empty-state">
      <div className="empty-icon">{icon ?? <Inbox size={25} />}</div>
      <h3>{title}</h3>
      <p>{description}</p>
      {action ? <div>{action}</div> : null}
    </div>
  );
}

export function LoadingState({ label = "Finding the signal…" }: { label?: string }) {
  return (
    <div className="loading-state" role="status">
      <LoaderCircle className="spin" size={22} aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}
