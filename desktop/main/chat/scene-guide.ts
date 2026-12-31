// i18n-data: Heart scene guide and read-only Portal command protocol.
import { randomUUID } from 'node:crypto';
import { t } from '../locales/chat';
import type { ChatScene } from '../../shared/chat/scenes';
import { GuideDelivery, fitsInlineGuide, withConnectorGuidance } from '../../shared/chat/guide';
import { portalGuide } from '../../shared/chat/portal-context';
import { computerUseGuide, delegatedComputerUseGuide } from '../../shared/chat/computer-use';
import type { Connection } from './connection';
import { beingStorageKey } from '../../shared/environment';

export function sceneKey(
  connection: Pick<Connection, 'endpoint' | 'being' | 'homeAccountId'>,
  sceneId: string,
) {
  const key = beingStorageKey(connection.endpoint, connection.being);
  return JSON.stringify([key, connection.homeAccountId, sceneId]);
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
    paths?: Record<number, string | null>,
  ) {
    const { client, scene_label } = scene.scene_meta;
    const base = portal ? portalGuide(scene) : '';
    let originals =
      paths && Object.keys(paths).length
        ? `附件本地原件路径（按附件顺序从 1 编号）：${JSON.stringify(paths)}。仅在用户明确要求修改原件时写入，修改前核对当前文件。`
        : '';
    if (paths && Object.values(paths).includes(null))
      originals += '标为 null 的附件没有可用的本地路径或解析内容，请告知用户。';
    let page: string | undefined;
    // Keep large parsed files and selections local. Do not slice JSON or turn a
    // partial set of instructions into an apparently complete one.
    const guide = (details: string) => {
      const rest = [originals, details, sourceHint].filter(Boolean).join('\n');
      return base ? withConnectorGuidance(base, rest) : rest;
    };
    if (!fitsInlineGuide(guide(context))) {
      // Preserve the route for this turn. Never promote strings from an
      // attachment into the inline instructions.
      const computer = [computerUseGuide, delegatedComputerUseGuide].find(
        (value) => context === value || context.startsWith(value + '\n'),
      );
      const route = computer ? computer.split('\n', 1)[0] + '\n' : '';
      let subject = clientRef?.startsWith('msg_') ? '附件解析资料' : '本轮详细资料';
      const notice = (id: string) =>
        `${route}${subject}（${context.length} 字符）可通过 portal_client {"capability":"scene","operation":"scene.context","id":"${id}"} 分页读取。`;
      const newId = randomUUID();
      if (originals && !fitsInlineGuide(guide(notice(newId)))) {
        subject = '附件本地原件路径及解析资料';
        context = originals + '\n' + context;
        originals = '';
      }
      const previous = [...this.pages].find(
        ([, entry]) => entry.accepted && entry.key === key && entry.text === context,
      );
      const id = previous?.[0] ?? newId;
      if (previous) this.pages.delete(id);
      else page = id;
      this.pages.set(id, previous?.[1] ?? { key, text: context, accepted: false });
      if (this.pages.size > 32) this.pages.delete(this.pages.keys().next().value!);
      context = notice(id);
    }
    const room = this.rooms.get(key) ?? new GuideDelivery('');
    this.rooms.set(key, room);
    // History must retain the Work reference even when client_ref names an attachment.
    const pending = room.prepare(guide(context));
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
