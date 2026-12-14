export function FileName({ name, title = name }: { name: string; title?: string }) {
  const extensionStart = name.lastIndexOf('.');
  const hasExtension = extensionStart > 0 && extensionStart < name.length - 1;
  return (
    <strong className="attachment-filename" title={title}>
      <span>{hasExtension ? name.slice(0, extensionStart) : name}</span>
      {hasExtension && <span>{name.slice(extensionStart)}</span>}
    </strong>
  );
}
