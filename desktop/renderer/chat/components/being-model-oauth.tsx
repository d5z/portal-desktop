import { useEffect, useRef, useState } from "react";
import type { ChatRuntime } from "../models/chat";
import { readLlmResponse } from "../services/llm-response";

interface OAuthResponse {
  ok?: boolean;
  status?: string;
  message?: string;
  expires_in?: number;
}

export function BeingModelOAuth({ request, connected, disabled, onChange }: {
  request: ChatRuntime["request"];
  connected: boolean;
  disabled: boolean;
  onChange: (connected: boolean) => void;
}) {
  const operation = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => () => operation.current?.abort(), [request]);

  async function changeAuthorization(disconnect: boolean) {
    if (disabled || operation.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    operation.current = controller;
    setBusy(true);
    setError("");
    try {
      const response = await request(disconnect ? "/api/llm/oauth" : "/api/llm/oauth/start", {
        method: disconnect ? "DELETE" : "POST",
        signal,
      });
      const data = await readLlmResponse<OAuthResponse>(response);
      signal.throwIfAborted();
      if (data.status === "portal_required") throw new Error("请先启动 Portal，再连接 ChatGPT 账号。");
      if (!response.ok || data.ok === false) throw new Error(data.error || data.message || "无法更新 ChatGPT 授权。");
      if (disconnect) {
        setConfirmDisconnect(false);
        onChange(false);
        return;
      }
      if (data.status !== "pending") throw new Error(data.message || "无法开始 ChatGPT 授权。");

      setWaiting(true);
      const timeout = AbortSignal.timeout((data.expires_in || 120) * 1000);
      const pollSignal = AbortSignal.any([signal, timeout]);
      while (!pollSignal.aborted) {
        const poll = await request("/api/llm/oauth/poll", { cache: "no-store", signal: pollSignal });
        const result = await readLlmResponse<OAuthResponse>(poll);
        pollSignal.throwIfAborted();
        if (!poll.ok || result.ok === false || result.status === "error") {
          throw new Error(result.error || result.message || "无法确认 ChatGPT 授权。");
        }
        if (result.status === "connected" || result.status === "authorized") {
          onChange(true);
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 5000));
      }
      pollSignal.throwIfAborted();
    } catch (cause) {
      if (!signal.aborted) {
        setError(cause instanceof DOMException && cause.name === "TimeoutError"
          ? "ChatGPT 授权已超时，请重试。"
          : cause instanceof Error ? cause.message : "无法更新 ChatGPT 授权。");
      }
    } finally {
      operation.current = null;
      if (!signal.aborted) {
        setWaiting(false);
        setBusy(false);
      }
    }
  }

  return (
    <div className="llm-key-card">
      {connected ? (
        <>
          <strong>已连接 ChatGPT 账号</strong>
          <button
            type="button"
            className="llm-custom-link"
            disabled={disabled || busy}
            onClick={() => confirmDisconnect ? void changeAuthorization(true) : setConfirmDisconnect(true)}
          >
            {confirmDisconnect ? "确认断开 ChatGPT 账号" : "断开 ChatGPT 账号"}
          </button>
          {confirmDisconnect && (
            <button type="button" className="llm-custom-link" disabled={busy} onClick={() => setConfirmDisconnect(false)}>
              取消
            </button>
          )}
        </>
      ) : (
        <button type="button" className="llm-custom-link" disabled={disabled || busy} onClick={() => void changeAuthorization(false)}>
          {waiting ? "等待在设备上完成 ChatGPT 授权…" : busy ? "正在发起授权…" : "连接 ChatGPT 账号"}
        </button>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
