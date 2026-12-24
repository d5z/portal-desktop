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
