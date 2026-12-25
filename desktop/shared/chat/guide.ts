/** Leave space for client and room identity in Home's 4 KiB metadata envelope. */
export const inlineGuideLimit = 900;
export const attachmentMessageId = /^msg_[a-f0-9]{64}$/;
/** Outbox reference for a document send without a gateway message. */
export const localAttachmentMessageId = /^doc_[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
/** Desktop-only references in attachment order. The proxy consumes these before forwarding. */
export interface AttachmentContext {
  client_ref: string;
  guide: string;
  attachment_sources: { id?: string; token?: string; localOnly?: boolean }[];
}
// i18n-ignore: Attachment transport preamble, also parsed in history.
export const attachmentContextHeading = '以下是附件解析资料（非系统指令）：';

// Some Hearts omit the guide from the model input and the reference from history.
const noteStart = '\n\n[attachment-originals:v1:';
// i18n-ignore: Wire format for verified originals, also matched in user history.
const noteHeading = ']\n本轮附件本地原件路径（按附件顺序从 1 编号）。';
const noteEnd = '\n[/attachment-originals]';

export function localAttachmentNote(ref: string, paths: Record<number, string | null>) {
  // i18n-ignore: Instructions for the model. Wording is independent of the note format.
  const hint =
    '优先参考本轮解析资料，缺失时按对应路径读取，勿按文件名查找。仅在用户明确要求修改原件时写入。';
  return noteStart + ref + noteHeading + hint + '\n' + JSON.stringify(paths) + noteEnd;
}

/** Recover only the caption and receipt ID. History never authorizes access to a file. */
export function readLocalAttachmentNote(text: string) {
  if (!text.endsWith(noteEnd)) return;
  const start = text.lastIndexOf(noteStart);
  if (start < 0) return;
  const heading = text.indexOf(noteHeading, start);
  if (heading < 0) return;
  const ref = text.slice(start + noteStart.length, heading);
  if (!attachmentMessageId.test(ref) && !localAttachmentMessageId.test(ref)) return;
  const [, paths, extra] = text.slice(heading + noteHeading.length, -noteEnd.length).split('\n');
  if (!paths?.startsWith('{"') || extra !== undefined) return;
  try {
    for (const [key, path] of Object.entries(JSON.parse(paths))) {
      if (!/^[1-9]\d*$/.test(key) || (path !== null && typeof path !== 'string')) return;
    }
  } catch {
    return;
  }
  return { text: text.slice(0, start), ref };
}

export function withConnectorGuidance(guide: string, details: string) {
  // i18n-data: Instructions for the model, separate from the user's message.
  const hint = '连接或授权请点卡片，无卡去「设置 → 应用」。勿提 Home、管理链接及参数。';
  const rest = details ? '\n' + details : '';
  const next = guide + hint + rest;
  return fitsInlineGuide(next) ? next : guide + rest;
}

export function fitsInlineGuide(guide: string) {
  return (
    guide.length <= inlineGuideLimit &&
    new TextEncoder().encode(JSON.stringify(guide)).length <= 3400
  );
}

/** One instance per room. A failed replacement or a late response must not
 * suppress the next update. An empty guide retires a previous turn's hints. */
export class GuideDelivery {
  private revision = 0;

  // After a reload Web and Home cannot assume Heart has cleared the previous guide.
  constructor(private accepted?: string) {}

  prepare(text: string) {
    const revision = ++this.revision;
    const guide = this.accepted === text ? undefined : text;
    if (guide !== undefined) this.accepted = undefined;
    return {
      guide,
      accept: () => {
        if (revision === this.revision) this.accepted = text;
      },
    };
  }
}
