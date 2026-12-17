export function ComputerPresence({ loading = false }: { loading?: boolean }) {
  return (
    <svg
      className="being-computer-presence"
      data-loading={loading || undefined}
      viewBox="0 0 48 48"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="7" y="9" width="34" height="26" rx="7" />
      <path d="M18 41h12m-6-6v6" />
      <path className="being-computer-eyes" d="M19 20v5m10-5v5" strokeWidth="3" />
    </svg>
  );
}
