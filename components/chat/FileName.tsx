/**
 * Splits a filename so CSS truncates the middle: "NCERT Class 9 Explor…Chapter 4.pdf".
 * The kept tail is the extension plus the last word or number group, where
 * sibling files usually differ.
 */
export function splitFileName(name: string) {
  const extension = name.match(/(\.[A-Za-z0-9]{1,8}){1,2}$/)?.[0] ?? "";
  const stem = name.slice(0, name.length - extension.length);
  const twoTokens = stem.match(/(?:[\s_\-.(]*[^\s_\-.(]{1,14}){1,2}[)\s]*$/)?.[0] ?? "";
  const lastToken = twoTokens.length + extension.length <= 22 ? twoTokens : stem.match(/[\s_\-.(]*[^\s_\-.(]{1,14}[)\s]*$/)?.[0] ?? "";
  const tail = `${lastToken.replace(/^[\s_\-.]+/, "")}${extension}`;
  if (!tail || tail.length >= name.length - 3 || name.length <= 24) return { head: name, tail: "" };
  return { head: name.slice(0, name.length - tail.length), tail };
}

export function FileName({ name, className = "" }: { name: string; className?: string }) {
  const { head, tail } = splitFileName(name);
  return <span title={name} className={`flex min-w-0 ${className}`}>
    <span className="truncate">{head}</span>
    {tail && <span className="shrink-0 whitespace-pre">{tail}</span>}
  </span>;
}
