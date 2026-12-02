import { useEffect, useState } from 'react';
import type { HomeAPI, HomeState } from '../../../shared/home';
import type { PersonalAppTarget } from '../../../shared/personal-center';
import { PersonalClient, usePersonalRead, type Connection, type Impact, type Me, type Profile, type Usage } from '../models/personal-center';
import './personal-center.scss';

type OpenApps = (target?: PersonalAppTarget) => void;
type Section = '概览与资料' | '我的连接' | '用量';
const label: Record<string, string> = {
  active: '有效', revoked: '已撤销', pending: '待完成', reauth_required: '需要重新授权', expired: '已过期',
  failed: '失败', unknown: '未知', ready: '就绪', removed: '已移除', disabled: '已停用', none: '未授权',
};
const statusLabel = (value: string) => label[value] ?? value;
const number = (value: number | null) => value == null ? '尚无读数' : value.toLocaleString();
const bytes = (value: number) => {
  const unit = value >= 1024 ** 3 ? 3 : value >= 1024 ** 2 ? 2 : value >= 1024 ? 1 : 0;
  return `${Number((value / 1024 ** unit).toFixed(2))} ${['B','KiB','MiB','GiB'][unit]}`;
};
function Notice({ error, retry }: { error?: Error; retry(): void }) {
  return error ? <p role="alert">{error.message} <button onClick={retry}>重试</button></p> : <p role="status">正在读取…</p>;
}

export function PersonalCenter({ home, openApps }: { home?: HomeAPI; openApps: OpenApps }) {
  const [state, setState] = useState<HomeState>();
  const [error, setError] = useState('');
  const [loggingOut, setLoggingOut] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!home) return;
    let live = true, published = false;
    const unsub = home.subscribe(next => { if (live) { published = true; setState(next); } });
    home.state().then(next => {
      if (!live || published) return;
      setState(next);
      if (next.authenticated && !next.binding) void home.refresh().catch(() => {});
    }).catch(e => { if (live) setError(e.message); });
    return () => { live = false; unsub(); };
  }, [home, revision]);
  async function action(name: 'login' | 'cancel-login' | 'logout') {
    setError('');
    if (name === 'logout') setLoggingOut(true);
    try {
      const next = await home!.action(name);
      setState(next);
      if (next.error && !next.authenticated) setError(next.error);
    } catch (e) { setError((e as Error).message); }
    finally { setLoggingOut(false); }
  }
  if (!home?.connectorResources) return <p>当前客户端未接入 Being Home。</p>;
  return <div className="personal-center">
    {error && <p role="alert">{error} <button onClick={() => {setError(''); setRevision(n => n + 1);}}>重试</button></p>}
    {loggingOut ? <p>正在退出…</p> : !state ? <p>正在读取登录状态…</p> :
      !state.authenticated || state.authenticating ? <section><h3>Home 账号</h3><p>{state.authenticating ? '请在浏览器完成登录。' : '登录后可以管理你的 Being、连接和用量。'}</p>
        <button onClick={() => void action(state.authenticating ? 'cancel-login' : 'login')}>{state.authenticating ? '取消登录' : '登录 Being Home'}</button></section>
      : <><button className="personal-logout" onClick={() => void action('logout')}>退出 Home 账号</button>
        <PersonalSession key={state.contextVersion} home={home} state={state} openApps={openApps}/></>}
  </div>;
}

function PersonalSession({ home, state, openApps }: { home: HomeAPI; state: HomeState; openApps: OpenApps }) {
  const [client, setClient] = useState<PersonalClient>();
  const [error, setError] = useState<Error>();
  const [revision, setRevision] = useState(0);
  const [section, setSection] = useState<Section>('概览与资料');
  const session = state.contextVersion?.split(':')[0];
  useEffect(() => {
    const lifetime = new AbortController();
    const access = home.connectorResources!;
    access.context().then(ctx => {
      if (lifetime.signal.aborted) return;
      if (session && String(ctx.session) !== session) throw Error('Home 账号已切换，请刷新。');
      setClient(new PersonalClient(access, ctx, lifetime.signal));
    }).catch(e => { if (!lifetime.signal.aborted) setError(e); });
    return () => lifetime.abort();
  }, [home, session, revision]);
  if (!client) return <Notice error={error} retry={() => {setError(undefined); setRevision(n => n+1);}}/>;
  return <><nav aria-label="个人中心栏目">{(['概览与资料','我的连接','用量'] as const).map(item =>
    <button key={item} aria-pressed={section === item} onClick={() => setSection(item)}>{item}</button>)}</nav>
    {section === '概览与资料' && <Overview client={client} binding={state.binding}/>}
    {section === '我的连接' && <Connections client={client} openApps={openApps} session={Number(session)}/>}
    {section === '用量' && <UsagePanel client={client}/>}
  </>;
}

