// Review-only entry: the Work board exactly as the desktop client renders it, served by `build:web`.
// The task service is not reachable from a browser, so the board shows its labelled sample tasks.
import { useState } from "react";
import { createRoot } from "react-dom/client";
import "../desktop/renderer/app/styles.scss";
import { WorkModel } from "../desktop/renderer/app/models/work";
import { WorkBoardModel } from "../desktop/renderer/app/models/work-board";
import { WorkBoard } from "../desktop/renderer/app/components/work-board";

const work = new WorkModel();
work.configure("preview");
const board = new WorkBoardModel(work);
void board.load();
board.watch();

function Preview() {
  const [dark, setDark] = useState(document.documentElement.dataset.theme === "dark");
  return (
    <div style={{ display: "flex", flexDirection: "column", width: "100vw", height: "100dvh" }}>
      <header style={{ display: "flex", alignItems: "center", gap: 12, padding: "8px 16px", borderBottom: "1px solid var(--line)" }}>
        <strong>Work</strong>
        <span style={{ flex: 1, color: "var(--secondary)", fontSize: 12 }}>界面预览 · 和桌面客户端是同一套组件</span>
        <button
          type="button"
          aria-pressed={dark}
          onClick={() => {
            document.documentElement.dataset.theme = dark ? "light" : "dark";
            setDark(!dark);
          }}
        >
          {dark ? "换成浅色" : "换成深色"}
        </button>
      </header>
      <WorkBoard board={board} host={{}} />
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<Preview />);
