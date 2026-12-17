// i18n-data: Heart scene guide and read-only Portal command protocol.
import { randomUUID } from 'node:crypto';
import { t } from '../locales/chat';
import type { ChatScene } from '../../shared/chat/scenes';
import { GuideDelivery, inlineGuideLimit } from '../../shared/chat/guide';
import { portalGuide } from '../../shared/chat/portal-context';
import type { Connection } from './connection';

export function sceneKey(connection: Connection, sceneId: string) {
  return JSON.stringify([connection.endpoint, connection.homeAccountId, sceneId]);
}

/** Heart retains one guide per room. Publish a replacement only on successful admission. */
export class SceneGuides {
  private rooms = new Map<string, GuideDelivery>();
  private pages = new Map<string, { key: string; text: string; accepted: boolean }>();

  reset() {
    this.rooms.clear();
    this.pages.clear();
  }

  invalidate() {
    this.rooms.clear();
  }

  prepare(
    key: string,
    scene: ChatScene,
    portal: boolean,
    context: string,
    clientRef: string | undefined,
    sourceHint: string,
  ) {
    const { client, scene_label } = scene.scene_meta;
    const base = portal ? portalGuide(scene) : '';
    let page: string | undefined;
    // Keep large parsed files and selections local. Do not slice JSON or turn a
    // partial set of instructions into an apparently complete one.
    if (context.length + sourceHint.length + (sourceHint ? 1 : 0) > inlineGuideLimit) {
      const previous = [...this.pages].find(
        ([, entry]) => entry.accepted && entry.key === key && entry.text === context,
      );
      const id = previous?.[0] ?? randomUUID();
      if (previous) this.pages.delete(id);
      else page = id;
      this.pages.set(id, previous?.[1] ?? { key, text: context, accepted: false });
      if (this.pages.size > 32) this.pages.delete(this.pages.keys().next().value!);
      const subject = clientRef?.startsWith('msg_') ? '附件解析资料' : '本轮详细资料';
      context = `${subject}（${context.length} 字符）可通过 portal_client {"capability":"scene","operation":"scene.context","id":"${id}"} 分页读取。`;
    }
    const room = this.rooms.get(key) ?? new GuideDelivery('');
    this.rooms.set(key, room);
    // History must retain the Work reference even when client_ref names an attachment.
    const pending = room.prepare([base, context, sourceHint].filter(Boolean).join('\n'));
    return {
      scene_meta: {
        client,
        scene_label,
        ...(clientRef && { client_ref: clientRef }),
        guide: pending.guide,
      },
      finish: (accepted: boolean) => {
        const entry = page && this.pages.get(page);
        if (page && !accepted) this.pages.delete(page);
        if (accepted) {
          if (entry) entry.accepted = true;
          pending.accept();
        }
      },
    };
  }

  read(key: string, id: string) {
    const [ref, start = '0', ...extra] = id.split(':');
    const page = this.pages.get(ref);
    const offset = Number(start);
    if (
      !page ||
      page.key !== key ||
      extra.length ||
      !/^\d+$/.test(start) ||
      offset >= page.text.length
    )
      throw new Error(t('sceneContextUnavailable'));
    let end = Math.min(offset + 8000, page.text.length);
    // Back up only when the boundary splits a complete surrogate pair.
    if (page.text.codePointAt(end - 1)! > 0xffff) end--;
    return JSON.stringify({
      text: page.text.slice(offset, end),
      next_id: end < page.text.length ? `${ref}:${end}` : null,
    });
  }
}
