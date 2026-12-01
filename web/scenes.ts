import type { ChatScene } from "../desktop/shared/types";
export interface WebScenes {
  active: string;
  scope: "current" | "all";
  scenes: ChatScene[];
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
    !Array.isArray(group.scenes) ||
    !group.scenes.length ||
    group.scenes.length > 500 ||
    group.scenes.some(
      (scene) =>
        !validId(scene?.scene_id) ||
        typeof scene.scene_meta?.scene_label !== "string" ||
        !scene.scene_meta.scene_label.trim() ||
        scene.scene_meta.scene_label.length > 128,
    ) ||
    !group.scenes.some((scene) => scene.scene_id === group.active) ||
    new Set(group.scenes.map((scene) => scene.scene_id)).size !==
      group.scenes.length
  )
    throw new Error("无法读取此 Being 的场景目录，请检查浏览器存储后重试。");
  return { ...group, active: group.scenes[0].scene_id, scope: "current" };
}
