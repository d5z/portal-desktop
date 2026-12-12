export type Data = Record<string, unknown>;
export const record = (value: unknown): Data =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Data)
    : {};
export const str = (value: unknown, fallback = "") =>
  typeof value === "string" || typeof value === "number"
    ? String(value)
    : fallback;
export const list = (data: Data, key: string): Data[] => {
  if (!Array.isArray(data[key]))
    throw new Error("Town 返回的列表格式不正确，请稍后刷新。");
  return (data[key] as unknown[]).map(record);
};
export const date = (value: unknown) => {
  const parsed = new Date(str(value));
  return Number.isNaN(parsed.getTime())
    ? str(value)
    : parsed.toLocaleString("zh-CN", {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
};
const memberName = (value: unknown) => {
  if (typeof value === "string" || typeof value === "number") return str(value);
  const member = record(value);
  return str(
    member.display_name,
    str(
      member.displayName,
      str(member.name, str(member.display, str(member.town_id, str(member.being_id, str(member.id))))),
    ),
  );
};
const firesideMemberValues = (entry: Data) => [
  entry.members,
  entry.member_names,
  entry.member_town_ids,
  entry.participants,
  entry.beings,
].flatMap((value) => (Array.isArray(value) ? value : []));
export const firesideMembers = (entry: Data) => {
  return [...new Set(firesideMemberValues(entry).map(memberName).filter(Boolean))];
};
export const firesideMemberDetails = (entry: Data) => {
  const seen = new Set<string>();
  return firesideMemberValues(entry).map((value) => {
    const member = record(value),
      townId = str(member.town_id, str(member.being_id, str(member.id))),
      name = memberName(value),
      display = str(member.display, name),
      joinedAt = str(member.joined_at, str(member.joinedAt));
    return { townId, name, display, joinedAt };
  }).filter((member) => {
    const key = member.townId || member.name;
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};
export const firesideMemberCount = (entry: Data) => {
  const explicit = Number(entry.member_count ?? entry.members_count ?? entry.participant_count);
  return Number.isSafeInteger(explicit) && explicit >= 0
    ? explicit
    : firesideMembers(entry).length;
};
