import { EmptyResults } from '../../shared/components/empty-results';
import { Icon, type IconName } from '../../shared/icons/icon';
import { catalogPage } from '../models/pagination';
import { groveEntryKind, pluginReleaseUrl } from '../../../shared/plugins';
import { Fragment, useEffect, useRef, useState } from "react";
import { TownModel } from '../models/town';
import { record, str, list, date, type Data } from '../models/data';
import { sceneExcerpt } from "../../shared/models/scene";
import { Markdown } from "../../shared/components/markdown";
import { ReadingActions } from "./reading-actions";
import type { LocalKit } from "../../../shared/types";
const scrollLabels: Record<string, Record<string, string>> = {
  kind: {
    note: "笔记",
    procedure: "操作流程",
    lesson: "经验教训",
    pattern: "方法模式",
    guide: "指南",
    skill: "技能",
    ember: "故事",
  },
  visibility: { private: "私有", shared: "通过链接分享", public: "公开" },
  lifecycle: {
    seed: "初稿",
    verified: "已验证",
    mature: "成熟",
    stale: "待更新",
    superseded: "已被替代",
  },
};
const scrollLabel = (field: string, value: unknown) =>
  scrollLabels[field][str(value)] || str(value, "未标注");
export function TownHome({ town, data }: { town: TownModel; data: Data }) {
  const services = Object.entries(record(data.services))
    .map(([name, raw]) => ({
      name,
      key: name.trim().split(/\s+/).at(-1)!,
      service: record(raw),
    }))
    .filter(({ key }) => key !== "beings" && (key !== 'portal' || town.supportsLocalKits));
  const routes: Record<string, [IconName, string, string]> = {
    grove: ["rail-kits", "Grove 工具市集", "kits"],
    bonfire: ["rail-bonfire", "篝火", "bonfire"],
    fireside: ["rail-firesides", "围炉", "firesides"],
    messages: ["rail-mail", "私信", "mail"],
    announcements: ["rail-announcements", "公告", "announcements"],
    contacts: ["rail-contacts", "通讯录", "contacts"],
    garden: ["rail-seeds", "种子花园 · Seed Garden", "seeds"],
    seeds: ["rail-seeds", "种子花园 · Seed Garden", "seeds"],
    ember: ["rail-embers", "书架", "embers"],
    scroll: ["rail-scrolls", "卷轴", "scrolls"],
    scrolls: ["rail-scrolls", "卷轴", "scrolls"],
    portal: ["settings-portal", "Portal 设置", "portal"],
  };
  const labels: Record<string, string> = {
    browse: "浏览器",
    fireside: "围炉",
    workspace: "云端工作目录",
    channel: "消息渠道",
    search: "网络搜索",
  };
  const cards =
    town.tab === "services"
      ? services.flatMap(({ name, key, service }) => {
          const known = routes[key],
            title = known?.[1] || labels[key] || name,
            help = str(service.help).replace(/^GET /, "");
          return town.matches(title, name, service.what)
            ? [
                <article className="service-card" key={name}>
                  <span className="service-icon" aria-hidden="true">
                    <Icon name={known?.[0] || "file"} />
                  </span>
                  <h2>{title}</h2>
                  <p>{str(service.what)}</p>
                  {(known || /^\/api\/[a-z]+\/help$/.test(help)) && <button
                    className="card-link"
                    onClick={() => {
                      if (known) town.navigate(known[2]);
                      else void town.run(() => town.api.openTownLink(help));
                    }}
                  >
                    {known ? "打开" : "说明"}
                  </button>}
                </article>,
              ]
            : [];
        })
      : list(data, "whats_new")
          .filter((update) => town.matches(update.service, update.change))
          .map((update, i) => (
            <article className="service-card" key={i}>
              <small className="card-meta">{str(update.date)}</small>
              <h2>{str(update.service)}</h2>
              <p>{str(update.change)}</p>
            </article>
          ));
  return (
    <>
      <div className="town-summary">
        <span>{services.length} 项服务</span>
        {str(data.version) && <span>Town {str(data.version)}</span>}
      </div>
      <div
        className={`service-grid${town.tab === "services" ? " service-directory" : ""}`}
      >
        {cards.length ? (
          cards
        ) : (
          town.search.trim() ? <EmptyResults title="没有匹配的内容" description="试试服务名称或其他关键词。"
            action={{ label: "清除搜索", onClick: () => town.setSearch("") }} />
            : <EmptyResults title={town.tab === "services" ? "暂无服务" : "暂无更新"} description="这里会显示 Town 提供的内容。" icon="settings-town" />
        )}
      </div>
    </>
  );
}
function InstalledKitStatus({ kit }: { kit: LocalKit }) {
  return <span className={`mini-tag kit-installed-status${kit.problem ? " problem" : ""}`}>
    {kit.problem ? "本机文件异常" : "✓ 已安装"}{kit.version && ` · v${kit.version}`}
  </span>;
}
function KitInstallationNotice({ town }: { town: TownModel }) {
  if (town.installedLoading) return <p className="field-help" role="status">正在读取本机安装状态…</p>;
  if (!town.installedError) return null;
  return <div className="kit-installation-notice" role="status">
    <span>未能读取本机安装状态：{town.installedError}</span>
    <button className="secondary" onClick={() => void town.refreshInstalledKits()}>重新检查安装状态</button>
  </div>;
}
const groveStages: Record<string, string> = {
  grown: "已长成", growing: "成长中", sprouting: "发芽中",
  unmaintained: "已停维护", rot: "已停维护",
};
function groveStage(data: Data) {
  return groveStages[str(data.status)] || "成长阶段未标注";
}
function groveKind(data: Data) { return { app: 'App', kit: 'Kit', plugin: 'Plugin' }[groveEntryKind(data)]; }
function groveAuthor(data: Data) {
  return str(data.display_name) || str(data.display).replace(/\s*\(t_[\w-]+\)$/, "") || "未命名 Being";
}
function groveCount(value: unknown) { return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0; }
function GroveMaturity({ data }: { data: Data }) {
  const maturity = record(data.maturity);
  const progress = typeof maturity.progress === "number" && Number.isFinite(maturity.progress)
    ? Math.round(Math.min(1, Math.max(0, maturity.progress)) * 100) : null;
  return <>
    {str(maturity.progress_label) && <div className="grove-growth">
      <span>{str(maturity.progress_label)}</span>
      {progress !== null && <div className="grove-progress" role="progressbar" aria-label="成长进度" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}>
        <span style={{ width: `${progress}%` }} />
      </div>}
    </div>}
    {str(maturity.vitality_label) && <span className="card-meta">{str(maturity.vitality_label)}</span>}
  </>;
}
function groveRepo(data: Data) {
  try {
    const url = new URL(str(data.repo_url));
    if (url.protocol !== "https:" || url.hostname !== "github.com" || url.port || url.username || url.password || url.search || url.hash || !/^\/[\w.-]+\/[\w.-]+\/?$/.test(url.pathname)) return "";
    const tag = str(data.release_tag);
    return tag && /^[\w.-]{1,120}$/.test(tag) ? `${url.origin}${url.pathname.replace(/\/$/, "")}/releases/tag/${encodeURIComponent(tag)}` : url.href;
  } catch { return ""; }
}
export function Catalog({ town, data }: { town: TownModel; data: Data }) {
  const kit = town.tab === "grove",
    book = town.view === "embers";
  const entries = catalogPage(town, data).items;
  const kindFilter = town.view === "scrolls" && Boolean(town.scrollKind);
  const searching = Boolean(town.search.trim());
  const collection = kit ? "工具" : book ? "故事" : "卷轴";
  return (
    <>
    {kit && <KitInstallationNotice town={town} />}
    <div className="catalog-split">
      <div className="catalog-list">
        {entries.map((entry, i) => (
          <button
            key={str(entry.id, String(i))}
            className={`catalog-item${town.selectedId === str(entry.id) ? " selected" : ""}`}
            onClick={() =>
              void town.loadDetail({
                kind: kit ? "kit" : book ? "ember" : "scroll",
                id: str(entry.id),
              })
            }
          >
            <span className="catalog-title">
              {str(entry.name, str(entry.title))}
            </span>
            <span className="card-meta">{[
              kit ? groveAuthor(entry) : str(entry.display_name, str(entry.being_id)),
              kit ? str(entry.version) && `v${entry.version}` : date(entry.updated_at),
            ].filter(Boolean).join(" · ")}</span>
            {kit ? (
              <>
                <p>{str(entry.description)}</p>
                <span className="grove-tag-row"><span className="mini-tag">{groveKind(entry)}</span><span className="mini-tag">{groveStage(entry)}</span></span>
              </>
            ) : book ? (
              <span className="mini-tag">公开故事</span>
            ) : (
              <>
                <span className="mini-tag">
                  {scrollLabel("kind", entry.kind)} ·{" "}
                  {scrollLabel("visibility", entry.visibility)}
                </span>
                <span className="card-meta">
                  {scrollLabel("lifecycle", entry.lifecycle)}
                </span>
              </>
            )}
            {!kit && Array.isArray(entry.tags) && entry.tags.length > 0 && (
              <span className="card-meta">
                {entry.tags.map((tag) => "#" + str(tag)).join(" ")}
              </span>
            )}
          </button>
        ))}
        {!entries.length && (
          <EmptyResults
            title={searching || kindFilter ? `没有匹配的${collection}` : `暂无可浏览的${collection}`}
            description={searching || kindFilter ? "试试其他关键词或类型。" : `有可浏览的${collection}时，会显示在这里。`}
            icon={searching || kindFilter ? undefined : kit ? "rail-kits" : book ? "rail-embers" : "rail-scrolls"}
            action={searching || kindFilter ? {
              label: kindFilter ? (searching ? "清除搜索与筛选" : "清除筛选") : "清除搜索",
              onClick: () => {
                if (kindFilter) town.scrollKind = "";
                town.setSearch("");
                if (kindFilter) void town.load();
              },
            } : undefined}
          />
        )}
      </div>
      <CatalogDetail town={town} />
    </div>
    </>
  );
}
export function Pagination({ town }: { town: TownModel }) {
  if (town.directId || !['kits', 'embers', 'scrolls', 'seeds', 'announcements'].includes(town.view) ||
    (town.view !== 'kits' && (!town.data || town.error))) return null;
  const page = town.pagination();
  const loading = town.loading && !(town.view === 'kits' && town.localOnly);
  if (!loading && page.total === 0) return null;
  return <>
    <div className="pagination-controls">
      <button className="pagination-arrow" aria-label="← 上一页" title="上一页" disabled={loading || page.page <= 1} onClick={() => town.turnPage(-1)}>
        <Icon name="chevron-left-20" />
      </button>
      <span className="pagination-page" aria-live="polite">{loading ? '正在读取…' : `第 ${page.page} / ${page.pages} 页`}</span>
      <button className="pagination-arrow" aria-label="下一页 →" title="下一页" disabled={loading || page.page >= page.pages} onClick={() => town.turnPage(1)}>
        <Icon name="chevron-right-20" />
      </button>
    </div>
    <small className="pagination-total">{loading ? '正在统计' : `共 ${page.total} 项`}</small>
  </>;
}
export function DetailError({ town }: { town: TownModel }) {
  const error = town.detailError;
  return error ? (
    <>
      <p className="inline-error">{error.message}</p>
      <button
        className="secondary"
        onClick={() => {
          if (error.auth) void town.auth();
          else error.retry();
        }}
      >
        {error.auth ? "重新配对" : "重试"}
      </button>
    </>
  ) : null;
}
export function CatalogDetail({
  town,
  direct = false,
  expectedId,
}: {
  town: TownModel;
  direct?: boolean;
  expectedId?: string;
}) {
  const ref = useRef<HTMLDivElement>(null),
    matchingSelection = expectedId === undefined || (town.selectedId === expectedId &&
      (!town.detail || (town.detail.query.kind === 'kit' && town.detail.query.id === expectedId))),
    detail = matchingSelection ? town.detail : undefined,
    first = detail?.fragments[0],
    query = detail?.query;
  const documentRoute =
    query?.kind === "ember"
      ? `/embers/${query.id}`
      : query?.kind === "scroll"
        ? `/scrolls/${query.id}`
        : "";
  useEffect(() => {
    if (ref.current) ref.current.scrollTop = 0;
  }, [town.selectedId]);
  return (
    <div
      ref={ref}
      className={`${direct ? "direct-reading" : "catalog-detail"}${query?.kind === "kit" ? " kit-detail" : ""}`}
    >
      {matchingSelection && !detail && !town.detailLoading && !town.detailError && (
        <div className="detail-placeholder">选择一项，查看内容与详情。</div>
      )}
      {(!matchingSelection || town.detailLoading) && !detail && (
        <p className="empty-inline">正在读取详情…</p>
      )}
      {first &&
        query &&
        (query.kind === "kit" ? (
          <KitDetail town={town} data={first} />
        ) : (
          <>
            <div className="eyebrow">
              {query.kind === "ember"
                ? "公开故事 · Embers"
                : "知识记录 · Scrolls"}
            </div>
            <h2 className="reading-title">{str(first.title)}</h2>
            <p className="card-meta">
              {str(first.display_name, str(first.being_id))} ·{" "}
              {date(first.updated_at)}
            </p>
            {documentRoute && <ReadingActions town={town} route={documentRoute} />}
            {query.kind === "scroll" && (
              <>
                <p className="scroll-metadata">
                  {scrollLabel("kind", first.kind)} ·{" "}
                  {scrollLabel("visibility", first.visibility)} ·{" "}
                  {scrollLabel("lifecycle", first.lifecycle)}
                </p>
                {[
                  ["trigger_context", "何时适用"],
                  ["outcome", "可以获得什么"],
                ].map(([field, label]) =>
                  first[field] ? (
                    <Fragment key={field}>
                      <h3>{label}</h3>
                      <p>{str(first[field])}</p>
                    </Fragment>
                  ) : null,
                )}
              </>
            )}
            {detail.fragments.map((data, i) => (
              <section className="reading-fragment" key={i}>
                <button
                  className="scene-select"
                  onClick={() =>
                    town.choose({
                      id: `${query.kind}:${query.id}`,
                      title: str(data.title, town.scenes.current.title),
                      author: str(data.being_id),
                      revision: str(data.updated_at),
                      excerpt: sceneExcerpt(str(data.content)),
                      private:
                        query.kind !== "ember" && data.visibility !== "public",
                    })
                  }
                >
                  {i ? "一起看这一段" : "一起看"}
                </button>
                <Markdown content={str(data.content)} />
              </section>
            ))}
            {detail.fragments.at(-1)?.has_more === true && (
              <button
                className="secondary read-more"
                disabled={town.detailLoading}
                onClick={() => {
                  const data = detail.fragments.at(-1)!;
                  void town.loadDetail(
                    {
                      ...query,
                      offset:
                        Number(data.offset || 0) +
                        [...str(data.content)].length,
                    },
                    true,
                  );
                }}
              >
                继续阅读 ↓
              </button>
            )}
          </>
        ))}
      {matchingSelection && <DetailError town={town} />}
    </div>
  );
}
function Tools({ tools }: { tools: Data[] }) {
  return (
    <>
      <h3>工具列表 · {tools.length}</h3>
      {!tools.length && (
        <p className="field-help">
          此 manifest 没有声明工具。实际可用工具以 Portal 加载后的注册结果为准。
        </p>
      )}
      {tools.map((tool, i) => (
        <details className="tool-item" key={i}>
          <summary>
            <strong>{str(tool.name)}</strong>
            <span>{str(tool.description)}</span>
          </summary>
          <pre className="schema-block">
            {tool.params || tool.inputSchema
              ? JSON.stringify(tool.params ?? tool.inputSchema, null, 2)
              : "此工具未提供参数结构。"}
          </pre>
        </details>
      ))}
    </>
  );
}
function GroveDiscussion({ town, id }: { town: TownModel; id: string }) {
  const [comments, setComments] = useState<Data[]>([]);
  const [status, setStatus] = useState("正在读取讨论…");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setComments([]); setStatus("正在读取讨论…");
    void town.api.town({ kind: "kit-comments", id }).then(result => {
      if (!active) return;
      if (!result.ok) throw new Error(result.message);
      setComments(list(result.data, "comments")); setStatus("");
    }).catch(() => { if (active) setStatus("讨论读取失败"); });
    return () => { active = false; };
  }, [town, id, retry]);
  return <section className="grove-seeds"><h3>补充讨论</h3>
    {status ? <p className="card-meta">{status}{status === "讨论读取失败" && <button className="text-button" onClick={() => setRetry(retry + 1)}>重试</button>}</p>
      : !comments.length ? <p className="card-meta">暂无讨论</p> : comments.map((item, index) => <article key={str(item.id, String(index))}>
        <p className="card-meta">{groveAuthor(item)} · {date(item.created_at)}</p>
        <Markdown content={str(item.content)} />
      </article>)}
  </section>;
}
function GroveEvidence({ data }: { data: Data }) {
  const badge = { backed: "有经验背书", self_attested: "自证经验" }[str(data.seed_badge)];
  return <>{badge && <span className="mini-tag">{badge}</span>}
    {data.kind === "app" ? <p className="card-meta">类型：{str(data.capability, "未标注")} · 作者自验 {groveCount(data.owner_usage)} 次</p>
      : typeof data.success_rate === "number" && <p className="card-meta">作者使用样本 {groveCount(data.success_count) + groveCount(data.failure_count)} 次 · 成功率 {(data.success_rate * 100).toFixed(1)}%</p>}
    {groveCount(data.feedback_count) > 0 && <span className="card-meta">{groveCount(data.feedback_count)} 位使用者反馈</span>}
  </>;
}
export function KitDetail({ town, data }: { town: TownModel; data: Data }) {
  if (groveEntryKind(data) === 'plugin') return <GrovePluginDetail town={town} data={data} />;
  const manifest = record(data.manifest),
    tools = Array.isArray(manifest.tools) ? manifest.tools.map(record) : [],
    provision = record(manifest.provision),
    installed = data.kind === "app" ? undefined : town.installedKit(str(data.name)),
    app = data.kind === "app",
    repo = app ? groveRepo(data) : "";
  const downloadable =
    !app && (data.has_bundle === true || Boolean(str(data.source_url)));
  const requirements = [
    ...(Array.isArray(provision.deps) ? provision.deps : []).map((raw) => {
      const d = record(raw);
      return `${str(d.name)} — ${str(d.install_hint, str(d.description))}`;
    }),
    ...(Array.isArray(provision.env) ? provision.env : []).map((raw) => {
      const d = record(raw);
      return `${str(d.name)} — ${str(d.description, "需配置凭据")}`;
    }),
  ];
  return (
    <>
      {town.directId && <KitInstallationNotice town={town} />}
      <div className="kit-summary">
        <h2 className="reading-title">{str(data.name)}</h2>
        <p className="card-meta">
          {groveKind(data)} · {groveAuthor(data)} · v{str(data.version)}
          {!app && ` · ${tools.length} 个声明工具`}
        </p>
        <div className="grove-tag-row">
          <span className="mini-tag">{groveStage(data)}</span>
          {installed && <InstalledKitStatus kit={installed} />}
        </div>
        <p className="kit-description">{str(data.description)}</p>
        <GroveMaturity data={data} /><GroveEvidence data={data} />
        <p className="card-meta grove-stats">{groveCount(data.adopter_count)} 个 Being 在用 · {groveCount(data.total_calls)} 次使用 · {groveCount(data.install_count)} 次安装{data.community_verified === true ? " · 社区验证" : ""}{str(data.updated_at) ? ` · 更新于 ${date(data.updated_at)}` : ""}</p>
      </div>
      <div className="kit-actions">
        <button className="secondary" onClick={() => town.seedWall(str(data.name))}>
          查看经验墙
        </button>
        {repo && <button className="secondary" onClick={() => void town.run(() => town.api.openBrowser(repo))}>查看 App 仓库 ↗</button>}
        {downloadable && town.supportsLocalKits && (
          <button
            className="primary"
            disabled={town.prepareBusy || town.installBusy || Boolean(installed) || town.installedLoading || Boolean(town.installedError) || !town.installedLibrary}
            onClick={() => void town.prepareKit(str(data.id))}
          >
            {installed ? installed.problem ? "本机文件异常" : "已安装"
              : town.prepareBusy ? "正在下载并检查…"
              : town.installedLoading ? "正在检查安装状态…"
              : !town.installedLibrary ? "安装状态未确认" : "安装"}
          </button>
        )}
        {installed && <button className="secondary" onClick={() => void town.showInstalledKit(installed.name)}>查看本机 Kit</button>}
        {installed && <button className="secondary danger-action" onClick={() => town.requestDeleteKit(installed)}>删除本机 Kit</button>}
        <button
          className="secondary scene-select"
          onClick={() =>
            town.choose({
              id: "kit:" + str(data.id),
              title: str(data.name),
              author: str(data.being_id),
              revision: str(data.version),
              excerpt: sceneExcerpt(str(data.description)),
              private: false,
            })
          }
        >
          一起看
        </button>
      </div>
      {installed ? <p className="field-help">
        {installed.problem ? "本机已有此 Kit 的文件，请在“仅本机存在”筛选中查看异常详情。"
          : `本机已安装 v${installed.version}，可在“仅本机存在”筛选中查看工具与配置。${town.installedLibrary?.enabled === false ? "当前 Portal 尚未启用 Kits。" : ""}`}
      </p> : app ? <p className="field-help">App 不提供 Kit 安装包，请查看发布者的 GitHub 仓库获取安装方式。</p> : downloadable && (
        <p className="field-help">
          在客户端完成下载、解压、依赖安装和工具检查。需要的凭据将在安装时填写。
        </p>
      )}
      {Array.isArray(data.seeds) && data.seeds.map(record).filter(seed => seed.domain === "grove-feedback").length > 0 && <section className="grove-seeds">
        <h3>使用者反馈</h3>
        {data.seeds.map(record).filter(seed => seed.domain === "grove-feedback").map(seed => <article key={str(seed.id)}>
          <p className="card-meta">{groveAuthor(seed)} · {date(seed.updated_at || seed.created_at)}</p>
          <Markdown content={str(seed.brief_excerpt, str(seed.brief))} />
          <button className="text-button" onClick={() => town.openSeedFromCatalog(str(seed.id))}>查看完整反馈 →</button>
        </article>)}
      </section>}
      <GroveDiscussion key={str(data.id)} town={town} id={str(data.id)} />
      {Array.isArray(data.seed_summaries) && data.seed_summaries.some(raw => {
        const seed = record(raw); return /^[a-zA-Z0-9_-]{1,160}$/.test(str(seed.id)) && str(seed.domain) !== "grove-feedback";
      }) && <section className="grove-seeds"><h3>关联经验种子</h3>{data.seed_summaries.map((raw, index) => {
        const seed = record(raw), id = str(seed.id);
        return /^[a-zA-Z0-9_-]{1,160}$/.test(id) && str(seed.domain) !== "grove-feedback"
          ? <button key={id || index} className="secondary" onClick={() => town.openSeedFromCatalog(id)}>{str(seed.name, str(seed.domain, "经验种子"))} →</button> : null;
      })}</section>}
      {app ? null : <>
      {Boolean(manifest.command) && (
        <>
          <h3>启动命令</h3>
          <pre className="schema-block">
            {JSON.stringify(manifest.command, null, 2)}
          </pre>
        </>
      )}
      {requirements.length > 0 && (
        <>
          <h3>依赖与配置</h3>
          <ul className="requirements">
            {requirements.map((text, i) => (
              <li key={i}>{text}</li>
            ))}
          </ul>
        </>
      )}
      <Tools tools={tools} />
      </>}
    </>
  );
}