function Overview({ client, binding }: { client: PersonalClient; binding: HomeState['binding'] }) {
  const {data, error, reload} = usePersonalRead<Me>(client, '');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  if (!data) return <Notice error={error} retry={reload}/>;
  const capacity = data.storage;
  const quota = capacity?.delivery_quota;
  return <><section><h3>Home 账号</h3><dl><dt>登录用户名</dt><dd>{data.username ?? '未设置'}</dd><dt>账号 ID</dt><dd>{data.user.id}</dd></dl>
    {binding === 'mismatch' && <p>当前聊天的 Heart 与此账号绑定的 Heart 不同。以下资料属于当前 Home 账号。</p>}</section>
    {data.being ? <ProfileEditor key={data.being.id} profile={data.being} client={client}/> : <section><h3>我的 Being</h3><p>此账号还没有初始化 Being。</p>
      <button disabled={saving} onClick={async () => {setSaving(true); setMessage('');
        try { await client.request('/bootstrap','POST',{}); reload(); }
        catch(e) {setMessage((e as Error).message);} finally {setSaving(false);}
      }}>初始化 Being</button>{message && <p role="alert">{message}</p>}</section>}
    <section><h3>存储</h3><dl><dt>配置容量</dt><dd>{capacity ? bytes(capacity.capacity_bytes) : '暂无读数'}</dd>
      {quota && <><dt>交付区软配额</dt><dd>{bytes(quota.limit_bytes)}</dd><dt>交付区已用</dt><dd>{quota.used_bytes == null ? '暂无读数' : bytes(quota.used_bytes)}</dd>
      {quota.checked_time && <><dt>交付区读数时间</dt><dd>{new Date(quota.checked_time).toLocaleString()}</dd></>}</>}</dl></section></>;
}

function ProfileEditor({ profile, client }: { profile: Profile; client: PersonalClient }) {
  const [saved, setSaved] = useState(profile);
  const [name, setName] = useState(profile.display_name);
  const [bio, setBio] = useState(profile.bio);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const dirty = name !== saved.display_name || bio !== saved.bio;
  return <section><h3>我的 Being</h3><p>Being ID · {saved.being_id}</p>
    <form onSubmit={async event => {
      event.preventDefault(); if (busy || !dirty) return;
      setBusy(true); setMessage('');
      try {
        const updated = await client.request<Profile>('/being','PATCH',{
          ...(name !== saved.display_name ? {display_name:name} : {}), ...(bio !== saved.bio ? {bio} : {}),
        });
        setSaved(updated); setName(updated.display_name); setBio(updated.bio); setMessage('资料已保存');
      } catch(e) {setMessage('保存失败 · ' + (e as Error).message);} finally {setBusy(false);}
    }}>
      <label>显示名<input required maxLength={80} value={name} disabled={busy} onChange={e => setName(e.target.value)}/></label>
      <label>简介<textarea maxLength={2000} rows={3} value={bio} disabled={busy} onChange={e => setBio(e.target.value)}/></label>
      <button disabled={!dirty || busy}>保存资料</button>{message && <p role="status">{message}</p>}
    </form></section>;
}

function Connections({ client, openApps, session }: { client: PersonalClient; openApps: OpenApps; session: number }) {
  const list = usePersonalRead<{connections:Connection[]}>(client,'/connections');
  const [selected, setSelected] = useState('');
  const [receipt, setReceipt] = useState('');
  return <section><h3>我的连接</h3><button onClick={() => openApps()}>添加或管理应用</button>
    {receipt && <p role="status">{receipt}</p>}
    {!list.data ? <Notice error={list.error} retry={list.reload}/> : !list.data.connections.length ? <p>还没有连接第三方账号。</p> :
      list.data.connections.map(account => <article key={account.id}><strong>{account.display_name || account.account_id || account.provider}</strong>
        <p>{account.provider} · 连接{statusLabel(account.status)} · Home 授权{statusLabel(account.grant_status)}</p>
        <button aria-expanded={selected === account.id} onClick={() => setSelected(id => id === account.id ? '' : account.id)}>查看授权与使用方</button>
        {selected === account.id && <ConnectionImpact client={client} account={account} openApps={openApps} session={session}
          onSaved={value => {setReceipt('Home 已确认授权状态：' + statusLabel(value.grant_status)); setSelected(''); list.reload();}}/>}</article>)}
    </section>;
}

