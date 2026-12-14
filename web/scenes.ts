import { isSceneGroup, type SceneGroup } from "../desktop/shared/chat-scenes";
import type { ChatScene } from "../desktop/shared/types";
export interface WebScenes extends SceneGroup {
  scope: "current" | "all";
}
const key = (endpoint: string) => "town-web:scenes:" + endpoint;
const validId = (id: unknown): id is string =>
  typeof id === "string" &&
  id.length > 0 &&
  id.length <= 256 &&
  !/[\u0000-\u0020]/.test(id);
const make = (name: string): ChatScene => ({
  scene_id: "web-" + crypto.randomUUID(),
  scene_meta: { client: "town-web", scene_label: name },
});
export function loadScenes(
  endpoint: string,
  storage: Pick<Storage, "getItem" | "setItem"> = localStorage,
): WebScenes {
  const raw = storage.getItem(key(endpoint));
  if (raw === null) {
    const scene = make("主对话");
    const group: WebScenes = {
      active: scene.scene_id,
      scope: "current",
      scenes: [scene],
    };
    storage.setItem(key(endpoint), JSON.stringify(group));
    return group;
  }
  const group = JSON.parse(raw) as WebScenes;
  if (
    !group ||
    !["current", "all"].includes(group.scope) ||
    group.scenes?.length > 500 ||
    !isSceneGroup(group, validId)
  )
    throw new Error("无法读取此 Being 的对话目录，请检查浏览器存储后重试。");
  return { ...group, active: group.scenes[0].scene_id, scope: "current" };
}