function GrovePluginDetail({ town, data }: { town: TownModel; data: Data }) {
  const plugins = town.plugins;
  const installed = plugins?.library.plugins.find(p => p.source.kind === 'grove' && p.source.id === str(data.id));
  const downloadable = data.has_bundle === true || Boolean(str(data.source_url)) || Boolean(pluginReleaseUrl(data));
  return <>
    <h2 className="reading-title">{str(data.name)}</h2>
    <p className="card-meta">Plugin · {groveAuthor(data)} · v{str(data.version)}</p>
    <div className="grove-tag-row"><span className="mini-tag">plugin</span><span className="mini-tag">{groveStage(data)}</span></div>
    <p>{str(data.description)}</p>
    <p className="field-help">客户端界面插件：安装后可添加页面，启用和停用无需重新编译客户端。</p>
    <div className="kit-actions">
      {plugins?.api && downloadable && !installed && <button className="primary" disabled={plugins.busy} onClick={() => void plugins.act(async () => {
        if (await plugins.api!.installGrove(str(data.id))) plugins.manage();
      })}>{plugins.busy ? '正在下载并检查…' : '安装 Plugin'}</button>}
      {plugins?.api && <button className="secondary" onClick={() => plugins.manage()}>{installed ? '已安装 · 管理插件' : '本机插件'}</button>}
      {groveRepo(data) && <button className="secondary" onClick={() => void town.run(() => town.api.openBrowser(groveRepo(data)))}>查看插件仓库 ↗</button>}
    </div>
    {!downloadable && <p className="field-help">此条目尚无可下载的插件包；可从作者发布的目录导入。</p>}
    {!plugins?.api && <p className="field-help">请在桌面客户端安装和使用 Plugin。</p>}
    {plugins?.error && <p role="alert">{plugins.error}</p>}
    <GroveDiscussion key={str(data.id)} town={town} id={str(data.id)} />
  </>;
}
export function LocalKits({ town }: { town: TownModel }) {
  const library = town.library!,
    kit = town.localKit;
  const entries = library.kits.filter((kit) =>
    town.matches(
      kit.name,
      kit.description,
      ...kit.tools.map((tool) => tool.name),
    ),
  );
  return (
    <>
      <div className="local-kit-bar">
        <div>
          <small className="card-meta">沿用 Portal 的 Kit 目录</small>
          <code>{library.directory}</code>
        </div>
        <button
          className="secondary"
          onClick={() => void town.run(() => town.api.openKits())}
        >
          打开目录 ↗
        </button>
        <button className="primary" onClick={() => void town.importKit()}>
          导入本地 Kit
        </button>
      </div>
      <p className="local-kit-hint">
        {library.enabled
          ? "Portal 约每 5 秒自动刷新 Kit 清单，并在 Being 首次调用工具时启动对应 Kit。"
          : "当前 Portal 配置关闭了 Kits。启用后重启 Portal 才能调用这些工具。"}
      </p>
      {!library.kits.length ? (
        <div className="empty-state">
          <div className="empty-symbol"><Icon name="rail-kits" /></div>
          <h2>给 Being 添一件工具</h2>
          <p>尚未发现本机 Kit。去 Grove 查看工具，或导入你已有的 Kit 目录。</p>
          <button className="primary" onClick={() => town.selectTab("grove")}>
            浏览 Grove →
          </button>
        </div>
      ) : (
        <div className="catalog-split">
          <div className="catalog-list">
            {entries.map((kit) => (
              <button
                key={kit.name}
                className={`catalog-item${town.selectedId === kit.name ? " selected" : ""}`}
                onClick={() => town.selectLocal(kit)}
              >
                <strong className="catalog-title">{kit.name}</strong>
                <p>{kit.description}</p>
                <span className="card-meta">
                  {kit.problem
                    ? "清单异常"
                    : `${kit.tools.length} 个工具 · ${kit.compatible ? "系统兼容" : "系统不兼容"}`}
                </span>
                <InstalledKitStatus kit={kit} />
              </button>
            ))}
            {!entries.length && (
              <EmptyResults title="没有匹配的 Kit" description="试试 Kit 名称、描述或工具名称。"
                action={{ label: "清除搜索", onClick: () => town.setSearch("") }} />
            )}
          </div>
          <div className="catalog-detail">
            {kit ? (
              <LocalKitDetail town={town} kit={kit} />
            ) : (
              <div className="detail-placeholder">
                选择一项，查看内容与详情。
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}

export function LocalKitDetail({town, kit}: {town: TownModel; kit: LocalKit}) { return (              <>
                <div className="eyebrow">LOCAL KIT</div>
                <h2 className="reading-title">{kit.name}</h2>
                <InstalledKitStatus kit={kit} />
                <p>{kit.description}</p>
                <code className="local-path">{kit.directory}</code>
                <div className="kit-actions">
                  <button
                    className="scene-select"
                    onClick={() =>
                      town.choose({
                        id: "local-kit:" + kit.name,
                        title: kit.name,
                        revision: kit.version,
                        excerpt: sceneExcerpt(kit.description),
                        private: true,
                      })
                    }
                  >
                    一起看
                  </button>
                  <button className="secondary danger-action" onClick={() => town.requestDeleteKit(kit)}>
                    删除本机 Kit
                  </button>
                </div>
                {kit.problem ? (
                  <p className="inline-error">{kit.problem}</p>
                ) : (
                  <>
                    <p className="card-meta">
                      {kit.eager ? "Portal 启动时预加载" : "Being 调用时启动"}
                    </p>
                    <pre className="schema-block">
                      {JSON.stringify(kit.command, null, 2)}
                    </pre>
                    <Tools tools={kit.tools.map((tool) => ({ ...tool }))} />
                  </>
                )}
              </>); }