function ConnectionImpact({client, account, onSaved, openApps, session}: {client: PersonalClient; account: Connection;
  onSaved(value: Connection): void; openApps: OpenApps; session: number}) {
  const path = '/connections/' + encodeURIComponent(account.id);
  const {data, error, reload} = usePersonalRead<Impact>(client,path+'/kit-usage');
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  if (!data) return <Notice error={error} retry={reload}/>;
  const revoke = account.grant_status === 'active';
  async function save() {
    if (busy) return;
    setBusy(true); setFailure('');
    try {onSaved(await client.request<Connection>(path+'/grant', revoke ? 'DELETE' : 'PUT', {}));}
    catch(e) {setFailure((e as Error).message);} finally {setBusy(false); setConfirm(false);}
  }
  return <div>{data.kits.length ? <ul>{data.kits.map(kit => <li key={kit.installation_id}>{kit.kit_id} · {statusLabel(kit.installation_status)} · Being {kit.being_enabled ? '可使用' : '未启用'}
      <button onClick={() => openApps({kitId:kit.kit_id,installationId:kit.installation_id,connectionId:account.id, session})}>管理此应用</button></li>)}</ul> : <p>没有关联的 Kit。</p>}
    <p>兼容授权操作 {data.legacy_action_count} 项 · 云电脑通道{data.legacy_computer_access ? '已授权' : '未授权'}</p>
    {confirm ? <div role="group" aria-label="确认更改账号授权"><p>{revoke ? '撤销此账号的 Home 授权会影响以上使用方的后续调用。第三方 OAuth 授权以提供方显示为准。' : '重新授权此账号的兼容操作。'}</p>
      <button disabled={busy} onClick={() => void save()}>确认{revoke ? '撤销' : '授权'}</button><button disabled={busy} onClick={() => setConfirm(false)}>取消</button></div>
      : (revoke || data.management === 'legacy') && <button onClick={() => setConfirm(true)}>{revoke ? '撤销账号级授权' : '恢复兼容授权'}</button>}
    {failure && <p role="alert">{failure}</p>}</div>;
}

function UsagePanel({ client }: { client: PersonalClient }) {
  const [period,setPeriod] = useState<'7d'|'30d'>('7d');
  const {data,error,reload} = usePersonalRead<Usage>(client,'/usage?period='+period);
  return <section><h3>个人用量</h3><nav aria-label="统计周期">{(['7d','30d'] as const).map(p =>
    <button key={p} aria-pressed={period === p} onClick={() => setPeriod(p)}>最近 {p.slice(0,-1)} 天</button>)}</nav>
    {error?.status === 404 ? <p role="status">当前 Home 版本尚未提供用量接口。 <button onClick={reload}>重试</button></p> :
      !data ? <Notice error={error} retry={reload}/> : <>
        <p>{new Date(data.window.from).toLocaleString()} 至 {new Date(data.window.to).toLocaleString()}</p>
        <dl><dt>Home Kit 请求</dt><dd>{number(data.kit_requests.total)}</dd><dt>失败请求</dt><dd>{number(data.kit_requests.failed)}</dd>
          <dt>用户请求</dt><dd>{data.user_requests == null ? '未接入' : number(data.user_requests)}</dd><dt>模型调用</dt><dd>{data.model_calls == null ? '未接入' : number(data.model_calls)}</dd>
          <dt>Token 消耗</dt><dd>{data.tokens == null ? '未接入' : number(data.tokens.total)}</dd></dl>
        <h4>按 Kit 的请求分布</h4>{data.kit_requests.kits.length ? <table><thead><tr>{['根 Kit','请求','占比','失败','结果未知'].map(h => <th key={h}>{h}</th>)}</tr></thead>
          <tbody>{data.kit_requests.kits.map(row => <tr key={row.kit_id ?? ''}><td>{row.kit_id ?? '来源未知'}</td><td>{number(row.total)}</td>
            <td>{(row.total / data.kit_requests.total * 100).toFixed(1)}%</td><td>{number(row.failed)}</td><td>{number(row.unknown)}</td></tr>)}</tbody></table> : <p>此周期内没有 Home 已记录的 Kit 请求。</p>}
        <p>请求来源为 Home 调用记录。纯本机 Kit、Heart 和子代理的模型用量尚未接入。</p>
      </>}</section>;
}
