import "./kumi-theme.css";
import "./style.css";
import { kumi, KumiError } from "./kumi-sdk.js";

const hello = document.querySelector<HTMLParagraphElement>("#hello")!;
const form = document.querySelector<HTMLFormElement>("#ask")!;
const input = document.querySelector<HTMLTextAreaElement>("#input")!;
const output = document.querySelector<HTMLDivElement>("#output")!;
const result = document.querySelector<HTMLElement>("#result")!;
const button = form.querySelector("button")!;

async function main() {
  if (!kumi) {
    hello.textContent = "请在 Kumi 的应用页里打开这个应用。";
    return;
  }
  try {
    await kumi.ready();
    const me = await kumi.user.get();
    hello.textContent = `你好，${me.user.name}（${me.workspace.name}）`;
    form.hidden = false;
    // 键值：小的单值（草稿）
    const draft = await kumi.data.user.get<string>("draft");
    if (draft) input.value = draft;
    void setupNotes();
  } catch (e) {
    hello.textContent = (e as Error).message;
    return;
  }
  input.addEventListener("change", () => void kumi!.data.user.set("draft", input.value));
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    button.disabled = true;
    result.hidden = false;
    output.textContent = "";
    let note = "";
    try {
      const r = await kumi!.agents.chat("assistant", text, {
        // onText 给的是当前回答全文（过程话、被替换的旧回答会撤回），直接整段显示
        onText: (t) => (output.textContent = t + note),
        onEvent: (ev) => {
          if (ev.kind === "approval_pending") output.textContent += (note = `\n（等你在 Kumi 顶部确认：${ev.name}）`);
          if (ev.kind === "approval_decided") note = "";
        },
      });
      if (r.status !== "completed") output.textContent = `${r.text ? r.text + "\n" : ""}（运行${r.status === "cancelled" ? "已取消" : "失败"}${r.error ? `：${r.error}` : ""}）`;
      else output.textContent = r.text;
    } catch (err) {
      output.textContent = (err as Error).message;
    } finally {
      button.disabled = false;
    }
  });
}

void main();

// ---- 数据表示例：notes（kumi-app.json 的 tables 里声明的个人表）----
type Note = { text: string; pinned: boolean };
const notes = document.querySelector<HTMLElement>("#notes")!;
const noteForm = document.querySelector<HTMLFormElement>("#note-form")!;
const noteInput = document.querySelector<HTMLInputElement>("#note-input")!;
const notesList = document.querySelector<HTMLUListElement>("#notes-list")!;
const notesCount = document.querySelector<HTMLElement>("#notes-count")!;
const notesEmpty = document.querySelector<HTMLElement>("#notes-empty")!;
const notesError = document.querySelector<HTMLElement>("#notes-error")!;

function showNotesError(e: unknown) {
  notesError.hidden = false;
  notesError.textContent = e instanceof KumiError ? e.message : String((e as Error)?.message ?? e);
}

async function loadNotes() {
  const table = kumi!.tables.table<Note>("notes");
  // 列表只取一页（最多 200 行，这里 20）；总数用 count，不用 rows.length
  const [{ rows }, total] = await Promise.all([table.query({ sort: "-_createdAt", limit: 20 }), table.count()]);
  notesCount.textContent = total ? `共 ${total} 条` : "";
  notesEmpty.hidden = rows.length > 0;
  notesList.replaceChildren(
    ...rows.map((r) => {
      const li = document.createElement("li");
      li.className = "row";
      const text = document.createElement("span");
      text.textContent = r.text;
      const del = document.createElement("button");
      del.className = "btn-ghost btn-sm";
      del.textContent = "删除";
      del.addEventListener("click", async () => {
        del.disabled = true;
        try {
          await table.delete(r._id);
          await loadNotes();
        } catch (e) {
          showNotesError(e);
          del.disabled = false;
        }
      });
      li.append(text, Object.assign(document.createElement("span"), { className: "spacer" }), del);
      return li;
    }),
  );
}

async function setupNotes() {
  notes.hidden = false;
  try {
    await loadNotes();
  } catch (e) {
    showNotesError(e);
  }
  noteForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const text = noteInput.value.trim();
    if (!text) return;
    notesError.hidden = true;
    const button = noteForm.querySelector("button")!;
    button.disabled = true;
    try {
      await kumi!.tables.notes.insert({ text });
      noteInput.value = "";
      await loadNotes();
    } catch (err) {
      // invalid_row：err.details.column 是哪一列不合法；duplicate：主键或唯一列重复
      showNotesError(err);
    } finally {
      button.disabled = false;
    }
  });
}
